/**
 * UI smoke test (Playwright, Chromium): runs against a production build of the frontend served by
 * `vite preview` and the real API with a MongoDB database seeded by `npm run seed` (see the "UI smoke"
 * job in .github/workflows/ci.yml). Credentials come from UI_SMOKE_EMAIL / UI_SMOKE_PASSWORD.
 */
import { test } from '@playwright/test';
import { signIn, designAndPreview } from './smokeSteps.js';

test('buyer signs in, designs a garment in the studio and reaches the RFQ preview', async ({ page }) => {
  await signIn(page, { email: process.env.UI_SMOKE_EMAIL || 'buyer@customt.lk', password: process.env.UI_SMOKE_PASSWORD || 'Demo@12345' });
  await designAndPreview(page);
});
