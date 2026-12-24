// Bugs in the app that these tests found and that are still there. `test.fail` expects the
// failure and complains once the bug is fixed: then remove `.fail` and move the test.
import { EditorPage, signIn, visit } from './support/pages';
import { commitFile, createAccount, createRepo, readFile } from './support/stack';
import { expect, test } from './support/test';

test.fail('saving in the editor does not undo a commit made elsewhere meanwhile', async ({ openAs }) => {
  const owner = await createAccount('late');
  const repo = await createRepo(owner, { files: { 'plan.txt': 'old plan\n' } });
  const page = await openAs(owner);
  await visit(page, `${repo.path}/edit/plan.txt`);
  const editor = new EditorPage(page);
  await editor.ready();

  await commitFile(owner, repo, 'plan.txt', 'new plan\n');
  await editor.append('a note');
  const saved = page.waitForResponse((response) => response.url().endsWith('/commits') && response.request().method() === 'POST');
  await editor.commitButton().click();
  await saved;
  expect(await readFile(owner, repo, 'plan.txt')).toContain('new plan');
});

test.describe('on Windows', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  });

  test.fail('a new file gets LF line endings', async ({ page }) => {
    const owner = await createAccount('win');
    const repo = await createRepo(owner, { files: { 'new.txt': '' } });
    await signIn(page, owner);
    await visit(page, `${repo.path}/edit/new.txt`);
    const editor = new EditorPage(page);
    await editor.ready();
    await editor.append('one\ntwo');
    await editor.commit('Two lines');
    expect(await readFile(owner, repo, 'new.txt')).toBe('one\ntwo');
  });
});
