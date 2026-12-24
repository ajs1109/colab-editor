import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { EditorPage, signIn, toast } from './support/pages';
import {
  type Account, addMember, commitFile, createAccount, createRepo, deleteFile, draftEditors, readFile, realtime,
  setClosed,
} from './support/stack';
import { expect, test, withoutInterception } from './support/test';

const FILE = 'src/plan.txt';

/** Two people who may both edit, with the same file open. */
async function openTogether(openAs: (account: Account | null) => Promise<Page>, content = 'one\ntwo\n') {
  const [ada, bob] = await Promise.all([createAccount('ada'), createAccount('bob')]);
  const repo = await createRepo(ada, { files: { [FILE]: content } });
  await addMember(ada, repo, bob, 'write');
  const pages = await Promise.all([openAs(ada), openAs(bob)]);
  const [a, b] = pages.map((page) => new EditorPage(page));
  await Promise.all([a.open(repo, FILE), b.open(repo, FILE)]);
  await expect(a.page.getByText('2 people in this file')).toBeVisible();
  await expect(b.page.getByText('2 people in this file')).toBeVisible();
  return { ada, bob, repo, a, b };
}

test('typing at the same time gives everyone the same text, which outlives the page', async ({ openAs }) => {
  const { ada, bob, repo, a, b } = await openTogether(openAs);
  await Promise.all([a.typeAt('Home', 'written by ada\n'), b.append('written by bob')]);
  const merged = 'written by ada\none\ntwo\nwritten by bob';
  await a.expectText(merged);
  await b.expectText(merged);

  // Each sees the other's cursor, with the name from the database.
  for (const [editor, other] of [[a, bob], [b, ada]] as const) {
    await expect(editor.cursors()).toHaveCount(1);
    const label = await editor.cursors().evaluate((cursor) => getComputedStyle(cursor, '::after').content);
    expect(label).toContain(other.username);
  }

  for (const editor of [a, b]) await expect(editor.status('Draft saved')).toBeVisible();
  await expect(a.page.getByText(`Uncommitted changes by you and ${bob.username}`)).toBeVisible();
  await expect.poll(() => draftEditors(ada, repo, FILE)).toEqual([ada.username, bob.username].sort());
  expect(await readFile(ada, repo, FILE)).toBe('one\ntwo\n');

  await a.page.reload();
  await a.ready();
  await a.expectText(merged);
  await expect(a.page.getByText(`Uncommitted changes by you and ${bob.username}`)).toBeVisible();
});

test('leaving right after typing keeps the edits, even if nobody else is there', async ({ openAs, problems }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: { [FILE]: 'one\n' } });
  const page = await openAs(ada);
  const editor = new EditorPage(page);
  // The browser asks, because at that moment the edits aren't stored yet.
  page.on('dialog', (dialog) => dialog.accept());

  await editor.open(repo, FILE);
  await editor.append('last words');
  await withoutInterception(page, problems, () => page.goto('about:blank'));
  await expect.poll(() => draftEditors(ada, repo, FILE)).toEqual([ada.username]);
  await editor.open(repo, FILE);
  await editor.expectText('one\nlast words');

  // The same by a link, which doesn't unload the page.
  await editor.append(', really');
  await page.getByRole('main').getByRole('link', { name: `${ada.username}/${repo.name}` }).click();
  await expect(page).toHaveURL(repo.path);
  await page.goBack();
  await editor.ready();
  await editor.expectText('one\nlast words, really');
});

test('a commit saves what everyone typed and shows up for the others', async ({ openAs }) => {
  const { ada, bob, repo, a, b } = await openTogether(openAs);
  await b.typeAt('Home', 'B');
  await a.expectText('Bone\ntwo\n');
  await a.append('A');
  await a.commit('Both of us');
  expect(await readFile(ada, repo, FILE)).toBe('Bone\ntwo\nA');
  await expect(toast(b.page, `${ada.username} committed ${FILE}`)).toBeVisible();
  for (const editor of [a, b]) await expect(editor.status('Up to date')).toBeVisible();

  // Both go on in the same draft, and Ctrl/Cmd+S commits.
  await b.append('!');
  await expect(a.page.getByText(`Uncommitted changes by ${bob.username}`)).toBeVisible();
  await b.page.keyboard.press('ControlOrMeta+s');
  await expect(toast(b.page, 'Changes committed')).toBeVisible();
  await expect(a.status('Up to date')).toBeVisible();
  expect(await readFile(ada, repo, FILE)).toBe('Bone\ntwo\nA!');
});

