// How to operate each page. When a page changes, this should be the only file to adjust.
import { expect, type Locator, type Page } from '@playwright/test';

interface Credentials {
  email: string;
  password: string;
}

export const toast = (page: Page, text: string | RegExp) =>
  page.getByRole('region', { name: /notifications/i }).getByRole('status').filter({ hasText: text });

/**
 * Opens a page and waits until React has taken it over: what is typed before that is lost.
 * Returns the HTTP status.
 */
export async function visit(page: Page, path: string): Promise<number | undefined> {
  const response = await page.goto(path);
  await expect(page.getByRole('button', { name: 'Toggle theme' })).toBeVisible();
  // The page arrives complete from the server, so nothing visible tells. React leaves its
  // properties on every element it has taken over, part by part where a page has loading states.
  // Monaco makes its own elements, without React.
  await page.waitForFunction(() => {
    const controls = Array.from(document.querySelectorAll('header button, #content :is(a, button, input, textarea)'))
      .filter((element) => !element.closest('.monaco-editor'));
    return controls.length > 0 && controls.every((element) => Object.keys(element).some((key) => key.startsWith('__reactProps$')));
  }, undefined, { timeout: 15_000 });
  // Effects run just after that.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  return response?.status();
}

// Accounts ----------------------------------------------------------------------------

export async function signIn(page: Page, { email, password }: Credentials, { from = '/login' } = {}) {
  await visit(page, from);
  await submitSignIn(page, { email, password });
  await expect(page).not.toHaveURL(/\/login/);
}

export async function submitSignIn(page: Page, { email, password }: Credentials) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

export async function signUp(page: Page, { email, password }: Credentials) {
  await visit(page, '/create-account');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(toast(page, 'Check your email')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Open user menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

export async function chooseUsername(page: Page, username: string) {
  await expect(page).toHaveURL(/\/profile\/setup/);
  await page.getByLabel('Username').fill(username);
  await page.getByRole('button', { name: 'Complete Setup' }).click(); // enabled once it is known to be free
}

export async function requestPasswordReset(page: Page, email: string) {
  await visit(page, '/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page).toHaveURL('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(toast(page, 'Check your email')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
}

export async function setNewPassword(page: Page, password: string) {
  await page.getByLabel('New Password').fill(password);
  await page.getByLabel('Confirm Password').fill(password);
  await page.getByRole('button', { name: 'Reset password' }).click();
}

// Repositories ------------------------------------------------------------------------

export async function createRepository(
  page: Page,
  { name, description, readme, isPublic }: { name: string; description: string; readme: string; isPublic: boolean }
) {
  await visit(page, '/new-project');
  await page.getByLabel('Project name').fill(name);
  await page.getByLabel(/Short description/).fill(description);
  await page.getByRole('radio', { name: isPublic ? 'Public' : 'Private' }).check();
  await page.getByLabel(/README \(optional\)/).fill(readme);
  await page.getByRole('button', { name: 'Create project' }).click();
}

export const notFound = (page: Page) => page.getByText('This page could not be found.');

export class RepoPage {
  constructor(readonly page: Page) {}

  title = (owner: string, name: string) => 
    this.page.getByRole('heading', { level: 1, name: new RegExp(`^${owner}.*${name}$`) });
  entry = (name: string) => this.page.getByRole('region', { name: 'Files' }).getByText(name, { exact: true });
  /** The text of the opened file. */
  content = () => this.page.getByLabel('File contents');
  editLink = () => this.page.getByRole('link', { name: 'Edit', exact: true });
  newButton = () => this.page.getByRole('button', { name: 'New', exact: true });

  async createFile(name: string) {
    await this.newButton().click();
    await this.page.getByRole('menuitem', { name: 'New file' }).click();
    const dialog = this.page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).toBeHidden();
    await expect(this.entry(name)).toBeVisible();
  }

  async openFile(name: string) {
    await this.entry(name).click();
    // Enabled once the file is loaded.
    const viewer = this.page.getByRole('region', { name, exact: true });
    await expect(viewer.getByRole('button', { name: 'Copy' })).toBeEnabled();
  }

  async openHistory() {
    await this.page.getByRole('link', { name: 'Commits' }).click();
    await expect(this.page).toHaveURL(/\/commits$/);
  }
}

export class EditorPage {
  constructor(readonly page: Page) {}

  text = () => this.page.locator('.monaco-editor .view-lines');
  // Monaco hides its input from people but not from assistive technology.
  private input = (): Locator => this.page.getByRole('textbox', { name: /Editor content/ });
  commitButton = () => this.page.getByRole('button', { name: 'Commit changes' });

  /** `connected`: also wait until live editing works. */
  async ready({ connected = true } = {}) {
    await expect(this.text()).toBeVisible();
    if (connected) await expect(this.page.getByText(/in this file$/)).toBeVisible();
  }

  /** How the file is doing, e.g. "Draft saved". */
  status = (text: string | RegExp) => this.page.getByRole('main').getByRole('status').filter({ hasText: text });
  /** Another person's cursor, which carries their name. */
  cursors = () => this.page.locator('.monaco-editor [class*="collab-cursor-"]');

  /** Waits until this is the exact text, which Monaco only draws in part. */
  async expectText(text: string) {
    await expect.poll(() => this.value()).toBe(text);
  }

  value = () =>
    this.page.evaluate(() => (window as any).monaco.editor.getEditors()[0]?.getModel()?.getValue() as string | undefined);

  /** Opens a file and waits until it can be edited, or read. */
  async open(repo: { path: string }, file: string, { readOnly = false } = {}) {
    await visit(this.page, `${repo.path}/edit/${file}`);
    await this.ready();
    await expect(this.status(readOnly ? 'Read-only' : /Up to date|Draft saved/)).toBeVisible();
  }

  /** Types at the end of the file. */
  async append(text: string) {
    await this.typeAt('End', text);
  }

  async typeAt(place: 'Home' | 'End', text: string) {
    await this.input().focus();
    await this.page.keyboard.press(`ControlOrMeta+${place}`);
    await this.page.keyboard.type(text);
  }

  async commit(message: string) {
    await this.page.getByLabel('Commit message').fill(message);
    await this.commitButton().click();
    await expect(toast(this.page, 'Changes committed')).toBeVisible();
    // That may be the toast of an earlier commit; the message is cleared once this one is saved.
    await expect(this.page.getByLabel('Commit message')).toHaveValue('');
  }
}

export class HistoryPage {
  constructor(readonly page: Page) {}

  commit = (message: string) => this.page.getByRole('link', { name: message, exact: true });

  async openCommit(message: string) {
    await this.commit(message).click();
    await expect(this.page.getByRole('heading', { name: message })).toBeVisible();
  }

  /** On a commit's page: what happened to a file, and text that its diff has to show. */
  async expectChange({ kind, additions, text }: { kind: string; additions: number; text: string[] }) {
    await expect(this.page.getByText(kind, { exact: true })).toBeVisible();
    await expect(this.page.getByText(`+${additions}`, { exact: true }).first()).toBeVisible();
    const diff = this.page.getByRole('table', { name: /^Changes to/ });
    for (const line of text) await expect(diff.getByText(line).first()).toBeVisible();
  }
}
