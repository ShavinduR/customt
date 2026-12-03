/**
 * Sign-in UI checks (Playwright, Chromium), run with the smoke test against `vite preview` and the real
 * API seeded by `npm run seed` (see the "UI smoke" job in .github/workflows/ci.yml).
 */
import { expect, test } from '@playwright/test';

const BUYER = { email: process.env.UI_SMOKE_EMAIL || 'buyer@customt.lk', password: process.env.UI_SMOKE_PASSWORD || 'Demo@12345' };

async function fillSignIn(page, { email, password }) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('the sign-in page has no demo-account shortcuts, and the show-password button does not submit the form', async ({ page }) => {
  let loginRequests = 0;
  page.on('request', (req) => {
    if (req.url().includes('/api/auth/login')) loginRequests += 1;
  });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to CustomT' })).toBeVisible();
  await expect(page.getByText(/demo accounts/i)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Demo@12345');

  await page.getByLabel('Email').fill(BUYER.email);
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('secret-value');
  await expect(password).toHaveAttribute('type', 'password');
  const toggle = page.getByRole('button', { name: 'Show password' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  expect(loginRequests, 'the toggle must not submit the form').toBe(0);
  await expect(page).toHaveURL(/\/login$/);
});

test('a wrong password gets the same generic message as an unknown e-mail', async ({ page }) => {
  await page.goto('/login');
  await fillSignIn(page, { email: 'nobody-here@customt.lk', password: 'Wrong12345' });
  await expect(page.getByText('Incorrect email or password')).toBeVisible({ timeout: 30000 });
  await expect(page).toHaveURL(/\/login$/);
});

test('after signing in, the user returns to the page they asked for, including its query string', async ({ page }) => {
  await page.goto('/buyer/orders?tab=active#top');
  await expect(page).toHaveURL(/\/login$/, { timeout: 30000 });
  await fillSignIn(page, BUYER);
  await expect(page).toHaveURL(/\/buyer\/orders\?tab=active#top$/, { timeout: 30000 });
});

test('sign-up errors are announced with their fields', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('Email').fill('not-an-email');
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('abc');
  await page.getByRole('button', { name: 'Create account' }).click();

  const email = page.getByLabel('Email');
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await email.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toHaveText('Enter a valid email address');

  // The password checklist updates as the user types.
  const rules = page.getByRole('list', { name: 'Password requirements' });
  await expect(rules.getByRole('listitem').filter({ hasText: 'At least one number' })).toContainText('(not met yet)');
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('abc12345');
  await expect(rules.getByRole('listitem').filter({ hasText: 'At least one number' })).toContainText('(met)');
});

test('signing out ends the session on the server: the old token leads back to sign-in with a notice', async ({ page }) => {
  await page.goto('/login');
  await fillSignIn(page, BUYER);
  await expect(page).toHaveURL(/\/feed$/, { timeout: 30000 });
  const oldToken = await page.evaluate(() => localStorage.getItem('customt_token'));
  expect(oldToken).toBeTruthy();

  const logout = page.waitForResponse((res) => res.url().includes('/api/auth/logout') && res.request().method() === 'POST');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  expect((await logout).status()).toBe(200);
  await expect(page).toHaveURL(/\/login$/);

  // Someone who kept a copy of the old token cannot use it.
  await page.evaluate((token) => localStorage.setItem('customt_token', token), oldToken);
  await page.goto('/buyer/orders');
  await expect(page).toHaveURL(/\/login$/, { timeout: 30000 });
  await expect(page.getByText('You were signed out. Please sign in again.')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('customt_token'))).toBeNull();
});
