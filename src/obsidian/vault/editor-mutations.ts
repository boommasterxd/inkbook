import type { Editor, EditorPosition, EditorRange } from "obsidian";

export type EditorMutationPort = Pick<
  Editor,
  "getRange" | "replaceRange" | "getLine" | "lineCount"
>;

export interface EditorReplacement {
  readonly expected: string;
  readonly range: EditorRange;
  readonly replacement: string;
}

export interface InsertedEmbedMutation {
  readonly line: number;
  readonly undo: EditorReplacement;
}

function isEditorPosition(position: EditorPosition): boolean {
  return (
    Number.isSafeInteger(position.line) &&
    position.line >= 0 &&
    Number.isSafeInteger(position.ch) &&
    position.ch >= 0
  );
}

function isOrderedRange(range: EditorRange): boolean {
  if (!isEditorPosition(range.from) || !isEditorPosition(range.to)) {
    return false;
  }
  return (
    range.from.line < range.to.line ||
    (range.from.line === range.to.line && range.from.ch <= range.to.ch)
  );
}

export class ObsidianEditorMutationAdapter {
  readonly #editor: EditorMutationPort;

  constructor(editor: EditorMutationPort) {
    this.#editor = editor;
  }

  replaceIfUnchanged(change: EditorReplacement): boolean {
    if (!isOrderedRange(change.range)) {
      throw new RangeError("Editor range is invalid");
    }
    if (this.#editor.getRange(change.range.from, change.range.to) !== change.expected) {
      return false;
    }
    this.#editor.replaceRange(change.replacement, change.range.from, change.range.to);
    return true;
  }

  insert(text: string, position: EditorPosition): void {
    if (!isEditorPosition(position)) {
      throw new RangeError("Editor position is invalid");
    }
    this.#editor.replaceRange(text, position);
  }

  insertEmbedOnEmptyLine(embedMarkdown: string, line: number): InsertedEmbedMutation | undefined {
    if (
      embedMarkdown.length === 0 ||
      embedMarkdown.includes("\n") ||
      !Number.isSafeInteger(line) ||
      line < 0
    ) {
      throw new RangeError("Embed insertion is invalid");
    }
    if (line >= this.#editor.lineCount() || this.#editor.getLine(line) !== "") {
      return undefined;
    }
    let first = line;
    let last = line;
    while (first > 0 && this.#editor.getLine(first - 1) === "") {
      first -= 1;
    }
    while (last + 1 < this.#editor.lineCount() && this.#editor.getLine(last + 1) === "") {
      last += 1;
    }
    const from = { ch: 0, line: first };
    const replacement = `\n\n${embedMarkdown}\n`;
    this.#editor.replaceRange(replacement, from, { ch: 0, line: last });
    return {
      line: first + 2,
      undo: {
        expected: replacement,
        range: { from, to: { ch: 0, line: first + 3 } },
        replacement: "\n".repeat(last - first),
      },
    };
  }
}
