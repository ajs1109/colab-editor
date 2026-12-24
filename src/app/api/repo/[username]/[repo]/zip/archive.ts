// Builds the zip file of a repository piece by piece, so that only a few files are in memory
// at any time.
import { promisify } from 'node:util';
import { deflateRaw } from 'node:zlib';
import { Zip, ZipPassThrough } from 'fflate';
import type { File as RepoFile } from '@/types/project';

/** The most text one archive may contain: what can be read and sent within the time limit. */
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
/** Files and folders. The format without its 64-bit extension ends at 65,535. */
export const MAX_ARCHIVE_ENTRIES = 20_000;

// Contents are read in batches, this many at a time while the reader keeps up. A database
// request must stay short, and its answer has to fit in memory several times over.
const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_FILES = 50;
const BATCHES_AHEAD = 3;

export type LoadContents = (shas: string[]) => Promise<Map<string, string>>;

/**
 * A path as it is written to the archive. New files can't have such paths, but old rows
 * may: nothing may land outside of the folder that the archive is unpacked into.
 */
export function entryPath(path: string): string {
  return path
    .split(/[/\\]/)
    .map((part) => part.replace(/[\u0000-\u001f\u007f-\u009f]/g, '_'))
    .filter((part) => part && part !== '.')
    .map((part) => (/^\.\.\s*$/.test(part) ? '__' : part))
    .join('/');
}

/** Adds a number to paths that are already taken, before the extension. */
function uniquePath(path: string, taken: Set<string>): string {
  let unique = path;
  for (let n = 2; taken.has(unique); n++) unique = path.replace(/(\.[^./]*)?$/, (extension) => ` (${n})${extension}`);
  taken.add(unique);
  return unique;
}

function batches(files: RepoFile[]): RepoFile[][] {
  const result: RepoFile[][] = [];
  let bytes = Infinity;
  for (const file of files) {
    const size = file.size ?? 0;
    if (bytes + size > BATCH_BYTES || result[result.length - 1].length >= BATCH_FILES) {
      result.push([]);
      bytes = 0;
    }
    result[result.length - 1].push(file);
    bytes += size;
  }
  return result;
}

async function* loadAll(files: RepoFile[], load: LoadContents): AsyncGenerator<{ file: RepoFile; content: string }> {
  const waiting = batches(files);
  const loading: { batch: RepoFile[]; contents: Promise<Map<string, string>> }[] = [];
  for (;;) {
    while (waiting.length && loading.length < BATCHES_AHEAD) {
      const batch = waiting.shift()!;
      const contents = load(batch.flatMap(({ blob_sha }) => blob_sha ?? []));
      // It is awaited later; until then a failure must not count as unhandled.
      contents.catch(() => {});
      loading.push({ batch, contents });
    }
    const next = loading.shift();
    if (!next) return;
    const contents = await next.contents;
    for (const file of next.batch) {
      const content = file.blob_sha ? contents.get(file.blob_sha) : ''; // old files can lack a blob; they read as empty
      // Deleted or made private meanwhile. Better no archive than one with holes.
      if (content === undefined) throw new Error(`the content of a file is missing: ${file.blob_sha}`);
      yield { file, content };
    }
  }
}

const compress = promisify<Uint8Array, Buffer>(deflateRaw);

/**
 * Text that Node has already compressed. fflate's own ZipDeflate is slower, blocks other
 * requests, and keeps about 200 KB for each file until the archive is finished.
 */
class CompressedEntry extends ZipPassThrough {
  compression = 8;
  add(content: Uint8Array, compressed: Uint8Array) {
    // Called by push(), which adds up the size and the checksum of the original.
    this.process = () => this.ondata(null, compressed as Uint8Array<ArrayBuffer>, true);
    this.push(content, true);
  }
}

async function* write(files: RepoFile[], folder: string, date: Date, load: LoadContents): AsyncGenerator<Uint8Array> {
  let output: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else output.push(chunk);
  });
  const start = <T extends ZipPassThrough>(entry: T, mode: number): T => {
    entry.mtime = date;
    entry.os = 3; // Unix, which is what gives the mode its meaning
    entry.attrs = mode * 0x10000;
    zip.add(entry);
    return entry;
  };
  const addFolder = (path: string) => start(new ZipPassThrough(`${path}/`), 0o40755).push(new Uint8Array(), true);
  function* flush() {
    if (failure) throw failure;
    yield* output;
    output = [];
  }

  const taken = new Set<string>();
  addFolder(folder);
  for (const { path, type } of files) {
    const name = entryPath(path);
    // Several rows can end up as one folder; that does no harm.
    if (type !== 'dir' || !name || taken.has(name)) continue;
    taken.add(name);
    addFolder(`${folder}/${name}`);
  }
  yield* flush();

  const encoder = new TextEncoder();
  for await (const { file, content } of loadAll(files.filter(({ type }) => type === 'file'), load)) {
    const name = `${folder}/${uniquePath(entryPath(file.path) || 'file', taken)}`;
    const bytes = encoder.encode(content);
    const compressed = await compress(bytes);
    start(new CompressedEntry(name), 0o100644).add(bytes, compressed);
    yield* flush();
  }
  zip.end();
  yield* flush();
}

/**
 * The archive, with everything inside `folder`. Contents are only loaded as fast as the
 * stream is read, and no longer once it is cancelled. If something goes wrong it breaks off
 * with an error, which browsers show as a failed download.
 */
export function archiveStream(files: RepoFile[], folder: string, date: Date, load: LoadContents): ReadableStream<Uint8Array> {
  const chunks = write(files, folder, date, load);
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await chunks.next();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          console.error('A zip download broke off:', error);
          controller.error(error);
        }
      },
      async cancel() {
        await chunks.return(undefined);
      },
    },
    { highWaterMark: 0 }
  );
}

/** Safe as a file and folder name everywhere; repositories from before the rules can have any name. */
export const archiveName = (repo: string, commitId: string) =>
  `${entryPath(repo).replace(/[/:*?"<>|]/g, '_').replace(/^[.\s]+/, '') || 'repository'}-${commitId.slice(0, 7)}`;

/** `fileName` in both forms of RFC 6266: plain for old clients, and complete. */
export function contentDisposition(fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_');
  // encodeURIComponent throws on half of a surrogate pair.
  const complete = encodeURIComponent(fileName.replace(/\p{Surrogate}/gu, '_')).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${complete}`;
}
