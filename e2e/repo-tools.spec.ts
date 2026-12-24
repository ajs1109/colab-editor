// Go to file, download as zip, and what others are doing, on the repository page.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { joinRepository } from '../src/components/repo/room';
import { EditorPage, RepoPage, toast, visit } from './support/pages';
import { type Account, commitFile, createAccount, createRepo, type Repo } from './support/stack';
import { expect, test } from './support/test';

const finder = (page: Page) => page.getByRole('dialog', { name: 'Go to file' });
const option = (page: Page, path: string) => finder(page).getByRole('option', { name: path, exact: true });
const newCommits = (page: Page) => page.getByRole('status').filter({ hasText: 'New commits' });
const userId = async (account: Account) => (await account.api.auth.getSession()).data.session!.user.id;

async function addMember(owner: Account, repo: Repo, member: Account, role: string) {
  const invited = await owner.api.rpc('invite_member', {
    p_project_id: repo.id, p_username: member.username, p_email: null, p_role: role,
  });
  if (invited.error) throw invited.error;
  const accepted = await member.api.rpc('respond_to_invite', { p_project_id: repo.id, p_accept: true });
  if (accepted.error) throw accepted.error;
}

/** Leaves live edits in a file, as the editor would. The database doesn't look into them. */
async function editLive(by: Account, repo: Repo, path: string, committed: string) {
  const data = Buffer.from('anything').toString('base64');
  const sha = createHash('sha256').update(committed).digest('hex');
  const opened = await by.api.rpc('collab_open', { p_project_id: repo.id, p_path: path, p_seed: data, p_seed_blob_sha: sha });
  if (opened.error) throw opened.error;
  const pushed = await by.api.rpc('collab_push', {
    p_project_id: repo.id, p_path: path, p_generation: opened.data.generation, p_update: data,
  });
  if (pushed.error) throw pushed.error;
}

test('go to a file with the keyboard, the mouse and at an old commit', async ({ page }) => {
  const owner = await createAccount('finder');
  const repo = await createRepo(owner, {
    isPublic: true,
    files: { 'src/server/access.ts': 'one\n', 'src/access/index.ts': 'two\n', 'docs/guide.md': 'three\n' },
  });
  await visit(page, repo.path);
  await page.keyboard.press('ControlOrMeta+p');
  const input = finder(page).getByRole('combobox', { name: 'File name or path' });
  await expect(input).toBeFocused();
  await expect(finder(page).getByRole('option')).toHaveCount(4);

  await input.pressSequentially('access');
  await expect(finder(page).getByRole('option')).toHaveCount(2);
  // The file name counts for more than the folder.
  const [first, second] = [option(page, 'src/server/access.ts'), option(page, 'src/access/index.ts')];
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', (await first.getAttribute('id'))!);
  await input.press('ArrowDown');
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id'))!);
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(finder(page)).toBeHidden();
  await expect(page).toHaveURL(`${repo.path}?path=src/server/access.ts`);
  await expect(new RepoPage(page).content()).toContainText('one');

  // Escape returns to where it was opened from; nothing found is said.
  const button = page.getByRole('button', { name: 'Go to file' });
  await button.click();
  await input.fill('no such file');
  await expect(finder(page).getByRole('status')).toHaveText('No matching files');
  await input.press('Enter');
  await input.press('Escape');
  await expect(finder(page)).toBeHidden();
  await expect(button).toBeFocused();

  // On a phone, at a commit: there is a button, and it stays at that commit.
  await page.setViewportSize({ width: 375, height: 700 });
  await visit(page, `${repo.path}/commits`);
  await page.getByRole('link', { name: 'Add files' }).click();
  await page.getByRole('link', { name: 'Browse files', exact: true }).click();
  await button.click();
  await input.fill('guide');
  await option(page, 'docs/guide.md').click();
  await expect(page).toHaveURL(/\/tree\/[0-9a-f-]+\/docs\/guide\.md$/);
  await expect(new RepoPage(page).content()).toContainText('three');
  await expect(button).toBeVisible();
});