test('a commit made elsewhere is taken over, and later edits build on it', async ({ openAs }) => {
  const ada = await createAccount('late');
  const repo = await createRepo(ada, { files: { [FILE]: 'old plan\n', 'other.txt': '' } });
  const editor = new EditorPage(await openAs(ada));
  await editor.open(repo, FILE);

  await commitFile(ada, repo, FILE, 'new plan\n');
  await editor.expectText('new plan\n');
  await expect(editor.status('Up to date')).toBeVisible();
  await commitFile(ada, repo, 'other.txt', 'unrelated');
  await editor.append('a note');
  await editor.commit('Add a note');
  expect(await readFile(ada, repo, FILE)).toBe('new plan\na note');
});

test('a commit that conflicts leaves the choice to the user', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: { [FILE]: 'old\n' } });
  const editor = new EditorPage(await openAs(ada));
  const { page } = editor;
  await editor.open(repo, FILE);
  const dialog = page.getByRole('dialog', { name: 'Someone else changed this file' });

  // Hold the commit back until the other one is there.
  await editor.append('mine');
  await page.route('**/commits', async (route) => {
    await commitFile(ada, repo, FILE, 'theirs\n', { force: true });
    await route.continue();
  }, { times: 1 });
  await page.getByLabel('Commit message').fill('My version');
  await editor.commitButton().click();
  await expect(dialog).toContainText('Nothing has been committed');
  await expect(page.getByText('Not committed.')).toHaveCount(0);
  await expect(dialog.getByText('mine', { exact: true })).toBeVisible();
  await expect(dialog.getByText('theirs', { exact: true })).toBeVisible();
  expect(await readFile(ada, repo, FILE)).toBe('theirs\n');
  await dialog.getByRole('button', { name: 'Commit mine on top' }).click();
  await expect(toast(page, 'Changes committed')).toBeVisible();
  expect(await readFile(ada, repo, FILE)).toBe('old\nmine');

  // The same while not committing: nothing pops up, but the text is offered.
  await editor.append(' again');
  await expect(editor.status('Draft saved')).toBeVisible();
  await commitFile(ada, repo, FILE, 'theirs again\n', { force: true });
  await editor.expectText('theirs again\n');
  await page.getByRole('button', { name: 'Compare' }).click();
  await dialog.getByRole('button', { name: 'Discard mine, keep the latest' }).click();
  await expect(dialog).toBeHidden();
  await editor.expectText('theirs again\n');
  await expect(editor.status('Up to date')).toBeVisible();
});

test('a visitor without an account follows along', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { isPublic: true, files: { [FILE]: 'one\n' } });
  const reader = new EditorPage(await openAs(null));
  await reader.open(repo, FILE, { readOnly: true });
  await reader.expectText('one\n');

  const writer = new EditorPage(await openAs(ada));
  await writer.open(repo, FILE);
  await writer.append('live');
  await reader.expectText('one\nlive');
  await expect(reader.cursors()).toHaveCount(1);
  await expect(reader.commitButton()).toHaveCount(0);
  await reader.append('no');
  await reader.expectText('one\nlive');
});

test('edits made offline are kept and merged', async ({ openAs }) => {
  const { a, b } = await openTogether(openAs);
  await a.page.context().setOffline(true);
  await realtime('disconnect', {});
  await a.typeAt('Home', 'offline ');
  await expect(a.status('Offline')).toBeVisible();
  await b.append('online');
  await expect(b.status('Draft saved')).toBeVisible();
  await a.expectText('offline one\ntwo\n');

  await a.page.context().setOffline(false);
  await a.expectText('offline one\ntwo\nonline');
  await b.expectText('offline one\ntwo\nonline');
  await expect(a.status('Draft saved')).toBeVisible();
});

test('undo takes back only your own edits, and discarding can be undone', async ({ openAs }) => {
  const { a, b } = await openTogether(openAs);
  await a.typeAt('Home', 'A');
  await b.expectText('Aone\ntwo\n');
  await b.append('B');
  await a.expectText('Aone\ntwo\nB');
  await a.page.keyboard.press('ControlOrMeta+z');
  await b.expectText('one\ntwo\nB');
  await a.expectText('one\ntwo\nB');
  await a.page.keyboard.press('ControlOrMeta+Shift+z');
  await b.expectText('Aone\ntwo\nB');

  await b.page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(b.page.getByRole('dialog')).toContainText('for everyone');
  await b.page.getByRole('button', { name: 'Discard for everyone' }).click();
  await a.expectText('one\ntwo\n');
  await b.expectText('one\ntwo\n');
  await b.append('');
  await b.page.keyboard.press('ControlOrMeta+z');
  await a.expectText('Aone\ntwo\nB');
});

