// The files beside the editor, and going from one to another without loading the page.
import type { Dialog, Page } from '@playwright/test';
import { FileTreePage } from './support/file-tree';
import { EditorPage, RepoPage, visit } from './support/pages';
import {
  type Repo, addMember, commitFile, createAccount, createRepo, deleteFile, draftEditors, readFile, realtime,
} from './support/stack';
import { expect, test } from './support/test';

const FILES = { 'src/a.txt': 'text of a\n', 'src/b.txt': 'text of b\n', 'src/deep/c.txt': 'text of c\n', 'zoo.txt': 'text of zoo\n' };

// Monaco marks the other places of a word 50 ms after the cursor moved. If the file is left before
// that, it leaves a promise rejected with "Canceled", which is harmless but can't be caught from outside.
const LEFT_BY_MONACO = /^uncaught: .*Canceled: Canceled\n\s+at cancel \(.*\/monaco-editor@.*\n\s+at dispose \(/;
test.afterEach(({ problems }) => {
  problems.splice(0, problems.length, ...problems.filter((problem) => !LEFT_BY_MONACO.test(problem)));
});

async function open(page: Page, repo: Repo, file: string) {
  const editor = new EditorPage(page);
  await editor.open(repo, file);
  const files = new FileTreePage(page);
  await expect(files.tree()).toBeVisible();
  return { page, editor, files };
}

/** Commits as this person, but not from the page. */
async function commitElsewhere(page: Page, repo: Repo, changes: object[]) {
  const response = await page.request.post(`/api/repo${repo.path}/commits`, { data: { message: 'Elsewhere', changes } });
  expect(response.status()).toBe(200);
}

/** The kinds of channels that the page is in. Call it before opening the page. */
function watchChannels(page: Page) {
  const joined = new Set<string>();
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      const [, , topic, event] = typeof payload === 'string' ? JSON.parse(payload) : [];
      if (event === 'phx_join') joined.add(topic);
      if (event === 'phx_leave') joined.delete(topic);
    })
  );
  return () => Array.from(joined, (topic) => topic.split(':')[1]).sort();
}

const modelPaths = (page: Page) =>
  page.evaluate(() => (window as any).monaco.editor.getModels().map((model: any) => model.uri.path as string));

test('switching files keeps the edits, the address and the title in step', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const page = await openAs(ada);
  const joined = watchChannels(page);
  const { editor, files } = await open(page, repo, 'src/a.txt');
  await files.expectCurrent('a.txt');
  expect(await files.names()).toEqual(['src', 'deep', 'a.txt', 'b.txt', 'README.md', 'zoo.txt']);
  let loads = 0;
  page.on('load', () => loads++);

  await editor.append('edited');
  await page.getByLabel('Commit message').fill('Not yet');
  await files.item('b.txt').click();
  await expect(page).toHaveURL(`${repo.path}/edit/src/b.txt`);
  await expect(page).toHaveTitle(`src/b.txt · ${repo.path.slice(1)}`);
  await editor.expectText('text of b\n');
  await files.expectCurrent('b.txt');
  await expect(files.withEdits('a.txt')).toBeVisible();
  await expect(files.withEdits('b.txt')).toHaveCount(0);
  await expect(editor.status('Up to date')).toBeVisible();
  await editor.append('also');
  await expect(files.withEdits('b.txt')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(`${repo.path}/edit/src/a.txt`);
  await editor.expectText('text of a\nedited');
  await expect(page.getByLabel('Commit message')).toHaveValue('Not yet');
  await expect(page).toHaveTitle(`src/a.txt · ${repo.path.slice(1)}`);
  await page.goForward();
  await editor.expectText('text of b\nalso');
  await expect(editor.status('Draft saved')).toBeVisible();
  await editor.commit('Only b');
  expect(await readFile(ada, repo, 'src/b.txt')).toBe('text of b\nalso');
  expect(await readFile(ada, repo, 'src/a.txt')).toBe('text of a\n');
  await expect(files.withEdits('b.txt')).toHaveCount(0);
  await expect(files.withEdits('a.txt')).toBeVisible();
  expect(loads).toBe(0);
  // Only the open file is still connected.
  await expect.poll(joined).toEqual(['doc', 'repo']);
  expect(await modelPaths(page)).toEqual(['/src/b.txt']);

  // The same after loading the page again.
  await page.reload();
  await editor.ready();
  await editor.expectText('text of b\nalso');
  await page.goBack();
  await editor.expectText('text of a\nedited');
  await files.expectCurrent('a.txt');
});

