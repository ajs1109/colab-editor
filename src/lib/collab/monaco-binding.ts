// Connects a Monaco model to a Y.Text, in both directions.
//
// Adapted from y-monaco 0.1.6 (https://github.com/yjs/y-monaco):
//
// The MIT License (MIT)
//
// Copyright (c) 2019 Kevin Jahns <kevin.jahns@protonmail.com>.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import type * as Monaco from 'monaco-editor';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { type CollabUser, type RelativePositionJSON, colorForUser, parsePeerState } from './peers';
import { type TextEdit, diffText, isHighSurrogate, isLowSurrogate, normalizeText, toWellFormed } from './text';

type Editor = Monaco.editor.IStandaloneCodeEditor;
type Model = Monaco.editor.ITextModel;
/** Monaco's undo entry points. They exist at runtime but not in its public types. */
type UndoableModel = Model & { undo?: () => unknown; redo?: () => unknown };

export interface MonacoBindingOptions {
  /** The loaded `monaco` namespace. Passed in because importing it would pull in the editor. */
  monaco: typeof Monaco;
  /** The provider's text. Bind only after the provider is ready: the model takes its content. */
  text: Y.Text;
  model: Model;
  editors?: Iterable<Editor>;
  awareness?: Awareness | null;
  /** Without write access, changes to the model are reverted rather than shared. */
  readOnly?: boolean;
  /** The name to show at a peer's cursor. By default what the peer says, which may be a lie. */
  nameOf?: (user: CollabUser) => string;
  /** Where to add the cursor styles. */
  document?: Document | null;
}

export class MonacoBinding {
  /** Undoes this user's edits only. Null when read-only. */
  readonly undoManager: Y.UndoManager | null;

  private readonly monaco: typeof Monaco;
  private readonly text: Y.Text;
  private readonly doc: Y.Doc;
  private readonly model: Model;
  private readonly awareness: Awareness | null;
  private readonly readOnly: boolean;
  private readonly nameOf: (user: CollabUser) => string;
  private readonly decorations = new Map<Editor, Monaco.editor.IEditorDecorationsCollection>();
  private readonly style: HTMLStyleElement | null = null;
  private readonly cleanups: (() => void)[] = [];

  /** True while we change the model, so that its change event is not sent back to the text. */
  private writingModel = false;
  /** True while we change the text, so that its event is not sent back to the model. */
  private writingText = false;
  private savedSelections = new Map<Editor, { anchor: Y.RelativePosition; head: Y.RelativePosition }[]>();
  private publishedSelection = '';
  private isDestroyed = false;