test('a file deleted or a repository closed while it is open', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: { [FILE]: 'one\n' } });
  const editor = new EditorPage(await openAs(ada));
  const { page } = editor;
  await editor.open(repo, FILE);

  await setClosed(ada, repo, true);
  await editor.append('x');
  await expect(editor.status('Repository closed, read-only')).toBeVisible();
  await expect(editor.commitButton()).toHaveCount(0);
  await setClosed(ada, repo, false);
  // It also looks by itself once a minute, which on a slow machine can come first.
  await page.getByRole('button', { name: 'Retry' }).or(editor.status('Draft saved')).first().click();
  await expect(editor.status('Draft saved')).toBeVisible();

  await deleteFile(ada, repo, FILE);
  await expect(page.getByRole('heading', { name: 'This file was renamed or deleted' })).toBeVisible();
  await expect(page.getByLabel('Last text of the file')).toHaveText('one\nx');
  await expect(page.getByText('Its uncommitted changes are only here')).toBeVisible();
});

test('a draft that nobody can read is started over from the latest commit', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: { [FILE]: 'one\n' } });
  const { error } = await ada.api.rpc('collab_open', {
    p_project_id: repo.id, p_path: FILE, p_seed: 'CQkJ',
    p_seed_blob_sha: createHash('sha256').update('one\n').digest('hex'),
  });
  expect(error).toBeNull();
  const editor = new EditorPage(await openAs(ada));
  await editor.page.goto(`${repo.path}/edit/${FILE}`);
  await expect(editor.status('The live draft is damaged')).toBeVisible();
  await editor.page.getByRole('button', { name: 'Start over' }).click();
  await editor.page.getByRole('dialog').getByRole('button', { name: 'Start over for everyone' }).click();
  await editor.ready();
  await editor.expectText('one\n');
  await editor.append('two');
  await expect(editor.status('Draft saved')).toBeVisible();
});

test('live editing uses private channels only', async ({ page }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { isPublic: true, files: { [FILE]: 'secret\n' } });
  const joins: { topic: string; isPrivate: boolean }[] = [];
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      const [, , topic, event, body] = typeof payload === 'string' ? JSON.parse(payload) : [];
      if (event === 'phx_join') joins.push({ topic, isPrivate: body.config.private });
    })
  );
  await signIn(page, ada);
  const editor = new EditorPage(page);
  await editor.open(repo, FILE);
  await expect.poll(() => joins.length).toBeGreaterThanOrEqual(2);
  expect(joins.filter(({ isPrivate }) => !isPrivate)).toEqual([]);
  expect(joins.map(({ topic }) => topic.replace(/[0-9a-f]{64}$/, '#')).sort()).toEqual([
    `realtime:doc:${repo.id}:#`,
    `realtime:repo:${repo.id}`,
  ]);
});

test('an editor that cannot be loaded still shows the file', async ({ page, problems }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { isPublic: true, files: { [FILE]: 'readable\n' } });
  await page.route('**/loader.js', (route) => route.abort());
  await page.goto(`${repo.path}/edit/${FILE}`);
  await expect(page.getByRole('alert').filter({ hasText: 'could not be loaded' })).toBeVisible();
  await expect(page.getByText('readable')).toBeVisible();
  await page.unroute('**/loader.js');
  await page.getByRole('button', { name: 'Try again' }).click();
  await new EditorPage(page).ready();
  // The loader package leaves the rejected promise unhandled, although the page handles it.
  expect(problems.splice(0)).toEqual([`uncaught on ${page.url()}: `]);
});

test.describe('on Windows', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  });

  test('new files get LF line endings, and existing ones keep theirs', async ({ page }) => {
    const owner = await createAccount('win');
    const files = { 'new.txt': '', 'crlf.txt': 'a\r\nb\r\n', 'mixed.txt': 'a\r\nb\nc\n' };
    const repo = await createRepo(owner, { files });
    await signIn(page, owner);
    const editor = new EditorPage(page);
    for (const [file, typed, expected] of [
      ['new.txt', 'one\ntwo', 'one\ntwo'],
      ['crlf.txt', 'c\nd', 'a\r\nb\r\nc\r\nd'],
      ['mixed.txt', 'd\ne', 'a\r\nb\nc\nd\ne'],
    ]) {
      await editor.open(repo, file);
      await editor.append(typed);
      await editor.commit(`Change ${file}`);
      expect(await readFile(owner, repo, file)).toBe(expected);
    }
  });
});
