function acceptsFiles(button: HTMLButtonElement, event: DragEvent): boolean {
  return (
    !button.disabled &&
    button.getAttribute("aria-disabled") !== "true" &&
    event.dataTransfer?.types.includes("Files") === true
  );
}

/** Contain local file drops in the picker. Leave validation to the owning import. */
export function bindFileDrop(
  button: HTMLButtonElement,
  selected: (files: FileList) => void,
  signal?: AbortSignal,
): void {
  const options = signal ? { signal } : undefined;
  let depth = 0;
  const clear = () => {
    depth = 0;
    delete button.dataset.inkbookDropActive;
  };
  button.addEventListener(
    "dragenter",
    (event) => {
      event.stopPropagation();
      if (!acceptsFiles(button, event)) {
        return;
      }
      event.preventDefault();
      depth += 1;
      button.dataset.inkbookDropActive = "true";
    },
    options,
  );
  button.addEventListener(
    "dragover",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      const allowed = acceptsFiles(button, event);
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = allowed ? "copy" : "none";
      }
      if (allowed) {
        button.dataset.inkbookDropActive = "true";
      } else {
        clear();
      }
    },
    options,
  );
  button.addEventListener(
    "dragleave",
    (event) => {
      event.stopPropagation();
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        clear();
      }
    },
    options,
  );
  button.addEventListener(
    "drop",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      clear();
      if (event.dataTransfer && acceptsFiles(button, event)) {
        selected(event.dataTransfer.files);
      }
    },
    options,
  );
  button.addEventListener("dragend", clear, options);
}