  constructor(options: MonacoBindingOptions) {
    this.monaco = options.monaco;
    this.text = options.text;
    this.doc = options.text.doc!;
    this.model = options.model;
    this.awareness = options.awareness ?? null;
    this.readOnly = options.readOnly ?? false;
    this.nameOf = options.nameOf ?? ((user) => user.name);

    this.resetModel();
    this.undoManager = this.readOnly ? null : new Y.UndoManager(this.text, { trackedOrigins: new Set([this]) });

    const beforeTransactions = () => this.saveSelections();
    this.doc.on('beforeAllTransactions', beforeTransactions);
    const onText = (event: Y.YTextEvent) => this.handleTextEvent(event);
    this.text.observe(onText);
    const onContent = this.model.onDidChangeContent((event) => this.handleModelChange(event));
    const onDispose = this.model.onWillDispose(() => this.destroy());
    this.cleanups.push(
      () => this.doc.off('beforeAllTransactions', beforeTransactions),
      () => this.text.unobserve(onText),
      () => onContent.dispose(),
      () => onDispose.dispose()
    );

    const page = options.document !== undefined ? options.document : typeof document === 'undefined' ? null : document;
    if (this.awareness && page) {
      this.style = page.createElement('style');
      page.head.appendChild(this.style);
    }
    for (const editor of options.editors ?? []) this.addEditor(editor);
    if (this.awareness) {
      const awareness = this.awareness;
      const onAwareness = ({ added, updated, removed }: Record<'added' | 'updated' | 'removed', number[]>) => {
        if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID)) this.renderPeers();
      };
      awareness.on('change', onAwareness);
      this.cleanups.push(() => awareness.off('change', onAwareness));
    }
    this.takeOverUndo();
    this.renderPeers();
  }

  undo() {
    if (!this.isDestroyed) this.undoManager?.undo();
  }

  redo() {
    if (!this.isDestroyed) this.undoManager?.redo();
  }

  /** Changes the whole text for everyone, as one step that this user can undo. */
  replaceText(target: string) {
    if (this.isDestroyed || !this.undoManager) return;
    const edit = diffText(this.text.toString(), normalizeText(target));
    if (!edit) return;
    this.undoManager.stopCapturing();
    // Not changeText(): here the model has to follow the text.
    this.doc.transact(() => this.applyToText(edit), this);
    this.undoManager.stopCapturing();
  }

  /** Draws the peers' cursors again, for when `nameOf` has learnt a name. */
  refreshPeers() {
    if (!this.isDestroyed) this.renderPeers();
  }

  destroy() {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.cleanups.forEach((cleanup) => cleanup());
    this.undoManager?.destroy();
    this.decorations.forEach((collection) => collection.clear());
    this.decorations.clear();
    this.style?.remove();
    this.awareness?.setLocalStateField('selection', null);
  }

  private addEditor(editor: Editor) {
    this.decorations.set(editor, editor.createDecorationsCollection());
    if (!this.awareness) return;
    const listener = editor.onDidChangeCursorSelection(() => this.publishSelection(editor));
    this.cleanups.push(() => listener.dispose());
    if (editor.hasTextFocus()) this.publishSelection(editor);
  }

  /**
   * Monaco's own undo stack knows nothing of remote edits and would garble the text, so its
   * undo must never run. Replacing the model's methods also covers the menu and the palette.
   */
  private takeOverUndo() {
    const model = this.model as UndoableModel;
    if (typeof model.undo === 'function' && typeof model.redo === 'function') {
      const own = (name: 'undo' | 'redo') => Object.getOwnPropertyDescriptor(model, name);
      const previous = { undo: own('undo'), redo: own('redo') };
      model.undo = () => this.undo();
      model.redo = () => this.redo();
      this.cleanups.push(() => {
        (['undo', 'redo'] as const).forEach((name) => {
          delete model[name];
          if (previous[name]) Object.defineProperty(model, name, previous[name]);
        });
      });
      return;
    }
    const { KeyMod, KeyCode } = this.monaco;
    this.decorations.forEach((_collection, editor) => {
      const actions = [
        editor.addAction({
          id: 'collab.undo',
          label: 'Undo',
          keybindings: [KeyMod.CtrlCmd | KeyCode.KeyZ],
          run: () => this.undo(),
        }),
        editor.addAction({
          id: 'collab.redo',
          label: 'Redo',
          keybindings: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, KeyMod.CtrlCmd | KeyCode.KeyY],
          run: () => this.redo(),
        }),
      ];
      this.cleanups.push(() => actions.forEach((action) => action.dispose()));
    });
  }

  // ---- Model → text ----

  private handleModelChange(event: Monaco.editor.IModelContentChangedEvent) {
    if (this.writingModel) return;
    if (this.readOnly) return this.resetModel();
    // setValue() and line-ending switches report the whole file as replaced. Work out what really
    // changed instead, or everyone's cursors would jump and concurrent edits would be doubled.
    if (event.isFlush || event.isEolChange) return this.copyModelToText();

    // All offsets refer to the text before the event, so go from right to left. The sort is
    // stable: Monaco's own order decides between changes at the same offset.
    const changes = event.changes
      .map((change) => ({ start: change.rangeOffset, deleteCount: change.rangeLength, insert: change.text }))
      .sort((a, b) => b.start - a.start);
    const { edits, exact } = this.keepPairsWhole(changes);
    this.changeText(() => edits.forEach((edit) => this.applyToText(edit)));
    // Cheap check on every keystroke; the full comparison only when something looked odd.
    if (!exact || this.modelLength() !== this.text.length) this.copyModelToText();
  }

  /**
   * An edit may replace just one half of a surrogate pair (😀 → 😁 differ in the second half).
   * Yjs would turn both halves into U+FFFD, so widen such edits to the whole pair.
   * Takes and returns edits from right to left.
   */
  private keepPairsWhole(changes: TextEdit[]): { edits: TextEdit[]; exact: boolean } {
    let exact = true;
    let shift = 0;
    const edits = [...changes]
      .reverse()
      .map(({ start, deleteCount, insert }) => {
        // The characters around the edit did not change, so they can be read from the new model.
        const before = this.modelCharCode(start + shift - 1);
        const after = this.modelCharCode(start + shift + insert.length);
        shift += insert.length - deleteCount;
        const edit = { start, deleteCount, insert };
        if (isHighSurrogate(before)) {
          edit.start--;
          edit.deleteCount++;
          edit.insert = String.fromCharCode(before) + edit.insert;
          exact = false;
        }
        if (isLowSurrogate(after)) {
          edit.deleteCount++;
          edit.insert += String.fromCharCode(after);
          exact = false;
        }
        const clean = toWellFormed(edit.insert.replace(/\r\n?/g, '\n'));
        if (clean !== edit.insert) {
          edit.insert = clean;
          exact = false;
        }
        return edit;
      });
    return { edits: edits.reverse(), exact };
  }

  private copyModelToText() {
    const edit = diffText(this.text.toString(), normalizeText(this.modelValue()));
    if (edit) this.changeText(() => this.applyToText(edit));
    // The other way round for what the text cannot hold: CRLF, a BOM, half a surrogate pair.
    this.resetModel();
  }

  private applyToText({ start, deleteCount, insert }: TextEdit) {
    if (deleteCount) this.text.delete(start, deleteCount);
    if (insert) this.text.insert(start, insert);
  }

  private changeText(change: () => void) {
    this.writingText = true;
    try {
      this.doc.transact(change, this);
    } finally {
      this.writingText = false;
    }
  }

  // ---- Text → model ----

  private handleTextEvent(event: Y.YTextEvent) {
    if (!this.writingText) {
      this.applyToModel(toEdits(event.delta));
      if (this.modelLength() !== this.text.length) this.resetModel();
      this.restoreSelections();
    }
    this.renderPeers();
  }

  private applyToModel(edits: TextEdit[]) {
    this.writingModel = true;
    try {
      // One call, so that listeners never see a half-applied change. Not pushEditOperations():
      // remote edits must not enter Monaco's undo stack.
      this.model.applyEdits(
        edits.map(({ start, deleteCount, insert }) => ({ range: this.range(start, start + deleteCount), text: insert }))
      );
    } finally {
      this.writingModel = false;
    }
  }

  /** Makes the model equal to the text, touching only what differs. */
  private resetModel() {
    this.writingModel = true;
    try {
      this.model.setEOL(this.monaco.editor.EndOfLineSequence.LF);
    } finally {
      this.writingModel = false;
    }
    // applyEdits() rather than setValue(): it keeps the cursor and does not strip a BOM.
    const edit = diffText(this.modelValue(), this.text.toString());
    if (edit) this.applyToModel([edit]);
  }

  private modelValue() {
    return this.model.getValue(this.monaco.editor.EndOfLinePreference.LF);
  }

  private modelLength() {
    return this.model.getValueLength(this.monaco.editor.EndOfLinePreference.LF);
  }

  /** NaN outside the text. */
  private modelCharCode(offset: number) {
    if (offset < 0) return NaN;
    const { lineNumber, column } = this.model.getPositionAt(offset);
    return this.model.getLineContent(lineNumber).charCodeAt(column - 1);
  }

  private range(from: number, to: number) {
    const start = this.model.getPositionAt(from);
    const end = this.model.getPositionAt(to);
    return new this.monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
  }

  // ---- Own selection ----

  private saveSelections() {
    // For a local edit the model has already changed, and Monaco has moved the cursor itself.
    this.savedSelections.clear();
    if (this.writingText) return;
    this.decorations.forEach((_collection, editor) => {
      if (editor.getModel() !== this.model) return;
      const selections = editor.getSelections() ?? [];
      this.savedSelections.set(editor, selections.map((selection) => this.toRelative(selection)));
    });
  }

  private restoreSelections() {
    this.savedSelections.forEach((saved, editor) => {
      const selections = saved.flatMap(({ anchor, head }) => {
        const from = this.toIndex(anchor);
        const to = this.toIndex(head);
        if (from === null || to === null) return [];
        const start = this.model.getPositionAt(from);
        const end = this.model.getPositionAt(to);
        return [new this.monaco.Selection(start.lineNumber, start.column, end.lineNumber, end.column)];
      });
      if (selections.length) editor.setSelections(selections);
    });
    this.savedSelections.clear();
  }

  private toRelative(selection: Monaco.Selection) {
    const at = (lineNumber: number, column: number) =>
      Y.createRelativePositionFromTypeIndex(this.text, this.model.getOffsetAt({ lineNumber, column }));
    return {
      anchor: at(selection.selectionStartLineNumber, selection.selectionStartColumn),
      head: at(selection.positionLineNumber, selection.positionColumn),
    };
  }

  private toIndex(position: Y.RelativePosition): number | null {
    const absolute = Y.createAbsolutePositionFromRelativePosition(position, this.doc);
    return absolute && absolute.type === this.text ? absolute.index : null;
  }

  private publishSelection(editor: Editor) {
    const selection = editor.getSelection();
    if (!this.awareness || !selection || editor.getModel() !== this.model) return;
    const { anchor, head } = this.toRelative(selection);
    const next = { anchor: Y.relativePositionToJSON(anchor), head: Y.relativePositionToJSON(head) };
    // Remote edits move our cursor too. Announcing that would answer every edit in the room.
    const key = JSON.stringify(next);
    if (key === this.publishedSelection) return;
    this.publishedSelection = key;
    this.awareness.setLocalStateField('selection', next);
  }

  // ---- Peers' cursors ----

  private renderPeers() {
    if (!this.awareness) return;
    const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
    // The name covers the line above, so it goes away until the cursor moves again: Monaco then
    // makes a new element, which starts the animation over.
    const css = ['@keyframes collab-name { 90% { opacity: 1; } 100% { opacity: 0; } }'];
    this.awareness.getStates().forEach((value, clientId) => {
      if (clientId === this.awareness!.clientID) return;
      const peer = parsePeerState(value);
      if (!peer?.selection) return;
      const anchor = this.resolve(peer.selection.anchor);
      const head = this.resolve(peer.selection.head);
      if (anchor === null || head === null) return;
      css.push(peerCss(clientId, peer.user.id, this.nameOf(peer.user)));
      if (anchor !== head) {
        decorations.push({
          range: this.range(Math.min(anchor, head), Math.max(anchor, head)),
          options: { className: `collab-selection-${clientId}` },
        });
      }
      decorations.push({
        range: this.range(head, head),
        options: {
          beforeContentClassName: `collab-cursor-${clientId}`,
          stickiness: 1, // NeverGrowsWhenTypingAtEdges
        },
      });
    });
    const text = css.join('\n');
    if (this.style && this.style.textContent !== text) this.style.textContent = text;
    this.decorations.forEach((collection, editor) => {
      collection.set(editor.getModel() === this.model ? decorations : []);
    });
  }

  private resolve(position: RelativePositionJSON): number | null {
    try {
      return this.toIndex(Y.createRelativePositionFromJSON(position));
    } catch {
      return null;
    }
  }
}

