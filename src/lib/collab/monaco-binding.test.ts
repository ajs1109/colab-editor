import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { FakeEditor, FakeModel, fakeMonaco } from './fake-monaco';
import { MonacoBinding, cssString } from './monaco-binding';
import { isValidUpdate } from './protocol';
import { TEXT_NAME, diffText, normalizeText } from './text';

function setup(initial = '', { model = new FakeModel(''), readOnly = false } = {}) {
  const doc = new Y.Doc();
  const text = doc.getText(TEXT_NAME);
  text.insert(0, initial);
  const awareness = new Awareness(doc);
  clearInterval(awareness._checkInterval);
  awareness.setLocalState({ user: { id: 'me', name: 'Me' }, selection: null });
  const editor = new FakeEditor(model);
  const style = { textContent: '', removed: false, remove: () => void (style.removed = true) };
  const document = { createElement: () => style, head: { appendChild: () => {} } } as unknown as Document;
  const binding = new MonacoBinding({
    monaco: fakeMonaco,
    text,
    model: model.real,
    editors: [editor.real],
    awareness,
    readOnly,
    document,
  });
  let updates = 0;
  doc.on('update', () => updates++);
  return { doc, text, model, editor, awareness, binding, style, updateCount: () => updates };
}

/** Applies `change` as if it came from another client. */
function remotely(doc: Y.Doc, change: (text: Y.Text) => void) {
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  change(peer.getText(TEXT_NAME));
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote');
  return peer;
}