test('download the latest version or an older one as a zip', async ({ openAs }, testInfo) => {
  const owner = await createAccount('zipper');
  const repo = await createRepo(owner, { files: { 'größe/日本 🌱.txt': 'old\n', 'a.txt': 'same\n' } });
  await commitFile(owner, repo, 'größe/日本 🌱.txt', 'new\n');
  const page = await openAs(owner);

  const downloadAndUnpack = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download zip' }).click(),
    ]);
    const name = download.suggestedFilename();
    expect(name).toMatch(new RegExp(`^${repo.name}-[0-9a-f]{7}\\.zip$`));
    const folder = testInfo.outputPath(name.replace('.zip', ''));
    mkdirSync(folder, { recursive: true });
    await download.saveAs(`${folder}/a.zip`);
    execFileSync('unzip', ['-q', 'a.zip'], { cwd: folder });
    return `${folder}/${name.replace('.zip', '')}`;
  };

  await visit(page, repo.path);
  const latest = await downloadAndUnpack();
  expect(readFileSync(`${latest}/größe/日本 🌱.txt`, 'utf8')).toBe('new\n');
  expect(readFileSync(`${latest}/README.md`, 'utf8')).toBe('# Hello\n');

  await visit(page, `${repo.path}/commits`);
  await page.getByRole('link', { name: 'Add files' }).click();
  const older = await downloadAndUnpack();
  expect(readFileSync(`${older}/größe/日本 🌱.txt`, 'utf8')).toBe('old\n');
  expect(statSync(`${older}/a.txt`).size).toBe(5);
});

test('no zip of a private repository for anyone else', async ({ openAs }) => {
  const [owner, stranger] = await Promise.all([createAccount('owner'), createAccount('other')]);
  const repo = await createRepo(owner);
  const { data } = await owner.api.from('projects').select('head_commit_id').eq('id', repo.id).single();
  const url = `/api/repo${repo.path}/zip`;

  const page = await openAs(stranger);
  for (const query of ['', '?check=1', `?commit=${data!.head_commit_id}`]) {
    const answer = await page.request.get(url + query);
    expect(answer.status()).toBe(404);
    expect(await answer.json()).toEqual({ error: 'Repository not found' });
  }
  const nobody = await openAs(null);
  // The middleware may turn signed-out visitors away before the route does.
  expect([401, 404]).toContain((await nobody.request.get(url)).status());

  const own = await openAs(owner);
  expect((await own.request.get(`${url}?commit=00000000-0000-4000-8000-000000000000`)).status()).toBe(404);
  // The page says why, instead of leaving for an error.
  await visit(own, repo.path);
  await own.route('**/zip?*', (route) => route.fulfill({ status: 413, json: { error: 'This is too much.' } }));
  await own.getByRole('link', { name: 'Download zip' }).click();
  await expect(toast(own, 'This is too much.')).toBeVisible();
  await expect(own).toHaveURL(repo.path);
});

test('anyone can download a public repository', async ({ page }) => {
  const owner = await createAccount('giver');
  const repo = await createRepo(owner, { isPublic: true });
  const answer = await page.request.get(`/api/repo${repo.path}/zip`);
  expect(answer.status()).toBe(200);
  expect(answer.headers()['content-type']).toBe('application/zip');
});

