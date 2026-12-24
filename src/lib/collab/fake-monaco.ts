// Test double for the parts of Monaco that the binding uses. Like the real one it reports
// changes from right to left with offsets into the old text, converts inserted line endings
// to the model's, and drops a BOM in setValue().

import type * as Monaco from 'monaco-editor';

type Range = { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
type Listener<T> = (event: T) => void;

class Emitter<T> {
  readonly listeners = new Set<Listener<T>>();
  on = (listener: Listener<T>) => {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  };
  fire(event: T) {
    [...this.listeners].forEach((listener) => listener(event));
  }
}

class FakeSelection {
  constructor(
    readonly selectionStartLineNumber: number,
    readonly selectionStartColumn: number,
    readonly positionLineNumber: number,
    readonly positionColumn: number
  ) {}
}

export const fakeMonaco = {
  Range: class {
    constructor(
      readonly startLineNumber: number,
      readonly startColumn: number,
      readonly endLineNumber: number,
      readonly endColumn: number
    ) {}
  },
  Selection: FakeSelection,
  KeyMod: { CtrlCmd: 2048, Shift: 1024 },
  KeyCode: { KeyZ: 56, KeyY: 55 },
  editor: { EndOfLineSequence: { LF: 0, CRLF: 1 }, EndOfLinePreference: { LF: 1 } },
} as unknown as typeof Monaco;

export class FakeModel {
  private eol = '\n';
  private value: string;
  readonly content = new Emitter<Monaco.editor.IModelContentChangedEvent>();
  readonly disposing = new Emitter<void>();
  onDidChangeContent = this.content.on;
  onWillDispose = this.disposing.on;
  nativeUndoCount = 0;

  constructor(value: string) {
    this.value = this.load(value);
  }

  get real() {
    return this as unknown as Monaco.editor.ITextModel;
  }

  undo() {
    this.nativeUndoCount++;
  }
  redo() {
    this.nativeUndoCount++;
  }

  private load(value: string) {
    this.eol = value.includes('\r\n') ? '\r\n' : '\n';
    return value.replace(/^\uFEFF/, '').replace(/\r\n|\r|\n/g, this.eol);
  }

  getValue(preference?: number) {
    return preference === 1 ? this.value.replace(/\r\n/g, '\n') : this.value;
  }
  getValueLength(preference?: number) {
    return this.getValue(preference).length;
  }
  getLineContent(line: number) {
    return this.value.split(this.eol)[line - 1];
  }
  getPositionAt(offset: number) {
    const before = this.value.slice(0, Math.max(0, offset)).split(this.eol);
    return { lineNumber: before.length, column: before[before.length - 1].length + 1 };
  }
  getOffsetAt({ lineNumber, column }: { lineNumber: number; column: number }) {
    const lines = this.value.split(this.eol).slice(0, lineNumber - 1);
    return Math.min(lines.reduce((sum, line) => sum + line.length + this.eol.length, 0) + column - 1, this.value.length);
  }

  private emit(
    changes: { rangeOffset: number; rangeLength: number; text: string }[],
    flags: { isFlush?: boolean; isEolChange?: boolean } = {}
  ) {
    this.content.fire({ changes, isFlush: false, isEolChange: false, ...flags } as Monaco.editor.IModelContentChangedEvent);
  }

  setValue(value: string) {
    const rangeLength = this.value.length;
    this.value = this.load(value);
    this.emit([{ rangeOffset: 0, rangeLength, text: this.value }], { isFlush: true });
  }

  setEOL(sequence: number) {
    const eol = sequence === 0 ? '\n' : '\r\n';
    if (eol === this.eol) return;
    const rangeLength = this.value.length;
    this.eol = eol;
    this.value = this.value.replace(/\r\n|\n/g, eol);
    this.emit([{ rangeOffset: 0, rangeLength, text: this.value }], { isEolChange: true });
  }

  applyEdits(edits: { range: Range; text: string }[]) {
    this.edit(
      edits.map(({ range, text }) => {
        const start = this.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn });
        const end = this.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn });
        for (const offset of [start, end]) {
          if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(this.value.slice(offset - 1, offset + 1))) {
            throw new Error('Real Monaco would move a range that cuts a surrogate pair');
          }
        }
        return [start, end - start, text] as const;
      })
    );
  }

  /** A user's edit (one per cursor): `[offset, deleteCount, text]`, all offsets before the edit. */
  edit(edits: (readonly [number, number, string])[]) {
    const changes = edits
      .map(([rangeOffset, rangeLength, text]) => ({ rangeOffset, rangeLength, text: text.replace(/\r\n|\r|\n/g, this.eol) }))
      .sort((a, b) => b.rangeOffset + b.rangeLength - a.rangeOffset - a.rangeLength || b.rangeOffset - a.rangeOffset);
    changes.forEach((change, i) => {
      if (i && change.rangeOffset + change.rangeLength > changes[i - 1].rangeOffset) throw new Error('Overlapping ranges');
      this.value =
        this.value.slice(0, change.rangeOffset) + change.text + this.value.slice(change.rangeOffset + change.rangeLength);
    });
    if (changes.length) this.emit(changes);
  }

  dispose() {
    this.disposing.fire();
  }
}

export class FakeEditor {
  selections: FakeSelection[] = [new FakeSelection(1, 1, 1, 1)];
  decorations: Monaco.editor.IModelDeltaDecoration[] = [];
  actions = new Map<string, { run: () => void }>();
  readonly cursor = new Emitter<void>();
  onDidChangeCursorSelection = this.cursor.on;

  constructor(public model: FakeModel) {}

  get real() {
    return this as unknown as Monaco.editor.IStandaloneCodeEditor;
  }
  getModel() {
    return this.model;
  }
  hasTextFocus() {
    return true;
  }
  getSelection() {
    return this.selections[0];
  }
  getSelections() {
    return this.selections;
  }
  setSelections(selections: FakeSelection[]) {
    this.selections = selections;
    this.cursor.fire();
  }
  /** Sets selections by offset: `[anchor, head]`. */
  select(...ranges: [number, number][]) {
    this.setSelections(
      ranges.map(([anchor, head]) => {
        const from = this.model.getPositionAt(anchor);
        const to = this.model.getPositionAt(head);
        return new FakeSelection(from.lineNumber, from.column, to.lineNumber, to.column);
      })
    );
  }
  get selectedOffsets() {
    return this.selections.map((s) => [
      this.model.getOffsetAt({ lineNumber: s.selectionStartLineNumber, column: s.selectionStartColumn }),
      this.model.getOffsetAt({ lineNumber: s.positionLineNumber, column: s.positionColumn }),
    ]);
  }
  createDecorationsCollection() {
    return {
      set: (decorations: Monaco.editor.IModelDeltaDecoration[]) => void (this.decorations = decorations),
      clear: () => void (this.decorations = []),
    };
  }
  addAction(action: { id: string; run: () => void }) {
    this.actions.set(action.id, action);
    return { dispose: () => void this.actions.delete(action.id) };
  }
}
