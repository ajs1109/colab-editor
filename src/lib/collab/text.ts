import * as Y from 'yjs';

/** Name of the only root type in a collab doc. */
export const TEXT_NAME = 'content';

/** Yjs stores text as UTF-8, which cannot hold half a surrogate pair. */
export function toWellFormed(text: string) {
  return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (match) =>
    match.length === 2 ? match : '\uFFFD'
  );
}

/**
 * The form in which text lives in the shared doc. Offsets in the doc and in Monaco must match,
 * so this mirrors what Monaco does on load: it hides a leading BOM, and we keep models on LF.
 */
export function normalizeText(text: string) {
  return toWellFormed(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
}

/** First version of a doc, to offer to the store. It is never merged into a live doc directly. */
export function createSeed(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText(TEXT_NAME).insert(0, normalizeText(text));
  const seed = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return seed;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
export { isHigh as isHighSurrogate, isLow as isLowSurrogate };

export interface TextEdit {
  start: number;
  deleteCount: number;
  insert: string;
}

/** The single edit that turns `from` into `to`, never cutting a surrogate pair. Null if equal. */
export function diffText(from: string, to: string): TextEdit | null {
  if (from === to) return null;
  const max = Math.min(from.length, to.length);
  let start = 0;
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  if (start > 0 && isHigh(from.charCodeAt(start - 1))) start--;
  let end = 0;
  while (end < max - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
  if (end > 0 && isLow(from.charCodeAt(from.length - end))) end--;
  return { start, deleteCount: from.length - end - start, insert: to.slice(start, to.length - end) };
}