test('see who is editing, uncommitted changes and new commits', async ({ openAs }) => {
  const [owner, writer, reader] = await Promise.all([createAccount('owner'), createAccount('writer'), createAccount('reader')]);
  const repo = await createRepo(owner, { isPublic: true });
  await addMember(owner, repo, writer, 'write');
  const page = await openAs(owner);
  // Through the app, which also records the folders
  const files = { 'src/deep/app.ts': 'app\n', 'notes.txt': 'notes\n' };
  const added = await page.request.post(`/api/repo${repo.path}/commits`, {
    data: {
      message: 'Add files',
      changes: Object.entries(files).map(([path, content]) => ({ action: 'create', type: 'file', path, content })),
    },
  });
  expect(added.ok()).toBe(true);
  await visit(page, repo.path);
  const row = (name: string) => page.getByRole('region', { name: 'Files' }).getByRole('listitem').filter({ hasText: name });
  await expect(row('notes.txt')).toBeVisible();

  // Someone who can only read claims to edit, which must not show.
  const fake = joinRepository(reader.api, repo.id);
  fake.setEditing({ userId: await userId(reader), path: 'notes.txt' });
  const member = joinRepository(writer.api, repo.id);
  try {
    member.setEditing({ userId: await userId(writer), path: 'src/deep/app.ts' });
    await expect(row('src')).toContainText(`${writer.username} is editing`);
    await page.getByRole('button', { name: '1 person editing now' }).click();
    await page.getByRole('menuitem', { name: writer.username }).click();
    await expect(page).toHaveURL(`${repo.path}?path=src/deep/app.ts`);
    await expect(page.getByText(`${writer.username} is editing`).first()).toBeVisible();

    await editLive(writer, repo, 'notes.txt', 'notes\n');
    await editLive(owner, repo, 'notes.txt', 'notes\n');
    await visit(page, repo.path);
    await expect(row('notes.txt')).toContainText(`Uncommitted changes by ${owner.username} and ${writer.username}`);
    await expect(row('notes.txt')).not.toContainText('is editing');
    await expect(row('src')).toContainText(`${writer.username} is editing`);

    await commitFile(writer, repo, 'src/deep/app.ts', 'changed\n');
    await expect(newCommits(page)).toContainText(`New commits by ${writer.username}`);
    // Nothing has changed until asked for.
    await expect(page.getByRole('link', { name: '2 commits' })).toBeVisible();
    await newCommits(page).getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByRole('link', { name: '3 commits' })).toBeVisible();
    await expect(newCommits(page)).toBeHidden();

    member.leave();
    await expect(row('src')).not.toContainText('is editing');

    // Not for one's own commits
    await new RepoPage(page).createFile('mine.txt');
    await expect(page.getByRole('link', { name: '4 commits' })).toBeVisible();
    await expect(newCommits(page)).toBeHidden();
  } finally {
    fake.leave();
    member.leave();
    await Promise.all([reader, writer].map(({ api }) => api.realtime.disconnect()));
  }
});

// The two pages take turns on one realtime channel.
test('going from the repository to the editor and back is announced to others', async ({ openAs }) => {
  const [owner, writer] = await Promise.all([createAccount('owner'), createAccount('writer')]);
  const repo = await createRepo(owner, { files: { 'notes.txt': 'notes\n' } });
  await addMember(owner, repo, writer, 'write');
  const [watching, editing] = [await openAs(owner), await openAs(writer)];
  await visit(watching, repo.path);
  const row = watching.getByRole('listitem').filter({ hasText: 'notes.txt' });

  await visit(editing, repo.path);
  const pages = new RepoPage(editing);
  await pages.openFile('notes.txt');
  await pages.editLink().click();
  await new EditorPage(editing).ready();
  await expect(row).toContainText(`${writer.username} is editing`, { timeout: 20_000 }); // at most every 7.5 s

  await commitFile(owner, repo, 'notes.txt', 'from elsewhere\n');
  await expect(new EditorPage(editing).text()).toContainText('from elsewhere');

  await editing.goBack();
  await expect(pages.content()).toBeVisible();
  await expect(row).not.toContainText('is editing', { timeout: 20_000 });
});

test('the page works without realtime', async ({ openAs }) => {
  const owner = await createAccount('offline');
  const repo = await createRepo(owner, { files: { 'notes.txt': 'notes\n' } });
  await editLive(owner, repo, 'notes.txt', 'notes\n');
  const page = await openAs(owner);
  let attempts = 0;
  await page.routeWebSocket(/\/realtime\//, (socket) => {
    attempts++;
    return socket.close();
  });
  await visit(page, repo.path);
  await expect.poll(() => attempts).toBeGreaterThan(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'notes.txt' })).toContainText('Uncommitted changes');
  const pages = new RepoPage(page);
  await pages.openFile('notes.txt');
  await expect(pages.content()).toContainText('notes');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(page.getByRole('region', { name: /notifications/i }).getByRole('status')).toHaveCount(0);
});
