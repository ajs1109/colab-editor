import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { File as RepoFile } from '@/types/project';
import { archiveName, archiveStream, contentDisposition, entryPath } from './archive';

const DATE = new Date(2026, 11, 24, 12, 30, 0);
const dir = (path: string): RepoFile => ({ id: path, path, name: path, type: 'dir', is_directory: true });
/** Its hash is its path, unless two files are to share one. */
const file = (path: string, size = 1, blob_sha: string | null = path): RepoFile => ({
  id: path, path, name: path, type: 'file', size, blob_sha, is_directory: false,
});
const loader = (contents: Record<string, string> = {}) =>
  vi.fn(async (shas: string[]) => new Map(shas.map((sha) => [sha, contents[sha] ?? `<${sha}>`])));

async function build(files: RepoFile[], load = loader()): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(archiveStream(files, 'top', DATE, load)).arrayBuffer());
}
async function unpack(files: RepoFile[], load = loader()): Promise<Record<string, string>> {
  const entries = unzipSync(await build(files, load));
  return Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, strFromU8(bytes)]));
}

afterEach(() => vi.restoreAllMocks());

describe('archiveStream', () => {
  it('has all files, and folders even if empty, in one top folder', async () => {
    const files = [dir('src'), dir('src/empty'), file('README.md'), file('src/a.ts'), file('src/void', 0)];
    expect(await unpack(files, loader({ 'src/void': '' }))).toEqual({
      'top/': '', 'top/src/': '', 'top/src/empty/': '',
      'top/README.md': '<README.md>', 'top/src/a.ts': '<src/a.ts>', 'top/src/void': '',
    });
    expect(await unpack([])).toEqual({ 'top/': '' });
  });

  it('can be unpacked with unzip: names, contents, dates and permissions', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'zip-test-'));
    try {
      const text = 'grün 🌱 ' + 'long '.repeat(100_000);
      writeFileSync(
        path.join(work, 'a.zip'),
        await build([dir('empty'), file('größe/日本 🌱.txt', text.length), file('plain')], loader({ 'größe/日本 🌱.txt': text }))
      );
      execFileSync('unzip', ['-q', 'a.zip'], { cwd: work });
      expect(readFileSync(path.join(work, 'top/größe/日本 🌱.txt'), 'utf8')).toBe(text);
      expect(statSync(path.join(work, 'top/empty')).isDirectory()).toBe(true);
      const plain = statSync(path.join(work, 'top/plain'));
      expect(plain.mode & 0o777).toBe(0o644);
      expect(plain.mtime).toEqual(DATE);
    } finally {
      rmSync(work, { recursive: true });
    }
  });

  it('never leaves the top folder and never writes a path twice', async () => {
    const files = [
      file('/etc/passwd'), file('../../up'), file('a/../../b'), file('c\\..\\d'), file('./e//f'), file('g\nh'),
      file('same.txt'), file('./same.txt'), file('/same.txt'), file('..'), file('/'),
    ];
    expect(Object.keys(await unpack(files))).toEqual([
      'top/', 'top/etc/passwd', 'top/__/__/up', 'top/a/__/__/b', 'top/c/__/d', 'top/e/f', 'top/g_h',
      'top/same.txt', 'top/same (2).txt', 'top/same (3).txt', 'top/__', 'top/file',
    ]);
  });

  it('reads in small batches, and only as fast as it is read', async () => {
    const load = loader();
    const MB = 1024 * 1024;
    const files = [...Array.from({ length: 120 }, (_, i) => file(`s${i}`)), ...Array.from({ length: 30 }, (_, i) => file(`b${i}`, MB))];
    const reader = archiveStream(files, 'top', DATE, load).getReader();
    expect(load).not.toHaveBeenCalled();
    await reader.read();
    await vi.waitFor(async () => {
      await reader.read();
      expect(load).toHaveBeenCalled();
    });
    expect(load.mock.calls.map(([shas]) => shas.length)).toEqual([50, 50, 23]);
    await reader.cancel();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('breaks off when contents are missing or cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(build([file('a')], vi.fn(async () => new Map()))).rejects.toThrow('missing');
    await expect(build([file('a')], vi.fn(async () => { throw new Error('offline'); }))).rejects.toThrow('offline');
    // A file from before contents were hashed reads as empty everywhere.
    expect(await unpack([file('old', 0, null)])).toEqual({ 'top/': '', 'top/old': '' });
  });
});

it('entryPath keeps ordinary paths as they are', () => {
  for (const name of ['src/a b.ts', '.github/x..y', '...', 'ä/日本']) expect(entryPath(name)).toBe(name);
});

it('names archives after the repository', () => {
  const id = 'abcdef12-0000-4000-8000-000000000000';
  expect(archiveName('my.repo_1', id)).toBe('my.repo_1-abcdef1');
  expect(archiveName('../..', id)).toBe('_____-abcdef1');
  expect(archiveName('a/b: "c"', id)).toBe('a_b_ _c_-abcdef1');
  expect(archiveName('/', id)).toBe('repository-abcdef1');
});

it('gives a file name for old and new browsers', () => {
  expect(contentDisposition('a-b.zip')).toBe(`attachment; filename="a-b.zip"; filename*=UTF-8''a-b.zip`);
  expect(contentDisposition(`grün "100%" (it's)\r\n.zip`)).toBe(
    `attachment; filename="gr_n _100__ (it's)__.zip"; filename*=UTF-8''gr%C3%BCn%20%22100%25%22%20%28it%27s%29%0D%0A.zip`
  );
  expect(() => new Headers({ 'content-disposition': contentDisposition('日本\ud800\n.zip') })).not.toThrow();
});