test('coming back from another page to a file that was opened from the tree', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'src/a.txt');
  await files.item('zoo.txt').click();
  await editor.expectText('text of zoo\n');
  await page.getByRole('main').getByRole('link', { name: repo.path.slice(1) }).click();
  await expect(page).toHaveURL(repo.path);
  await expect(new RepoPage(page).entry('zoo.txt')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${repo.path}/edit/zoo.txt`);
  await editor.expectText('text of zoo\n');
  await files.expectCurrent('zoo.txt');
  await expect(page).toHaveTitle(/^zoo\.txt/);
});

test('fast switching ends with the right file and mixes nothing up', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const names = ['0.txt', '1.txt', '2.txt', '3.txt'];
  const repo = await createRepo(ada, { files: Object.fromEntries(names.map((name) => [name, `${name}\n`])) });
  const page = await openAs(ada);
  const joined = watchChannels(page);
  // Answers arrive late and in another order than they were asked for.
  await page.route('**/files?path=*', async (route) => {
    const delay = { '1': 400, '2': 200, '3': 50 }[/path=(\d)/.exec(route.request().url())?.[1] ?? ''] ?? 0;
    await new Promise((resolve) => setTimeout(resolve, delay));
    await route.continue().catch(() => {});
  });
  const { editor, files } = await open(page, repo, '0.txt');
  await editor.append('typed');
  for (const name of ['1.txt', '2.txt', '3.txt', '2.txt', '1.txt', '3.txt']) await files.item(name).click();
  await editor.expectText('3.txt\n');
  await expect(page).toHaveURL(`${repo.path}/edit/3.txt`);
  await expect(editor.status('Up to date')).toBeVisible();
  await editor.append('typed too');

  for (const name of ['0.txt', '1.txt', '0.txt']) await files.item(name).click();
  await editor.expectText('0.txt\ntyped');
  // In one go, so that the page is told of three steps at once.
  await page.evaluate(() => [1, 2, 3].forEach(() => window.history.back()));
  await expect(page).toHaveURL(`${repo.path}/edit/3.txt`);
  await editor.expectText('3.txt\ntyped too');

  await expect.poll(joined).toEqual(['doc', 'repo']);
  expect(await modelPaths(page)).toEqual(['/3.txt']);
  for (const name of ['1.txt', '2.txt']) expect(await draftEditors(ada, repo, name)).toEqual([]);
  for (const name of names) expect(await readFile(ada, repo, name)).toBe(`${name}\n`);
});

test('the tree is operated by keyboard', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'src/a.txt');
  const { keyboard } = page;
  await files.item('a.txt').focus();
  await keyboard.press('ArrowUp');
  await expect(files.item('deep')).toBeFocused();
  await expect(files.item('deep')).toHaveAttribute('aria-expanded', 'false');
  await keyboard.press('ArrowRight');
  await expect(files.item('deep')).toHaveAttribute('aria-expanded', 'true');
  await keyboard.press('ArrowRight');
  await expect(files.item('c.txt')).toBeFocused();
  await expect(files.item('c.txt')).toHaveAttribute('aria-level', '3');
  await keyboard.press('ArrowLeft');
  await expect(files.item('deep')).toBeFocused();
  await keyboard.press('ArrowLeft');
  await expect(files.item('c.txt')).toHaveCount(0);
  await keyboard.press('ArrowLeft');
  await expect(files.item('src')).toBeFocused();
  await keyboard.press('Space');
  await expect(files.item('src')).toHaveAttribute('aria-expanded', 'false');
  await keyboard.press('End');
  await expect(files.item('zoo.txt')).toBeFocused();
  await keyboard.press('Home');
  await expect(files.item('src')).toBeFocused();
  await keyboard.type('zo');
  await expect(files.item('zoo.txt')).toBeFocused();
  await keyboard.press('Enter');
  await editor.expectText('text of zoo\n');
  await expect(files.item('zoo.txt')).toBeFocused();

  await keyboard.press('F2');
  await expect(files.dialog('Rename file')).toBeVisible();
  await keyboard.press('Escape');
  await expect(files.item('zoo.txt')).toBeFocused();
  await keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Actions for zoo.txt' })).toBeFocused();
  await keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await keyboard.press('Enter');
  await expect(files.dialog('Delete file')).toBeVisible();
  await keyboard.press('Escape');
  await expect(files.item('zoo.txt')).toBeFocused();
});

test('go to a file by typing, also from within the text', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'zoo.txt');
  const finder = files.dialog('Go to file');
  const text = page.getByRole('textbox', { name: /Editor content/ });
  await editor.append('x');
  await expect(text).toBeFocused();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(finder.getByRole('option')).toHaveCount(5);
  await page.keyboard.press('Escape');
  await expect(finder).toBeHidden();
  await expect(text).toBeFocused();

  await page.keyboard.press('ControlOrMeta+p');
  await page.keyboard.type('deepc');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${repo.path}/edit/src/deep/c.txt`);
  await editor.expectText('text of c\n');
  await files.expectCurrent('c.txt');
  await expect(editor.status('Up to date')).toBeVisible();
  // Right into the text.
  await expect(text).toBeFocused();
  await page.keyboard.type('typed ');
  await editor.expectText('typed text of c\n');

  await page.getByRole('button', { name: 'Go to file' }).click();
  await finder.getByRole('option', { name: 'src/deep/c.txt' }).click();
  await expect(text).toBeFocused();
});

