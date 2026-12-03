/**
 * Steps of the UI smoke test, shared by the Playwright spec (real backend in CI) and local dry runs.
 * A buyer signs in, opens the design studio (Configurator), picks garment, fabric, GSM and print type,
 * adds a text layer, sets sizes and reaches the RFQ preview (the eligible-vendor check on the Order tab).
 */
import { expect } from '@playwright/test';

export const TOUR_KEY = 'customt_tour_studio_v1';

export async function signIn(page, { email, password }) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/feed$/, { timeout: 30000 });
}

export async function designAndPreview(page) {
  // Skip the first-visit guided tour so it does not cover the studio.
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ done: true })), TOUR_KEY);
  await page.goto('/create-rfq');
  const settings = page.getByRole('tablist', { name: 'Settings' });
  await expect(settings).toBeVisible({ timeout: 30000 });

  // Garment tab: garment, fabric, weight and print method.
  await settings.getByRole('tab', { name: 'Garment' }).click();
  await page.getByRole('button', { name: /^Polo/ }).click();
  await page.getByRole('button', { name: /^Pique\/Crocodile/ }).click();
  await page.getByRole('button', { name: /^200/ }).click();
  await page.getByRole('button', { name: /^DTF/ }).click();
  for (const name of [/^Polo/, /^Pique\/Crocodile/, /^200/, /^DTF/]) {
    await expect(page.getByRole('button', { name }).first()).toHaveAttribute('aria-pressed', 'true');
  }

  // Artwork tab: add a text layer.
  await settings.getByRole('tab', { name: 'Artwork' }).click();
  const layersBefore = await page.getByText('YOUR TEXT', { exact: true }).count();
  await page.getByRole('button', { name: 'Add text', exact: true }).click();
  // The new layer shows in several places (2D preview, layer list, inspector), so check the count went up.
  await expect.poll(() => page.getByText('YOUR TEXT', { exact: true }).count()).toBeGreaterThan(layersBefore);

  // Order tab: sizes, then the RFQ preview (POST /api/rfqs/preview: quantity, delivery, eligible vendors).
  await settings.getByRole('tab', { name: 'Order' }).click();
  const sizesBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('customt_rfq_draft_v2') || '{}').specs?.sizeBreakdown || {});
  const expectM = (sizesBefore.M || 0) + 5;
  const expectL = (sizesBefore.L || 0) + 5;
  // Wait for the preview of THIS design (the studio debounces preview requests while you edit).
  const previewOfDesign = page.waitForResponse(
    (res) => {
      if (!res.url().includes('/api/rfqs/preview') || res.request().method() !== 'POST') return false;
      const specs = JSON.parse(res.request().postData() || '{}').designSpecs || {};
      return specs.garmentType === 'Polo' && specs.fabric === 'Pique/Crocodile' && Number(specs.gsm) === 200 && specs.printType === 'DTF' &&
        specs.sizeBreakdown?.M === expectM && specs.sizeBreakdown?.L === expectL && (specs.textLayers || []).some((l) => l.text === 'YOUR TEXT');
    },
    { timeout: 30000 }
  );
  await page.getByRole('button', { name: 'Add 5 M' }).click();
  await page.getByRole('button', { name: 'Add 5 L' }).click();
  const response = await previewOfDesign;
  expect(response.ok()).toBe(true);
  const { preview } = await response.json();
  expect(preview.canLaunch).toBe(true);
  expect(preview.eligibleVendorCount).toBeGreaterThan(0);
  await expect(page.getByText(new RegExp(`${preview.eligibleVendorCount} prequalified vendors? can bid`))).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/Polo · Pique\/Crocodile 200 GSM · DTF/)).toBeVisible();
}

