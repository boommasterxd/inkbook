import * as TextEditor from "./text-session-editor";
import * as TextGeometry from "./text-session-geometry";
import * as TextHistory from "./text-session-history";
import { ActiveTextPreparation } from "./text-preparation";
import type { ActiveTextSessionOptions } from "./text-session-options";
import type { ChangeDesc } from "@codemirror/state";
import { ProvisionalTextCreation } from "./text-provisional-creation";
import type { StyleChoiceOption } from "../../menus/editor-menu-types";
import type { SvgSceneRenderer } from "../../../rendering/scene/index";
import type { TextEditingSurface } from "../../../rendering/scene/text-editing-surface";
import type { TextElementV2 } from "../../../domain/schema/public";
import type { TextFieldEditor } from "../../text/editor/text-field-editor";
import type { TextReflow } from "../../../editor/selection/transform/text-reflow-session";
import type { TextSessionExtent } from "./text-session-extent";
import { TextSessionOperations } from "./text-session-operations";
import type { TextSourceState } from "../../../domain/text/text-types";
import type { Translator } from "../../../domain/localization";
import { createAndAppendTextField } from "./text-session-creation";
import { createTextStyleControls } from "../../menus/text-style-controls";
export type { ActiveTextSessionOptions } from "./text-session-options";
/** Owns input, coalesced canonical layout and one shared document-history stream. */
export class ActiveTextSession {
  readonly #creation: ProvisionalTextCreation;
  readonly #geometry: TextGeometry.TextSessionGeometry;
  readonly #operations: TextSessionOperations;
  #preparation: ActiveTextPreparation | undefined;
  readonly #lifetime = new AbortController();
  #input: TextFieldEditor | undefined;
  #surface: TextEditingSurface | undefined;
  #extent: TextSessionExtent | undefined;
  #element: TextElementV2 | undefined;
  #draft: TextElementV2 | undefined;
  #pending: TextElementV2 | undefined;
  #running: Promise<boolean> | undefined;
  #finishing: Promise<boolean> | undefined;
  #layoutAbort: AbortController | undefined;
  #inputRelease: (() => void) | undefined;
  #inputVersion = 0;
  #failures = 0;
  #disposed = false;
  public constructor(private readonly options: ActiveTextSessionOptions) {
    this.#operations = new TextSessionOperations(options, {
      finish: () => this.finish(),
      isActive: () => this.active,
      isDisposed: () => this.#disposed,
    });
    this.#creation = new ProvisionalTextCreation(
      options.model,
      options.history,
      () => this.#operations.lease(),
      () => this.#input?.hasMeaningfulUserInput === true,
    );
    this.#geometry = new TextGeometry.TextSessionGeometry({
      current: () =>
        this.#input && this.#surface && this.#element
          ? {
              input: this.#input,
              surface: this.#surface,
              element: this.#element,
              preparation: this.#prepare(),
            }
          : undefined,
      store: options.model.store,
      flush: () => this.flush(),
      update: (element, preview) => this.#updateGeometry(element, preview),
      renderer: options.renderer,
      onError: options.onError,
      reconcileHostLayout: options.reconcileHostLayout,
    });
  }
  public get active(): boolean {
    return !this.#disposed && (this.#input !== undefined || this.#operations.opening !== undefined);
  }
  public get activeId(): string | undefined {
    return this.#element?.id;
  }
  public get inputElement(): HTMLElement | undefined {
    return this.#input?.inputView.contentDOM;
  }
  public get inputCoordinates() {
    return this.#surface?.coordinates;
  }
  public readonly hostLayoutChanged = (height: number) => this.#geometry.hostLayoutChanged(height);
  public get geometrySuspended(): boolean {
    return this.#geometry.suspended;
  }
  public suspendForGeometry(): Promise<boolean> {
    return this.#geometry.suspend();
  }
  public resumeAfterGeometry(): Promise<boolean> {
    return this.#geometry.resume();
  }
  public registerProvisionalGeometryHistory(
    ...args: Parameters<ProvisionalTextCreation["registerGeometryApplied"]>
  ) {
    return this.#creation.registerGeometryApplied(...args);
  }
  public async create(
    box: { readonly x: number; readonly y: number; readonly width: number },
    source = "",
    edit = true,
  ): Promise<boolean> {
    if (!edit && source.trim().length === 0) {
      return false;
    }
    if (!(await this.finish())) {
      return false;
    }
    return this.#operations.start(() =>
      createAndAppendTextField(box, source, {
        ...this.options,
        creation: this.#creation,
        edit,
        isDisposed: () => this.#disposed,
        mount: (created) => this.#mount(created),
        reflow: this.reflow,
        signal: this.#lifetime.signal,
      }),
    );
  }
  public async edit(
    id: string,
    point?: number | { readonly x: number; readonly y: number },
    options: TextGeometry.TextSessionEditOptions = {},
  ): Promise<boolean> {
    if (this.options.model.store.get(id)?.element.locked === true) {
      return false;
    }
    if (this.activeId === id && this.#input) {
      this.#input.focusAt(point);
      return true;
    }
    if (!(await this.finish())) {
      return false;
    }
    return this.#operations.start(async () => {
      const element = await TextGeometry.prepareTextEditingElement(id, {
        ...this.options,
        ...options,
        preparation: this.#prepare(),
        signal: this.#lifetime.signal,
      });
      return element ? this.#mount(element, point) : false;
    });
  }
  public readonly reflow: TextReflow = (element, signal, options) =>
    this.#geometry.reflow(element, signal, this.#prepare(), options);
  public controls(t: Translator, fonts?: readonly StyleChoiceOption[]) {
    const summary = this.styleSummary();
    return summary ? createTextStyleControls(summary, t, fonts) : undefined;
  }
  public styleSummary() {
    return TextEditor.textSessionStyleSummary(this.#input, this.#draft, this.#preparation);
  }
  public focusInput(): void {
    TextEditor.revealTextSessionCaret(this.#input, true);
  }
  public requestCaretReveal(): void {
    TextEditor.revealTextSessionCaret(this.#input);
  }
  public reserveSourceBottom(bottom?: number): void {
    this.#extent?.reserveBottom(bottom);
  }
  public applyStyle(id: string, raw: boolean | number | string): boolean {
    const input = this.#input;
    if (!input || !this.#draft || this.#disposed) {
      return false;
    }
    const changed = TextEditor.applyTextSessionStyle(input, id, raw);
    if (changed) {
      this.options.onStateChanged();
    }
    return changed;
  }
  public async flush(): Promise<boolean> {
    const { opening } = this.#operations;
    if (opening && !(await opening)) {
      return false;
    }
    if (this.#disposed) {
      return false;
    }
    if (this.#removed()) {
      this.#closeInput();
    }
    const failures = this.#failures;
    try {
      await this.#input?.flushChanges();
    } catch (error) {
      if (!this.#disposed) {
        this.options.onError(error);
      }
      return false;
    }
    if (failures !== this.#failures) {
      return false;
    }
    if (!this.#running && this.#pending) {
      this.#runPending();
    }
    while (this.#running) {
      // oxlint-disable-next-line no-await-in-loop -- Drain the active operation before checking the next edit.
      if (!(await this.#running)) {
        return false;
      }
    }
    return true;
  }
  public finish(): Promise<boolean> {
    this.#finishing ??= this.#finish().finally(() => {
      this.#finishing = undefined;
    });
    return this.#finishing;
  }
  async #finish(): Promise<boolean> {
    const settlement = this.#geometry.settled();
    if (settlement) {
      await settlement;
    }
    if (this.#disposed) {
      return false;
    }
    let version: number;
    do {
      version = this.#inputVersion;
      // oxlint-disable-next-line no-await-in-loop -- Drain the active operation before checking the next edit.
      if (!(await this.flush())) {
        return false;
      }
      if (this.#creation.pending) {
        // oxlint-disable-next-line no-await-in-loop -- Settle the provisional creation before closing or retrying.
        if (!(await this.#creation.discard(() => this.#inputVersion))) {
          return false;
        }
        this.options.onSelection(new Set());
      }
      if (this.#removed()) {
        this.#closeInput();
      }
      if (this.activeId) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- Confirm publication before closing or retrying this edit.
          await this.options.renderer.waitForTextElement(this.activeId, this.#lifetime.signal);
        } catch (error) {
          if (this.#removed()) {
            this.#closeInput();
            return true;
          }
          if (!this.#disposed) {
            this.options.onError(error);
          }
          return false;
        }
      }
    } while (version !== this.#inputVersion);
    this.#closeInput();
    return true;
  }
  #removed(): boolean {
    const id = this.activeId;
    return id !== undefined && this.options.model.store.get(id)?.element.kind !== "text";
  }
  #closeInput(): void {
    this.#geometry.cancel();
    const active = this.#input !== undefined;
    this.#extent?.dispose();
    this.#extent = undefined;
    this.#layoutAbort?.abort();
    this.#clearMountedInput();
    this.#creation.release();
    this.#pending = undefined;
    this.#preparation?.clearBindings();
    this.#operations.releaseExport();
    if (active) {
      this.options.onStateChanged();
      this.options.onFinished?.();
    }
  }
  public dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#geometry.dispose();
    this.#creation.release();
    this.#lifetime.abort();
    this.#layoutAbort?.abort();
    this.#inputRelease?.();
    this.#inputRelease = undefined;
    this.#extent?.dispose();
    this.#clearMountedInput();
    this.#pending = undefined;
    this.#preparation?.dispose();
    this.#operations.dispose();
  }
  #clearMountedInput(): void {
    this.#input?.dispose();
    this.#surface?.dispose();
    this.#input = undefined;
    this.#surface = undefined;
    this.#element = undefined;
    this.#draft = undefined;
  }
  #prepare(): ActiveTextPreparation {
    this.#preparation ??= new ActiveTextPreparation(this.options);
    return this.#preparation;
  }
  async #mount(
    element: TextElementV2,
    point?: number | { readonly x: number; readonly y: number },
  ): Promise<boolean> {
    await this.options.renderer.waitForTextElement(element.id, this.#lifetime.signal);
    if (this.#disposed || this.options.model.store.get(element.id)?.element.locked) {
      return false;
    }
    const surface = this.options.renderer.beginTextEditing(element.id, {
      onContentHeightChanged: this.options.onHeightChanged,
      onDocumentInvalidated: () => {
        void TextHistory.replaceTextSessionDocument(
          this,
          this.#input?.selectionStart,
          () => this.#disposed,
        );
      },
      onGeometryChanged: this.#geometry.published,
      ...TextEditor.textSessionInputCallbacks(this.options, () => this.finish()),
      onViewportChanged: TextEditor.textSessionViewportChanged(
        () => this.#input,
        () => this.#extent,
      ),
    });
    if (!surface) {
      return false;
    }
    this.#surface = surface;
    if (!(await TextEditor.prepareTextSessionSurface(surface, this.#lifetime.signal))) {
      return false;
    }
    this.#element = element;
    this.#draft = element;
    this.#preparation?.adopt(element);
    const editor = TextEditor.createTextSessionEditor({
      surface,
      element,
      localization: this.options.localization,
      ...(this.options.tableUi ? { tableUi: this.options.tableUi } : {}),
      scheduler: this.options.scheduler,
      preparation: this.#prepare(),
      sourceExtentLayout: this.options.sourceExtentLayout,
      currentElement: () => this.#element,
      draft: () => this.#draft,
      onChange: (state, changes) => this.#sourceChanged(state, changes),
      onInputPending: (pending) => this.#inputPending(pending),
      onStateChanged: this.options.onStateChanged,
      onFinish: () => {
        void this.finish();
      },
      onUndoRedo: TextHistory.textHistoryNavigator(
        this,
        { ...this.options, isDisposed: () => this.#disposed },
        () => this.#input?.selectionStart,
      ),
      onError: this.options.onError,
      onRevealBounds: this.options.onRevealBounds,
      ...(this.options.onScrollInterrupt
        ? { onScrollInterrupt: this.options.onScrollInterrupt }
        : {}),
    });
    this.#input = editor.input;
    this.#geometry.primeHostLayout();
    this.#extent = editor.extent;
    this.#input.focusAt(point ?? element.source.length, false);
    await this.#input.ready;
    if (this.#disposed || this.#lifetime.signal.aborted) {
      return false;
    }
    surface.setReady?.();
    this.options.onSelection(new Set([element.id]));
    this.#input.focusSelectionPreserved();
    this.options.onStateChanged();
    return true;
  }
  #updateGeometry(element: TextElementV2, preview = false): void {
    if (!preview) {
      this.#element = element;
    }
    this.#draft = element;
    this.#input?.updateElement(element);
    this.#surface?.updateBounds(element, element);
    this.#extent?.update(preview);
    if (!preview) {
      if (!this.#geometry.settled()) {
        this.requestCaretReveal();
      }
      this.options.onStateChanged();
    }
  }
  #sourceChanged(state: TextSourceState, changes?: ChangeDesc): void {
    const element = this.#draft;
    if (!element || this.#disposed) {
      return;
    }
    this.#inputVersion += 1;
    if (changes) {
      this.#preparation?.mapChanges(changes);
    }
    // The prepared store pipeline owns the immutable copy; editor arrays are never mutated here.
    this.#queue({ ...element, ...state });
  }
  #queue(element: TextElementV2): void {
    this.#draft = element;
    this.#pending = element;
    this.#layoutAbort?.abort();
    if (!this.#running) {
      this.#runPending();
    }
    this.options.onStateChanged();
  }
  #inputPending(pending: boolean): void {
    if (pending && !this.#inputRelease) {
      this.#inputVersion += 1;
      this.#inputRelease = this.#operations.lease();
      this.#layoutAbort?.abort();
    } else if (!pending) {
      this.#inputRelease?.();
      this.#inputRelease = undefined;
    }
  }
  #runPending(): void {
    const release = this.#operations.lease();
    let completed = false;
    this.#running = this.#drain()
      .then((result) => {
        completed = result;
        return result;
      })
      .finally(() => {
        this.#running = undefined;
        if (completed && this.#pending && !this.#disposed) {
          this.#runPending();
        }
        release();
      });
  }
  async #drain(): Promise<boolean> {
    while (this.#pending && !this.#disposed) {
      const pending = this.#pending;
      this.#pending = undefined;
      const abort = new AbortController();
      let preview: ReturnType<SvgSceneRenderer["beginPreviewCommit"]> | undefined;
      this.#layoutAbort = abort;
      try {
        preview = this.options.renderer.beginPreviewCommit();
        // oxlint-disable-next-line no-await-in-loop -- Complete layout before committing the current draft.
        const element = await this.reflow(pending, abort.signal);
        if (abort.signal.aborted || this.#disposed) {
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- Commit this draft against its current store revision.
        const committed = await TextHistory.commitTextReplacement(
          this.options.model,
          this.#creation,
          element,
          abort.signal,
          () => preview!.arm([element.id]),
        );
        if (!committed) {
          if (abort.signal.aborted) {
            continue;
          }
          throw new Error("Text changes could not be committed.");
        }
        this.#preparation?.adopt(element);
        if (!abort.signal.aborted && !this.#pending) {
          this.#updateGeometry(element);
        } else {
          this.#element = element;
        }
      } catch (error) {
        if (abort.signal.aborted || this.#disposed) {
          continue;
        }
        if (this.#removed()) {
          this.#closeInput();
          return true;
        }
        this.#pending ??= pending;
        this.#failures += 1;
        this.options.onError(error);
        return false;
      } finally {
        preview?.cancel();
        if (this.#layoutAbort === abort) {
          this.#layoutAbort = undefined;
        }
      }
    }
    return !this.#disposed;
  }
}