test('creating files and folders', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'zoo.txt');
  await editor.append('kept');
  await files.choose('src', 'New folder here');
  await files.dialog('New folder').getByLabel('Name').fill('empty');
  await page.keyboard.press('Enter');
  await expect(files.item('empty')).toBeVisible();
  await expect(files.item('src')).toHaveAttribute('aria-expanded', 'true');
  await expect(files.dialog('New folder')).toBeHidden();

  // Goes where the keyboard is in the tree.
  await files.item('empty').click();
  await page.getByRole('button', { name: 'New file', exact: true }).click();
  await files.dialog('New file').getByLabel('Name').fill('new.md');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${repo.path}/edit/src/empty/new.md`);
  await files.expectCurrent('new.md');
  await expect(editor.status('Up to date')).toBeVisible();
  await editor.append('# New');
  await editor.commit('Write it');
  expect(await readFile(ada, repo, 'src/empty/new.md')).toBe('# New');
  await files.item('zoo.txt').click();
  await editor.expectText('text of zoo\nkept');
});

test('renaming takes the edits and the people in the file along', async ({ openAs }) => {
  const [ada, bob] = await Promise.all([createAccount('ada'), createAccount('bob')]);
  const repo = await createRepo(ada, { files: FILES });
  await addMember(ada, repo, bob, 'write');
  const pages = await Promise.all([openAs(ada), openAs(bob)]);
  const [a, b] = await Promise.all(pages.map((page) => open(page, repo, 'src/a.txt')));
  await b.editor.append('by bob');
  await a.editor.expectText('text of a\nby bob');
  await expect(b.editor.status('Draft saved')).toBeVisible();

  await a.files.choose('a.txt', 'Rename');
  await expect(a.files.dialog('Rename file')).toContainText('The uncommitted edits in src/a.txt are committed along with it.');
  await a.files.dialog('Rename file').getByLabel('Name').fill('renamed.txt');
  await a.page.keyboard.press('Enter');
  for (const { page, editor, files } of [a, b]) {
    await expect(page).toHaveURL(`${repo.path}/edit/src/renamed.txt`);
    await editor.expectText('text of a\nby bob');
    await files.expectCurrent('renamed.txt');
    await expect(files.item('a.txt')).toHaveCount(0);
    await expect(page.getByText('2 people in this file')).toBeVisible();
  }
  expect(await readFile(ada, repo, 'src/renamed.txt')).toBe('text of a\nby bob');

  // A folder with the open file in it. Both go on editing together.
  await a.files.rename('src', 'lib');
  for (const { page, files } of [a, b]) {
    await expect(page).toHaveURL(`${repo.path}/edit/lib/renamed.txt`);
    await expect(files.item('lib')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('2 people in this file')).toBeVisible();
  }
  await b.editor.append('!');
  await a.editor.expectText('text of a\nby bob!');

  // An address from before the renaming, as in the history of the browser.
  await a.files.item('zoo.txt').click();
  await a.editor.expectText('text of zoo\n');
  await a.page.evaluate((url) => window.history.pushState(null, '', url), `${repo.path}/edit/src/a.txt`);
  await a.page.getByRole('button', { name: 'Open lib/renamed.txt' }).click();
  await a.editor.expectText('text of a\nby bob!');
});

test('live edits in other files are not thrown away without asking', async ({ openAs }) => {
  const [ada, bob] = await Promise.all([createAccount('ada'), createAccount('bob')]);
  const repo = await createRepo(ada, { files: FILES });
  await addMember(ada, repo, bob, 'write');
  const b = await open(await openAs(bob), repo, 'src/b.txt');
  await b.editor.append('precious');
  await expect(b.editor.status('Draft saved')).toBeVisible();
  const a = await open(await openAs(ada), repo, 'src/a.txt');
  await expect(a.files.withEdits('b.txt')).toContainText(`Uncommitted changes by ${bob.username}`);
  await expect(a.files.item('b.txt')).toContainText(`${bob.username} is editing`);

  await a.files.rename('src', 'lib');
  const dialog = a.files.dialog('Rename folder');
  await expect(dialog.getByRole('alert')).toContainText(`src/b.txt (${bob.username})`);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(a.files.item('src')).toBeFocused();
  expect(await readFile(ada, repo, 'src/b.txt')).toBe('text of b\n');

  await a.files.choose('b.txt', 'Delete');
  const deletion = a.files.dialog('Delete file');
  await deletion.getByRole('button', { name: 'Delete' }).click();
  await expect(deletion.getByRole('alert')).toContainText('src/b.txt');
  await deletion.getByRole('button', { name: 'Delete and lose the edits' }).click();
  await expect(a.files.item('b.txt')).toHaveCount(0);
  await a.files.expectCurrent('a.txt');
  // Bob still has the text, and is asked before leaving it.
  await expect(b.page.getByRole('heading', { name: 'This file was renamed or deleted' })).toBeVisible();
  await expect(b.page.getByLabel('Last text of the file')).toHaveText('text of b\nprecious');
  let questions = 0;
  b.page.once('dialog', (question) => (questions++, question.accept()));
  await b.files.item('zoo.txt').click();
  await b.editor.expectText('text of zoo\n');
  expect(questions).toBe(1);

  // The open file.
  await a.files.choose('a.txt', 'Delete');
  await deletion.getByRole('button', { name: 'Delete' }).click();
  await expect(a.page.getByRole('heading', { name: 'You deleted this file' })).toBeVisible();
  await expect(a.files.item('src')).toBeFocused();
  await a.files.item('zoo.txt').click();
  await a.editor.expectText('text of zoo\n');
});

test('others see which file is being edited after switching', async ({ openAs }) => {
  const [ada, bob] = await Promise.all([createAccount('ada'), createAccount('bob')]);
  const repo = await createRepo(ada, { files: FILES });
  await addMember(ada, repo, bob, 'write');
  const watching = await openAs(ada);
  await visit(watching, repo.path);
  const row = (name: string) => watching.getByRole('listitem').filter({ hasText: name });
  const { files } = await open(await openAs(bob), repo, 'README.md');
  const isEditing = `${bob.username} is editing`;
  await expect(row('README.md')).toContainText(isEditing);
  await files.item('zoo.txt').click();
  // Said at most every 7.5 seconds.
  await expect(row('zoo.txt')).toContainText(isEditing, { timeout: 20_000 });
  await expect(row('README.md')).not.toContainText(isEditing);
});

test('commits from elsewhere update the tree and leave the reader where they are', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`many/f${String(i).padStart(3, '0')}.txt`, 'x']));
  const repo = await createRepo(ada, { files: { ...many, ...FILES } });
  const { page, files } = await open(await openAs(ada), repo, 'many/f060.txt');
  const item = files.item('f060.txt');
  await files.expectCurrent('f060.txt');
  await expect(item).toBeInViewport();
  // Of the many files, only those in view are in the page.
  expect(await files.tree().getByRole('treeitem').count()).toBeLessThan(80);
  const before = await item.boundingBox();

  await commitElsewhere(page, repo, [
    { action: 'create', path: 'many/a new one.txt', type: 'file' },
    { action: 'create', path: 'before/x.txt', type: 'file' },
    { action: 'delete', path: 'many/f119.txt' },
  ]);
  await expect(item).toHaveAttribute('aria-posinset', '62');
  await expect(item).toHaveAttribute('aria-setsize', '120');
  expect(await item.boundingBox()).toEqual(before);

  // Without the announcement, looking at the page again is enough.
  await realtime('faults', { topic: `repo:${repo.id}`, drop: 1 });
  await commitElsewhere(page, repo, [{ action: 'create', path: 'many/a second one.txt', type: 'file' }]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(item).toHaveAttribute('aria-setsize', '121');
  expect(await item.boundingBox()).toEqual(before);
});

test('a file is changed or deleted elsewhere', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'zoo.txt');
  await commitFile(ada, repo, 'src/a.txt', 'newer\n');
  await files.item('src').click();
  await files.item('a.txt').click();
  await editor.expectText('newer\n');
  await expect(editor.status('Up to date')).toBeVisible();
  await deleteFile(ada, repo, 'src/a.txt');
  await expect(page.getByRole('heading', { name: 'This file was renamed or deleted' })).toBeVisible();
  await expect(files.item('a.txt')).toHaveCount(0);
  await files.item('b.txt').click();
  await editor.expectText('text of b\n');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'This file doesn’t exist any more' })).toBeVisible();
  await page.goBack();
  await editor.expectText('text of zoo\n');
});

test('leaving a file is only questioned when edits would be lost', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'zoo.txt');
  await files.item('src').click();
  await files.item('a.txt').click();
  await editor.expectText('text of a\n');
  await expect(editor.status('Up to date')).toBeVisible();
  await page.context().setOffline(true);
  await realtime('disconnect', {});
  await editor.append('offline');
  await expect(editor.status('Offline')).toBeVisible();

  let questions = 0;
  page.on('dialog', (dialog: Dialog) => (questions++, dialog.dismiss()));
  await files.item('b.txt').click();
  await expect.poll(() => questions).toBe(1);
  await page.evaluate(() => window.history.back());
  await expect.poll(() => questions).toBe(2);
  await expect(page).toHaveURL(`${repo.path}/edit/src/a.txt`);
  await editor.expectText('text of a\noffline');

  await page.context().setOffline(false);
  await expect(editor.status('Draft saved')).toBeVisible();
  await page.goBack();
  await editor.expectText('text of zoo\n');
  await page.goForward();
  await editor.expectText('text of a\noffline');
  expect(questions).toBe(2);
});

test('edits that cannot be stored when a file is left are handed back', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, editor, files } = await open(await openAs(ada), repo, 'zoo.txt');
  await page.route('**/rpc/collab_push', (route) => route.abort());
  await editor.append('last words');
  await files.item('README.md').click();
  const dialog = files.dialog('Your last edits were not saved');
  await expect(dialog.getByLabel('Unsaved text')).toHaveText('text of zoo\nlast words');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await editor.expectText('# Hello\n');
});

test('someone who may only read sees the tree, without ways to change it', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { isPublic: true, files: FILES });
  const reader = new EditorPage(await openAs(null));
  await reader.open(repo, 'zoo.txt', { readOnly: true });
  const files = new FileTreePage(reader.page);
  await files.item('src').click();
  await files.item('a.txt').click();
  await reader.expectText('text of a\n');
  await expect(reader.page.getByRole('button', { name: /^(New|Actions)/ })).toHaveCount(0);
  await files.item('a.txt').press('Delete');
  await expect(reader.page.getByRole('dialog')).toHaveCount(0);
});

test('the sidebar can be hidden, and stays so', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const { page, files } = await open(await openAs(ada), repo, 'src/a.txt');
  const toggle = page.getByRole('button', { name: 'Files', exact: true });
  await toggle.click();
  await expect(files.tree()).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Go to file' })).toBeVisible();
  await visit(page, `${repo.path}/edit/zoo.txt`);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(files.tree()).toHaveCount(0);
  await toggle.click();
  await files.expectCurrent('zoo.txt');
});

test('on a phone the files are in a drawer', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada, { files: FILES });
  const page = await openAs(ada);
  await page.setViewportSize({ width: 375, height: 700 });
  const editor = new EditorPage(page);
  await editor.open(repo, 'src/a.txt');
  const files = new FileTreePage(page);
  await expect(files.tree()).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  const button = page.getByRole('button', { name: 'Files', exact: true });
  await button.click();
  await files.expectCurrent('a.txt');
  await files.item('b.txt').click();
  await expect(files.tree()).toHaveCount(0);
  await editor.expectText('text of b\n');
  await expect(button).toBeFocused();

  await button.click();
  await files.rename('b.txt', 'd.txt');
  await files.expectCurrent('d.txt');
  await expect(page).toHaveURL(`${repo.path}/edit/src/d.txt`);
  await expect(files.item('d.txt')).toBeFocused();
  await files.dialog('Files').getByRole('button', { name: 'Close' }).click();
  await expect(files.tree()).toHaveCount(0);
  await editor.expectText('text of b\n');

  await page.getByRole('button', { name: 'Go to file' }).click();
  await files.dialog('Go to file').getByRole('option', { name: 'zoo.txt' }).click();
  await editor.expectText('text of zoo\n');
});

test('thousands of files', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada);
  // A commit can hold 500 entries.
  for (let part = 0; part < 10; part++) {
    const paths = Array.from({ length: 500 }, (_, i) => `big/p${part}/file ${String(i).padStart(3, '0')}.ts`);
    const project = await ada.api.from('projects').select('head_commit_id').eq('id', repo.id).single();
    const { error } = await ada.api.rpc('create_commit', {
      p_project_id: repo.id,
      p_message: 'More',
      p_parent_commit_id: project.data!.head_commit_id,
      p_tree: paths.map((path) => ({ path, name: path.split('/').pop(), type: 'file', content: '' })),
      p_changes: [],
    });
    expect(error).toBeNull();
  }
  const { page, editor, files } = await open(await openAs(ada), repo, 'big/p7/file%20250.ts');
  await files.expectCurrent('file 250.ts');
  await expect(files.item('file 250.ts')).toBeInViewport();
  const perStep = await files.item('file 250.ts').evaluate(async (item: HTMLElement) => {
    item.focus();
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await new Promise(requestAnimationFrame);
    }
    return (performance.now() - start) / 50;
  });
  test.info().annotations.push({ type: 'milliseconds per step', description: perStep.toFixed(1) });
  await expect(files.item('file 300.ts')).toBeFocused();
  await expect(files.item('file 300.ts')).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/file%20300\.ts$/);
  await editor.ready();
});