/** Turns a Yjs delta into edits whose offsets all refer to the text before the change. */
function toEdits(delta: Y.YTextEvent['delta']): TextEdit[] {
  const edits: TextEdit[] = [];
  let offset = 0;
  let current: TextEdit | null = null;
  delta.forEach((op) => {
    if (op.retain !== undefined) {
      offset += op.retain;
      current = null;
      return;
    }
    if (!current) {
      current = { start: offset, deleteCount: 0, insert: '' };
      edits.push(current);
    }
    if (typeof op.insert === 'string') current.insert += op.insert;
    if (op.delete !== undefined) {
      current.deleteCount += op.delete;
      offset += op.delete;
    }
  });
  return edits;
}

/** Quotes text for CSS. Escapes everything but letters and digits, so it can't end the string. */
export function cssString(text: string) {
  const escaped = Array.from(toWellFormed(text), (char) =>
    /[\p{L}\p{N}]/u.test(char) ? char : `\\${(char.codePointAt(0) || 0xfffd).toString(16)} `
  );
  return `"${escaped.join('')}"`;
}

function peerCss(clientId: number, userId: string, name: string) {
  const color = colorForUser(userId);
  return `
.collab-selection-${clientId} { background-color: ${color}; opacity: 0.25; }
.collab-cursor-${clientId} { border-left: 2px solid ${color}; margin-left: -1px; }
.collab-cursor-${clientId}::after {
  content: ${cssString(name)}; position: absolute; transform: translateY(-100%);
  background: ${color}; color: #0a0a0f; font-size: 10px; font-weight: 600;
  padding: 0 4px; border-radius: 3px 3px 3px 0; white-space: nowrap; pointer-events: none;
  animation: collab-name 4s forwards;
}
.collab-cursor-${clientId}:hover::after { animation: none; }`;
}
