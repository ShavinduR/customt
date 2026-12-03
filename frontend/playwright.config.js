// Playwright configuration for the UI smoke test (frontend/tests/ui). Run with `npm run test:ui`
// against a running frontend (UI_BASE_URL, default http://localhost:4173) and API.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  testMatch: '*.spec.js',
  timeout: 90 * 1000,
  // The tests share seeded accounts (and sign them out), so they run one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.UI_BASE_URL || 'http://localhost:4173',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
