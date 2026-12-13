export class Notice {
  static readonly instances: Notice[] = [];
  readonly message: string | DocumentFragment;
  readonly messageEl: TestNoticeElement;
  hidden = false;

  constructor(message: string | DocumentFragment, _duration?: number) {
    this.message = message;
    this.messageEl = new TestNoticeElement();
    Notice.instances.push(this);
  }

  hide(): void {
    this.hidden = true;
  }
}

class TestNoticeElement {
  readonly attributes = new Map<string, string>();
  readonly children: TestNoticeElement[] = [];
  disabled = false;
  readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  readonly ownerDocument = { defaultView: null };
  removed = false;
  readonly tagName: string;
  textContent = "";

  constructor(tagName = "div") {
    this.tagName = tagName;
  }

  createEl(tag: string, options?: { readonly text?: string }): TestNoticeElement {
    return this.createChild(tag, options);
  }

  createDiv(): TestNoticeElement {
    return this.createChild("div");
  }

  createSpan(options?: { readonly text?: string }): TestNoticeElement {
    return this.createChild("span", options);
  }

  private createChild(tagName: string, options?: { readonly text?: string }): TestNoticeElement {
    const child = new TestNoticeElement(tagName);
    child.textContent = options?.text ?? "";
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") {
        listener(new Event(type));
      } else {
        listener.handleEvent(new Event(type));
      }
    }
  }

  remove(): void {
    this.removed = true;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getElementsByTagName(tag: string): {
    readonly length: number;
    item(index: number): TestNoticeElement | null;
  } {
    const matches = this.children.flatMap((child) => [
      ...(child.tagName === tag ? [child] : []),
      ...child.collectByTagName(tag),
    ]);
    return { length: matches.length, item: (index) => matches[index] ?? null };
  }

  private collectByTagName(tag: string): TestNoticeElement[] {
    return this.children.flatMap((child) => [
      ...(child.tagName === tag ? [child] : []),
      ...child.collectByTagName(tag),
    ]);
  }
}
