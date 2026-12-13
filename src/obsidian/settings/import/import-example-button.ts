export function bindImportExampleButton(
  button: HTMLButtonElement,
  prepare: () => void,
  activate: () => void,
): () => void {
  const intentEvents = ["focus", "pointerenter", "pointerdown"];
  for (const event of intentEvents) {
    button.addEventListener(event, prepare);
  }
  button.addEventListener("click", activate);
  return () => {
    for (const event of intentEvents) {
      button.removeEventListener(event, prepare);
    }
    button.removeEventListener("click", activate);
  };
}
