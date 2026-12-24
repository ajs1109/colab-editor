// How to operate the files beside the editor.
import { expect, type Page } from '@playwright/test';

const escape = (text: string) => text.replace(/[^\w ]/g, '\\$&');

export class FileTreePage {
  constructor(readonly page: Page) {}

  tree = () => this.page.getByRole('tree', { name: 'Files' });
  /** By its whole name; what is going on in it may follow. */
  item = (name: string) =>
    this.tree().getByRole('treeitem', { name: new RegExp(`^${escape(name)}( (Uncommitted|Contains|.* editing).*)?$`) });
  withEdits = (name: string) =>
    this.tree().getByRole('treeitem', { name: new RegExp(`^${escape(name)} (Uncommitted|Contains uncommitted) changes`) });
  dialog = (name: string) => this.page.getByRole('dialog', { name });

  /** The names from top to bottom, as far as they are in view. */
  names = () =>
    this.tree().getByRole('treeitem').evaluateAll((items) => items.map((item) => item.querySelector('span')?.textContent));

  /** The file that is open according to the tree. */
  async expectCurrent(name: string) {
    await expect(this.item(name)).toHaveAttribute('aria-current', 'page');
    await expect(this.tree().locator('[aria-current]')).toHaveCount(1);
  }

  async choose(name: string, action: 'Rename' | 'Delete' | 'New file here' | 'New folder here') {
    await this.item(name).hover();
    await this.page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
    await this.page.getByRole('menuitem', { name: action }).click();
  }

  async rename(name: string, newName: string) {
    await this.choose(name, 'Rename');
    const dialog = this.page.getByRole('dialog', { name: /^Rename/ });
    await dialog.getByLabel('Name').fill(newName);
    await dialog.getByRole('button', { name: 'Rename' }).click();
  }
}
