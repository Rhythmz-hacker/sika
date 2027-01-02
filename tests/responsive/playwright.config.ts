import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 300_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_WEB_URL ?? 'http://127.0.0.1:3100',
    ...devices['Desktop Chrome'],
  },
});
