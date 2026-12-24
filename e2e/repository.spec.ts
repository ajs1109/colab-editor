import { EditorPage, HistoryPage, notFound, RepoPage, visit } from './support/pages';
import { commitFile, createAccount, createRepo } from './support/stack';
import { expect, test } from './support/test';

test('create a file, edit and commit it, and see the change in the history', async ({ openAs }) => {
  const owner = await createAccount('author');
  const { path } = await createRepo(owner);
  const page = await openAs(owner);
  await visit(page, path);

  const repo = new RepoPage(page);
  await repo.createFile('notes.txt');
  await repo.openFile('notes.txt');
  await repo.editLink().click();
  await expect(page).toHaveURL(`${path}/edit/notes.txt`);

  const editor = new EditorPage(page);
  await editor.ready();
  await expect(editor.commitButton()).toBeDisabled();
  await editor.append('alpha\n');
  await editor.commit('Write the first line');
  await expect(editor.commitButton()).toBeDisabled();
  await editor.append('beta');
  await editor.commit('Write the second line');

  await visit(page, path);
  await repo.openFile('notes.txt');
  await expect(repo.content()).toContainText('beta');

  await repo.openHistory();
  const history = new HistoryPage(page);
  await expect(history.commit('Initial commit')).toBeVisible();
  await expect(history.commit('Create file notes.txt')).toBeVisible();
  await history.openCommit('Write the second line');
  await history.expectChange({ kind: 'Modified', additions: 1, text: ['alpha', 'beta'] });
});

test('two people edit one file together', async ({ openAs }) => {
  const [owner, guest] = await Promise.all([createAccount('host'), createAccount('guest')]);
  const { path } = await createRepo(owner, { isPublic: true, files: { 'src/shared.txt': 'start\n' } });
  const [first, second] = await Promise.all([openAs(owner), openAs(guest)]);
  const [one, two] = [new EditorPage(first), new EditorPage(second)];
  await visit(first, `${path}/edit/src/shared.txt`);
  await one.ready();
  await visit(second, `${path}/edit/src/shared.txt`);
  await two.ready();
  await expect(first.getByText('2 people in this file')).toBeVisible();
  await expect(second.getByText('Read-only', { exact: true })).toBeVisible();

  await one.append('typed by the host');
  await expect(two.text()).toContainText('typed by the host');
  await expect(two.commitButton()).toHaveCount(0);
});

test('a private repository looks missing to others; a public one is readable', async ({ openAs }) => {
  const [owner, stranger] = await Promise.all([createAccount('owner'), createAccount('other')]);
  const files = { 'docs/guide.md': 'Read me first\n' };
  const [secret, open] = await Promise.all([
    createRepo(owner, { files }),
    createRepo(owner, { isPublic: true, readme: 'Open to all\n', files }),
  ]);

  for (const page of [await openAs(stranger), await openAs(null)]) {
    for (const suffix of ['', '/commits', '/edit/README.md']) {
      expect(await visit(page, secret.path + suffix), secret.path + suffix).toBe(404);
      await expect(notFound(page)).toBeVisible();
    }
    const file = await page.request.get(`/api/repo${secret.path}/files?path=README.md`);
    expect(file.status()).toBe(404);

    const repo = new RepoPage(page);
    expect(await visit(page, open.path)).toBe(200);
    await expect(repo.title(owner.username, open.name)).toBeVisible();
    await repo.openFile('README.md');
    await expect(repo.content()).toContainText('Open to all');
    await expect(repo.newButton()).toHaveCount(0);
    await expect(repo.editLink()).toHaveCount(0);
    await repo.openHistory();
    await new HistoryPage(page).openCommit('Add files');
    await expect(page.getByText('Read me first')).toBeVisible();

    const commit = await page.request.post(`/api/repo${open.path}/commits`, {
      data: { message: 'x', changes: [{ action: 'delete', path: 'README.md' }] },
    });
    expect([401, 403]).toContain(commit.status());
  }
});

test('visitors who are not signed in', async ({ page }) => {
  await visit(page, '/');
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible();
  for (const path of ['/projects', '/new-project', '/profile']) {
    await visit(page, path);
    await expect(page).toHaveURL(/\/login/);
  }
  expect((await page.request.post('/api/projects', { data: { name: 'x' } })).status()).toBe(401);
  expect(await visit(page, '/nobody-here/nothing')).toBe(404);
});

test('a README that would take minutes to format is shown as plain text', async ({ openAs }) => {
  const ada = await createAccount('ada');
  const repo = await createRepo(ada);
  await commitFile(ada, repo, 'README.md', `${'*a _b '.repeat(6_000)}${'b_ a*'.repeat(6_000)}`);
  const page = await openAs(ada);
  await page.goto(repo.path);
  await expect(page.locator('pre').filter({ hasText: '*a _b *a _b' })).toBeVisible();
});
