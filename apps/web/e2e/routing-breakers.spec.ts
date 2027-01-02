import { randomInt } from 'node:crypto';
import pg from 'pg';
import { expect, test } from '@playwright/test';

const API_URL = process.env.E2E_API_URL ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5433/sika';
const SCREENSHOT_PATH =
  '/Users/peeaarmah/.gemini/antigravity/brain/2b220d49-2fa2-4ac6-8e49-41815c03ea93/scratch/control-providers-routing.png';

function uniqueTag() {
  return `${Date.now()}${randomInt(1000, 9999)}`;
}

test.describe('Phase A Step 1: Control Providers, Routing & Circuit Breakers', () => {
  test('renders per-method circuit breakers & routing rules, allows editing a rule, and captures screenshot', async ({
    page,
  }) => {
    const tag = uniqueTag();
    const db = new pg.Pool({ connectionString: DB_URL });
    try {
      const email = `ops-route-${tag}@sika.gh`;
      const phone = `+23354${tag.slice(-7)}`;
      const regRes = await page.request.post(`${API_URL}/v1/auth/register`, {
        data: { fullName: `Ops Route ${tag}`, email, phone, password: 'StrongPassword123!' },
      });
      expect(regRes.status()).toBe(201);
      const reg = (await regRes.json()) as { user: { id: string } };
      await db.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [reg.user.id]);

      await page.goto('/login');
      await page.fill('input[name="identifier"]', email);
      await page.fill('input[name="password"]', 'StrongPassword123!');
      await page.click('button[type="submit"]');
      await page.waitForTimeout(800);
      if (await page.locator('input[name="otpCode"]').isVisible()) {
        const otpRes = await page.request.get(
          `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(phone)}`,
        );
        const { code } = (await otpRes.json()) as { code: string };
        await page.fill('input[name="otpCode"]', code);
        await page.click('button[type="submit"]');
      }
      await page.waitForURL(/\/(control|dashboard)/);

      await page.goto('/control');
      await page.getByRole('button', { name: 'Providers & System' }).click();

      await expect(page.getByRole('heading', { name: 'Providers, Routing & System Health' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Per-Method Circuit Breakers' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Routing Rules' })).toBeVisible();
      await expect(page.getByText('sandbox_aggregator').first()).toBeVisible();
      await expect(page.getByText('sandbox_secondary').first()).toBeVisible();

      // Edit first routing rule's reason and save
      await page.getByRole('button', { name: 'Edit' }).first().click();
      await page.getByLabel('Reason').fill('Playwright routing verification');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('Routing rule updated')).toBeVisible();

      await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
    } finally {
      await db.end();
    }
  });
});
