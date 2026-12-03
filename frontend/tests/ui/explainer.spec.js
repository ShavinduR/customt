/**
 * The "What is CustomT?" explainer under the sign-in card, and the neutral wording of the pages people see
 * before signing in (no persuasive claims or invented figures that could prime evaluation participants).
 */
import { expect, test } from '@playwright/test';

const BANNED = [/\bsafe(ly)?\b/i, /bidding now/i, /5 printers/i, /procured fairly/i, /guarantee/i, /\btrusted\b/i, /with confidence/i, /no chasing/i];

test('the explainer shows the buyer steps first; the printer section opens on request', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'What is CustomT?' })).toBeVisible();

  const step1 = page.getByRole('button', { name: /Design the order/ });
  const step3 = page.getByRole('button', { name: /Pay in two stages and inspect/ });
  await expect(step1).toHaveAttribute('aria-expanded', 'true');
  await expect(step3).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('The minimum order is 20 pieces.')).toBeVisible();

  await step3.focus();
  await page.keyboard.press('Enter');
  await expect(step3).toHaveAttribute('aria-expanded', 'true');
  await expect(step1).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('In this version payments use test cards; no real money is charged.')).toBeVisible();

  const printers = page.getByRole('button', { name: /Are you a local print shop/ });
  await expect(printers).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Quote with your rank only')).toBeHidden();
  await printers.click();
  await expect(printers).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Quote with your rank only')).toBeVisible();
});

test('the explainer is on the sign-in page only, below the form', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Create your CustomT account' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What is CustomT?' })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  const signIn = await page.getByRole('button', { name: 'Sign in' }).boundingBox();
  expect(signIn.y + signIn.height).toBeLessThan(844);
  const explainer = await page.getByRole('heading', { name: 'What is CustomT?' }).boundingBox();
  expect(explainer.y).toBeGreaterThan(signIn.y);
});

for (const path of ['/', '/login', '/register']) {
  test(`no persuasive or invented claims on ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle').catch(() => {});
    const text = await page.locator('body').innerText();
    for (const phrase of BANNED) expect(text, `${path} must not say ${phrase}`).not.toMatch(phrase);
  });
}
