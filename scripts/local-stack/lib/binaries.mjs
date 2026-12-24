// Downloads the published release binaries of PostgREST and GoTrue (supabase/auth), pinned
// by version and SHA-256, into a cache outside the repository.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const POSTGREST = 'https://github.com/PostgREST/postgrest/releases/download/v14.18';
const AUTH = 'https://github.com/supabase/auth/releases/download/v2.200.0';

// To upgrade: change the version, download the new file and put its `sha256sum` here.
const RELEASES = {
  'linux-x64': {
    postgrest: [`${POSTGREST}/postgrest-v14.18-linux-static-x86-64.tar.xz`, '98de1c0be7787aea5f5e11a25f303ea0077634d6fc1000b687bfa825fd27d299'],
    auth: [`${AUTH}/auth-v2.200.0-x86.tar.gz`, '84447339cac18d6932a2fb849e021056c9e0a8a74a65c433cde9af16851dafe1'],
  },
  'linux-arm64': {
    postgrest: [`${POSTGREST}/postgrest-v14.18-ubuntu-aarch64.tar.xz`, '960676de3fb8102393adfff7f74d40aa131b52abe0ba63b6a5594c44c3a67569'],
    auth: [`${AUTH}/auth-v2.200.0-arm64.tar.gz`, '8f0445af13377c0c9e691dd74fa9488316edf66767f2937427c962763f894a18'],
  },
};

const exists = (file) => access(file).then(() => true, () => false);

async function install(name, url, sha256, cache) {
  const target = path.join(cache, `${name}-${sha256.slice(0, 16)}`);
  if (await exists(target)) return target;

  console.error(`local-stack: downloading ${url}`);
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(path.join(cache, `.${name}-`));
  try {
    const archive = path.join(work, 'archive');
    // curl rather than fetch: it honours HTTPS_PROXY and the system's certificates.
    await run('curl', ['-fsSL', '--retry', '3', '--max-time', '300', '-o', archive, url]);
    const actual = createHash('sha256').update(await readFile(archive)).digest('hex');
    if (actual !== sha256) throw new Error(`${url} has SHA-256 ${actual}, expected ${sha256}`);

    const unpacked = path.join(work, 'unpacked');
    await mkdir(unpacked);
    await run('tar', ['--no-same-owner', '-xf', archive, '-C', unpacked]);
    // A rename is atomic, so stacks starting at the same time can't see half of it.
    await rename(unpacked, target).catch(async (error) => {
      if (!(await exists(target))) throw error;
    });
    return target;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Paths of the `postgrest` executable and of the directory with `auth` and its migrations. */
export async function getBinaries() {
  const release = RELEASES[`${process.platform}-${process.arch}`];
  if (!release) throw new Error(`local-stack: no pinned binaries for ${process.platform}-${process.arch}`);
  const cache =
    process.env.LOCAL_STACK_CACHE ||
    path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'colab-local-stack');
  const [postgrest, auth] = await Promise.all([
    install('postgrest', ...release.postgrest, cache),
    install('auth', ...release.auth, cache),
  ]);
  return { postgrest: path.join(postgrest, 'postgrest'), authDir: auth };
}
