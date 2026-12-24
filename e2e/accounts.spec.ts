import { chooseUsername, createRepository, RepoPage, requestPasswordReset, setNewPassword, signIn, signOut, signUp, submitSignIn, toast, visit } from './support/pages';
import { createAccount, receiveMail, unique } from './support/stack';
import { expect, test } from './support/test';

test('sign up, confirm by email, choose a username, create a repository', async ({ page }) => {
  const username = unique('ada');
  const account = { email: `${username}@example.test`, password: 'correct horse' };

  await signUp(page, account);
  await submitSignIn(page, account);
  await expect(toast(page, 'Please confirm your email')).toBeVisible();

  const mail = await receiveMail(account.email);
  await visit(page, mail.links[0]);
  await chooseUsername(page, username);
  await expect(page).toHaveURL('/projects');

  const name = unique('site');
  await createRepository(page, { name, description: 'My first site', readme: '# Welcome\n\nHello there.', isPublic: false });
  await expect(page).toHaveURL(`/${username}/${name}`);
  const repo = new RepoPage(page);
  await expect(repo.title(username, name)).toBeVisible();
  await expect(page.getByText('My first site')).toBeVisible();
  await expect(page.getByText('Private', { exact: true })).toBeVisible();
  await repo.openFile('README.md');
  await expect(repo.content()).toContainText('Hello there.');

  await visit(page, '/projects');
  // Exactly one: strict mode fails if the project is listed twice.
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
});

test('a taken or reserved username is refused', async ({ page }) => {
  const [taken, account] = await Promise.all([createAccount('taken'), createAccount('new')]);
  await account.api.from('users').update({ name: null }).eq('id', (await account.api.auth.getUser()).data.user!.id).throwOnError();

  await signIn(page, account);
  await expect(page).toHaveURL(/\/profile\/setup/);
  await page.getByLabel('Username').fill(taken.username);
  await expect(page.getByText('This username is already taken.')).toBeVisible();
  await page.getByLabel('Username').fill('settings');
  await expect(page.getByText('This username is reserved. Please choose another one.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Complete Setup' })).toBeDisabled();
});

test('reset a forgotten password', async ({ page, openAs }) => {
  const account = await createAccount('forgot');
  await requestPasswordReset(page, account.email);
  const mail = await receiveMail(account.email);
  await visit(page, mail.links[0]);
  await expect(page).toHaveURL('/auth/reset-password');
  await setNewPassword(page, 'a different horse');
  await expect(page).toHaveURL('/projects');

  const other = await openAs(null);
  await visit(other, '/login');
  await submitSignIn(other, account);
  await expect(toast(other, 'Invalid email or password')).toBeVisible();
  await signIn(other, { ...account, password: 'a different horse' });
  await expect(other).toHaveURL('/projects');
});

test('a used link explains itself', async ({ page }) => {
  const account = await createAccount('twice');
  await requestPasswordReset(page, account.email);
  const { links } = await receiveMail(account.email);
  await visit(page, links[0]);
  await expect(page).toHaveURL('/auth/reset-password');
  await visit(page, links[0]);
  await expect(page).toHaveURL(/\/auth\/auth-error/);
  await expect(page.getByText(/expired|already been used/i)).toBeVisible();
});

test('sign in returns to the requested page, and sign out ends the session', async ({ page }) => {
  const account = await createAccount('back');
  await visit(page, '/new-project');
  await expect(page).toHaveURL('/login?next=%2Fnew-project');
  await submitSignIn(page, account);
  await expect(page).toHaveURL('/new-project');
  await signOut(page);
  await visit(page, '/projects');
  await expect(page).toHaveURL(/\/login$/);
});