describe('MonacoBinding text', () => {
  it('fills the model from the text without changing the text', () => {
    const { model, text, updateCount } = setup('from the store', { model: new FakeModel('committed\r\nversion') });
    expect(model.getValue()).toBe('from the store');
    expect(text.toString()).toBe('from the store');
    expect(updateCount()).toBe(0);
  });

  it('sends each local edit once and applies a remote edit without echoing it', () => {
    const { doc, model, text, updateCount } = setup('hello');
    model.edit([[5, 0, '!']]);
    expect(text.toString()).toBe('hello!');
    expect(updateCount()).toBe(1);
    remotely(doc, (t) => {
      t.insert(0, 'oh, ');
      t.delete(8, 1);
      t.insert(t.length, '?');
    });
    expect(model.getValue()).toBe(text.toString());
    expect(updateCount()).toBe(2);
  });

  it('applies multi-cursor edits, including two changes at the same offset', () => {
    const { model, text } = setup('one two three');
    model.edit([[0, 3, '1'], [4, 3, 'second'], [8, 0, '>']]);
    expect(text.toString()).toBe('1 second >three');
    model.edit([[2, 0, 'X'], [2, 6, '2']]);
    expect(model.getValue()).toBe('1 X2 >three');
    expect(text.toString()).toBe('1 X2 >three');
  });

  it('keeps LF when CRLF is pasted, set or switched to', () => {
    const { model, text } = setup('a\nb');
    model.edit([[3, 0, '\r\nc']]);
    expect(text.toString()).toBe('a\nb\nc');
    model.setEOL(1);
    expect(model.getValue()).toBe('a\nb\nc');
    model.setValue('a\r\nB\r\nc');
    expect(model.getValue()).toBe('a\nB\nc');
    expect(text.toString()).toBe('a\nB\nc');
  });

  it('turns setValue into a minimal change', () => {
    const { doc, model, text } = setup('keep this, change that');
    const updates: Uint8Array[] = [];
    doc.on('update', (update) => updates.push(update));
    model.setValue('keep this, change it');
    expect(text.toString()).toBe('keep this, change it');
    expect(updates[0].length).toBeLessThan(40);
  });

  it('keeps surrogate pairs whole when only one half changes', () => {
    const { model, text } = setup('a😀b');
    model.edit([[2, 1, '😁'[1]]]);
    expect(text.toString()).toBe('a😁b');
    expect(model.getValue()).toBe('a😁b');
    model.edit([[2, 1, '']]); // leaves half a pair, which cannot be shared
    expect(text.toString()).toBe('a\uFFFDb');
    expect(model.getValue()).toBe('a\uFFFDb');
  });

  it('strips a BOM so that offsets agree', () => {
    expect(normalizeText('\uFEFFa\r\nb\rc')).toBe('a\nb\nc');
    const { model, text } = setup('a');
    model.edit([[0, 0, '\uFEFF']]);
    expect(model.getValue()).toBe(text.toString());
  });

  it('reverts changes to a read-only model', () => {
    const { model, text, updateCount } = setup('fixed', { readOnly: true });
    model.edit([[0, 5, 'broken']]);
    model.setValue('broken');
    expect(model.getValue()).toBe('fixed');
    expect(text.toString()).toBe('fixed');
    expect(updateCount()).toBe(0);
  });

  it('keeps two bound models equal under random edits (property)', () => {
    const snippet = fc.constantFrom('', 'x', 'ab', '\n', '\r\n', '😀', '😁é', '\n\n😀');
    const step = fc.record({
      who: fc.nat(1),
      edits: fc.array(fc.tuple(fc.nat(60), fc.nat(4), snippet), { minLength: 1, maxLength: 3 }),
      flush: fc.boolean(),
      sync: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
        const a = setup('one 😀\ntwo');
        const peer = new FakeModel('');
        const b = setup('', { model: peer });
        const both = [a, b];
        const sync = () => {
          Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
          Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
        };
        sync();
        for (const { who, edits, flush, sync: syncNow } of steps) {
          const { model } = both[who];
          if (flush && edits[0][0] < 5) model.setValue(model.getValue() + edits[0][2]);
          else {
            const taken: [number, number, string][] = [];
            for (const [at, remove, insert] of edits) {
              const start = Math.min(at, model.getValueLength());
              const count = Math.min(remove, model.getValueLength() - start);
              if (taken.every(([s, c]) => start > s + c || start + count < s)) taken.push([start, count, insert]);
            }
            model.edit(taken);
          }
          if (syncNow) sync();
          both.forEach((side) => expect(side.model.getValue()).toBe(side.text.toString()));
        }
        sync();
        expect(a.model.getValue()).toBe(b.model.getValue());
        expect(isValidUpdate(Y.encodeStateAsUpdate(a.doc))).toBe(true);
      }),
      { numRuns: 200, seed: 15 }
    );
  });

  it('diffText rebuilds the target without cutting pairs', () => {
    const unit = fc.constantFrom('a', 'b', '😀', '😁', '\n');
    const text = fc.array(unit, { maxLength: 8 }).map((units) => units.join(''));
    fc.assert(
      fc.property(text, text, (from, to) => {
        const edit = diffText(from, to);
        if (!edit) return from === to;
        const { start, deleteCount, insert } = edit;
        const removed = from.slice(start, start + deleteCount);
        expect(normalizeText(insert)).toBe(insert);
        expect(normalizeText(removed)).toBe(removed);
        return from.slice(0, start) + insert + from.slice(start + deleteCount) === to;
      }),
      { seed: 15 }
    );
  });
});

describe('MonacoBinding undo', () => {
  it('undoes local edits only, also through Monaco’s own undo command', () => {
    const { doc, model, text, binding } = setup('base');
    model.edit([[4, 0, ' mine']]);
    remotely(doc, (t) => t.insert(0, 'theirs '));
    model.undo();
    expect(model.getValue()).toBe('theirs base');
    model.undo(); // nothing of ours left: the remote edit must stay
    expect(text.toString()).toBe('theirs base');
    model.redo();
    expect(model.getValue()).toBe('theirs base mine');
    expect(model.nativeUndoCount).toBe(0);
    binding.destroy();
    model.undo();
    expect(model.nativeUndoCount).toBe(1);
  });

  it('falls back to key bindings if the model has no undo method', () => {
    const model = new FakeModel('');
    Object.assign(model, { undo: undefined, redo: undefined });
    const { editor, binding } = setup('base', { model });
    model.edit([[0, 0, 'x']]);
    editor.actions.get('collab.undo')!.run();
    expect(model.getValue()).toBe('base');
    binding.destroy();
    expect(editor.actions.size).toBe(0);
  });
});

