// What every page shares: header, metadata, and what visitors may learn from them.
import { notFound, signIn, visit } from './support/pages';
import { createAccount, createRepo } from './support/stack';
import { expect, test } from './support/test';

test('the header is right before any script runs', async ({ browser, openAs }) => {
  const account = await createAccount('early');
  const signedIn = await openAs(account);
  const storageState = await signedIn.context().storageState();
  for (const state of [undefined, storageState]) {
    const context = await browser.newContext({ javaScriptEnabled: false, storageState: state });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Open user menu' })).toHaveCount(state ? 1 : 0);
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toHaveCount(state ? 0 : 1);
    await expect(page.getByRole('link', { name: 'Go to your projects' }).first()).toBeVisible({ visible: !!state });
    await context.close();
  }
});

test('signing in from a private repository leads back to it', async ({ page }) => {
  const owner = await createAccount('returns');
  const repo = await createRepo(owner);
  await visit(page, `${repo.path}/commits?page=1`);
  await expect(notFound(page)).toBeVisible();
  await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await signIn(page, owner, { from: page.url() });
  await expect(page).toHaveURL(`${repo.path}/commits?page=1`);
});

test('metadata of a private repository tells strangers nothing', async ({ openAs }) => {
  const [owner, stranger] = await Promise.all([createAccount('hidden'), createAccount('curious')]);
  const [secret, open] = await Promise.all([createRepo(owner), createRepo(owner, { isPublic: true })]);
  const missing = { path: `/${owner.username}/${'x'.repeat(secret.name.length)}`, name: 'x'.repeat(secret.name.length) };

  for (const page of [await openAs(null), await openAs(stranger)]) {
    const html = async ({ path, name }: { path: string; name: string }) => {
      const response = await page.request.get(path);
      expect(response.status()).toBe(404);
      return (await response.text()).replaceAll(name, 'NAME');
    };
    const answer = await html(secret);
    expect(answer).not.toContain('Made by a test');
    expect(answer).toBe(await html(missing));

    await visit(page, open.path);
    await expect(page).toHaveTitle(`${owner.username}/${open.name} · Colab Editor`);
  }

  const page = await openAs(owner);
  await visit(page, secret.path);
  await expect(page).toHaveTitle(`${owner.username}/${secret.name} · Colab Editor`);
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
});

test('crawlers can read robots.txt and the sitemap', async ({ request }) => {
  expect(await (await request.get('/robots.txt', { maxRedirects: 0 })).text()).toContain('Disallow: /api/');
  expect(await (await request.get('/sitemap.xml', { maxRedirects: 0 })).text()).toContain('<urlset');
});
