import {
  type EmbeddedModuleImporter,
  EmbeddedModuleLoader,
  rejectedModuleLease,
  sanitizeOwnedModuleUrl,
} from "../../runtime/embedded-module-loader";
import { EDITOR_CHROME_GZIP } from "../../../rendering/ui/editor-chrome-source";
import type { InkbookEditorChromeProps } from "../../../rendering/ui/editor-chrome";
import type { MountedEditorChrome } from "../../../rendering/ui/mount-editor-chrome";

type ValidatedEditorChromeMount = Omit<MountedEditorChrome, "ready"> & {
  readonly ready: Promise<unknown>;
};

interface EditorChromeModule {
  readonly mountEditorChrome: (
    container: HTMLElement,
    initialProps: InkbookEditorChromeProps,
  ) => ValidatedEditorChromeMount;
}

export interface PendingEditorChrome {
  readonly ready: Promise<boolean>;
  readonly unmount: () => void;
  readonly update: (props: InkbookEditorChromeProps) => void;
}

export class EditorChromeModuleLoader extends EmbeddedModuleLoader<EditorChromeModule> {
  public constructor(importModule: EmbeddedModuleImporter = nativeImport) {
    super(
      { source: EDITOR_CHROME_GZIP, label: "editor chrome", validate: requireEditorChromeModule },
      importModule,
    );
  }
}

const productionLoader = new EditorChromeModuleLoader();

/** Prepares only the shared module; React roots and editor effects still require activation. */
export function prepareEditorChrome(
  owningWindow: unknown,
  loader: EditorChromeModuleLoader = productionLoader,
): { readonly ready: Promise<boolean>; readonly release: () => void } {
  const lease = loader.acquire(owningWindow);
  return {
    ready: lease.module.then(
      () => {
        lease.release();
        return true;
      },
      () => {
        lease.release();
        return false;
      },
    ),
    release: () => lease.release(),
  };
}

export function beginEditorChromeMount(
  container: HTMLElement,
  initialProps: InkbookEditorChromeProps,
  loader: EditorChromeModuleLoader = productionLoader,
): PendingEditorChrome {
  const initialError = validateInitialMount(container, initialProps.ownerDocument);
  const lease =
    initialError === undefined
      ? loader.acquire(initialProps.ownerDocument.defaultView)
      : rejectedModuleLease<EditorChromeModule>(initialError);
  let active = true;
  let latestProps = initialProps;
  let mounted: ValidatedEditorChromeMount | undefined;
  const ready = lease.module.then(
    async (module) => {
      lease.release();
      if (!active) {
        return false;
      }
      mounted = module.mountEditorChrome(container, latestProps);
      const committed = await mounted.ready;
      return active && committed === true;
    },
    (error: unknown) => {
      lease.release();
      if (!active) {
        return false;
      }
      throw error;
    },
  );

  return {
    ready,
    unmount: () => {
      if (!active) {
        return;
      }
      active = false;
      lease.release();
      mounted?.unmount();
    },
    update: (props) => {
      if (!active) {
        throw new Error("Cannot update an unmounted Inkbook editor chrome");
      }
      assertOwnerDocument(container, props.ownerDocument);
      latestProps = props;
      mounted?.update(props);
    },
  };
}

function requireEditorChromeModule(value: unknown): EditorChromeModule {
  if (
    typeof value !== "object" ||
    value === null ||
    !("mountEditorChrome" in value) ||
    typeof value.mountEditorChrome !== "function"
  ) {
    throw new Error("The embedded editor chrome module is invalid.");
  }
  const { mountEditorChrome } = value;
  return {
    mountEditorChrome: (container, props) => {
      const mounted: unknown = mountEditorChrome.call(value, container, props);
      return requireMountedEditorChrome(mounted, container.ownerDocument.defaultView);
    },
  };
}

function requireMountedEditorChrome(
  value: unknown,
  ownerWindow: Document["defaultView"],
): ValidatedEditorChromeMount {
  if (
    typeof value !== "object" ||
    value === null ||
    !("ready" in value) ||
    !(
      value.ready instanceof Promise ||
      (ownerWindow !== null && value.ready instanceof ownerWindow.Promise)
    ) ||
    !("update" in value) ||
    typeof value.update !== "function" ||
    !("unmount" in value) ||
    typeof value.unmount !== "function"
  ) {
    throw new Error("The embedded editor chrome returned an invalid mount.");
  }
  const { ready, update, unmount } = value;
  return {
    ready,
    update: (props) => {
      update.call(value, props);
    },
    unmount: () => {
      unmount.call(value);
    },
  };
}

function assertOwnerDocument(container: HTMLElement, ownerDocument: Document): void {
  if (container.ownerDocument !== ownerDocument) {
    throw new Error("Inkbook editor chrome must mount in its owning document");
  }
}

function validateInitialMount(container: HTMLElement, ownerDocument: Document): Error | undefined {
  if (container.ownerDocument !== ownerDocument) {
    return new Error("Inkbook editor chrome must mount in its owning document");
  }
  if (ownerDocument.defaultView === null) {
    return new Error("The editor chrome requires an owning window.");
  }
  return undefined;
}

async function nativeImport(url: string): Promise<unknown> {
  return import(sanitizeOwnedModuleUrl(url));
}