describe('MonacoBinding selections and peers', () => {
  it('keeps every cursor in place when text arrives before it', () => {
    const { doc, editor } = setup('hello world');
    editor.select([0, 5], [11, 6]);
    remotely(doc, (t) => t.insert(0, '>> '));
    expect(editor.selectedOffsets).toEqual([[3, 8], [14, 9]]);
  });

  it('does not announce the cursor again for remote edits', () => {
    const { doc, editor, awareness } = setup('hello world');
    editor.select([6, 6]);
    let announcements = 0;
    awareness.on('update', () => announcements++);
    remotely(doc, (t) => t.insert(0, 'x'));
    remotely(doc, (t) => t.insert(0, 'y'));
    expect(announcements).toBe(0);
  });

  it('draws peers with a local colour and an escaped name, and cleans up once', () => {
    const { doc, editor, awareness, style, binding, model } = setup('hello world');
    const peerText = doc.getText(TEXT_NAME);
    const at = (index: number) =>
      JSON.parse(JSON.stringify(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(peerText, index))));
    awareness.states.set(7, {
      user: { id: 'u7', name: '"; } body { display: none } /*' },
      color: 'red; } body { display: none }',
      selection: { anchor: at(8), head: at(2) },
    });
    awareness.states.set(8, { user: { id: 'u8', name: 'x' }, selection: { anchor: { tname: 'evil' }, head: at(1) } });
    awareness.emit('change', [{ added: [7, 8], updated: [], removed: [] }, 'peer']);
    expect(editor.decorations.map((d) => [d.range.startColumn, d.range.endColumn])).toEqual([[3, 9], [3, 3]]);
    expect(style.textContent).not.toContain('display: none');
    expect(style.textContent).toContain('hsl(');
    expect(doc.share.has('evil')).toBe(false);

    remotely(doc, (t) => t.insert(0, '__'));
    expect(editor.decorations[1].range.startColumn).toBe(5);

    binding.destroy();
    binding.destroy();
    expect(editor.decorations).toEqual([]);
    expect(style.removed).toBe(true);
    expect(model.content.listeners.size + model.disposing.listeners.size + editor.cursor.listeners.size).toBe(0);
    remotely(doc, (t) => t.insert(0, 'later'));
    expect(model.getValue()).toBe('__hello world');
  });

  it('cannot be escaped from inside a CSS string', () => {
    expect(cssString('Zoë "\\\n</style>')).toBe('"Zoë\\20 \\22 \\5c \\a \\3c \\2f style\\3e "');
  });

  it('stops when the model is disposed, and can be bound again', () => {
    const { doc, text, model, binding } = setup('abc');
    model.dispose();
    model.edit([[0, 0, 'ignored ']]);
    expect(text.toString()).toBe('abc');
    binding.destroy();
    const again = new MonacoBinding({ monaco: fakeMonaco, text, model: model.real, document: null });
    expect(model.getValue()).toBe('abc');
    model.edit([[3, 0, 'd']]);
    expect(doc.getText(TEXT_NAME).toString()).toBe('abcd');
    again.destroy();
  });
});

it('replaces the whole text as one step that can be undone by itself', () => {
  const { model, text, binding, updateCount } = setup('one two');
  model.edit([[7, 0, '!']]);
  binding.replaceText('one\r\n2');
  expect([text.toString(), model.getValue()]).toEqual(['one\n2', 'one\n2']);
  expect(updateCount()).toBe(2);
  model.edit([[5, 0, '?']]);
  binding.undo();
  expect(text.toString()).toBe('one\n2');
  binding.undo();
  expect([text.toString(), model.getValue()]).toEqual(['one two!', 'one two!']);
  binding.undo();
  expect(text.toString()).toBe('one two');
});

it('can show other names than the ones that peers claim', () => {
  const { awareness, doc, style, text } = setup('abc');
  const position = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 1));
  let known = false;
  const binding = new MonacoBinding({
    monaco: fakeMonaco, text, model: new FakeModel('').real, awareness,
    nameOf: ({ id }) => (known ? `real${id}` : 'unknown'),
    document: { createElement: () => style, head: { appendChild: () => {} } } as unknown as Document,
  });
  awareness.states.set(doc.clientID + 1, { user: { id: '7', name: 'Impostor' }, selection: { anchor: position, head: position } });
  binding.refreshPeers();
  expect(style.textContent).toContain('"unknown"');
  known = true;
  binding.refreshPeers();
  expect(style.textContent).toContain('"real7"');
  expect(style.textContent).not.toContain('Impostor');
  binding.destroy();
});
