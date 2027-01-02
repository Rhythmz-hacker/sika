import { randomInt } from 'node:crypto';
import pg from 'pg';
import { expect, test } from '@playwright/test';

const API_URL = process.env.E2E_API_URL ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@127.0.0.1:5432/sika';
const SCRATCH = '/Users/peeaarmah/.gemini/antigravity/brain/2b220d49-2fa2-4ac6-8e49-41815c03ea93/scratch';

function uniqueTag() {
  return `${Date.now()}${randomInt(1000, 9999)}`;
}

test.describe('Step 11 Add-ons E2E + Screenshots', () => {
  test('Public /status, Merchant /dashboard/help, Control Customer 360 & Regulatory/Health', async ({
    page,
  }) => {
    const tag = uniqueTag();
    const db = new pg.Pool({ connectionString: DB_URL });
    try {
      // 1. Public /status page
      await page.goto('/status');
      await expect(page.getByText('MTN Mobile Money')).toBeVisible();
      await page.getByLabel('Email for status updates').fill(`sub-${tag}@sika.gh`);
      await page.getByRole('button', { name: 'Subscribe' }).click();
      await expect(page.getByText('Subscribed to Sika status updates.')).toBeVisible();
      await page.screenshot({ path: `${SCRATCH}/step11-status.png`, fullPage: true });

      // 2. Merchant /dashboard/help
      const mEmail = `m11-e2e-${tag}@sika.gh`;
      const mPhone = `+23324${tag.slice(-7)}`;
      const mReg = await page.request.post(`${API_URL}/v1/auth/register`, {
        data: { fullName: `Merch ${tag}`, email: mEmail, phone: mPhone, password: 'StrongPassword123!' },
      });
      const mTokens = (await mReg.json()) as { tokens: { accessToken: string } };
      await page.request.post(`${API_URL}/v1/organizations`, {
        headers: { Authorization: `Bearer ${mTokens.tokens.accessToken}` },
        data: { type: 'merchant', displayName: `HelpShop ${tag}` },
      });

      await page.goto('/login');
      await page.fill('input[name="identifier"]', mEmail);
      await page.fill('input[name="password"]', 'StrongPassword123!');
      await page.click('button[type="submit"]');
      await page.waitForTimeout(800);
      if (await page.locator('input[name="otpCode"]').isVisible()) {
        const otpRes = await page.request.get(
          `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(mPhone)}`,
        );
        const { code } = (await otpRes.json()) as { code: string };
        await page.fill('input[name="otpCode"]', code);
        await page.click('button[type="submit"]');
      }
      await page.waitForURL('**/dashboard**');
      await page.goto('/dashboard/help');
      await expect(page.getByRole('heading', { name: 'Help & Self-Service Centre' })).toBeVisible();
      await page.locator('#tkt-sub').fill('Test payout question');
      await page.locator('#tkt-desc').fill('Checking settlement timing');
      await page.getByRole('button', { name: 'Submit Ticket' }).click();
      await expect(page.getByText('Test payout question')).toBeVisible();
      await page.screenshot({ path: `${SCRATCH}/step11-merchant-help.png`, fullPage: true });

      // 3. Control Customer 360 + Regulatory & Health
      const sEmail = `s11-e2e-${tag}@sika.gh`;
      const sPhone = `+23354${tag.slice(-7)}`;
      const sReg = await page.request.post(`${API_URL}/v1/auth/register`, {
        data: { fullName: `Super ${tag}`, email: sEmail, phone: sPhone, password: 'StrongPassword123!' },
      });
      const sBody = (await sReg.json()) as { user: { id: string } };
      await db.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [sBody.user.id]);

      await page.context().clearCookies();
      await page.goto('/login');
      await page.fill('input[name="identifier"]', sEmail);
      await page.fill('input[name="password"]', 'StrongPassword123!');
      await page.click('button[type="submit"]');
      await page.waitForTimeout(800);
      if (await page.locator('input[name="otpCode"]').isVisible()) {
        const otpRes = await page.request.get(
          `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(sPhone)}`,
        );
        const { code } = (await otpRes.json()) as { code: string };
        await page.fill('input[name="otpCode"]', code);
        await page.click('button[type="submit"]');
      }
      await page.waitForURL(/\/(control|dashboard)/);
      await page.goto('/control');

      await page.getByRole('button', { name: 'Customer 360' }).click();
      await page.getByPlaceholder(/Ghana phone/i).fill('0241234567');
      await page.getByRole('button', { name: 'Load Customer 360' }).click();
      await expect(page.getByText('Payments Across All Merchants')).toBeVisible();
      await page.screenshot({ path: `${SCRATCH}/step11-customer360.png`, fullPage: true });

      await page.getByRole('button', { name: 'Regulatory & Health' }).click();
      await expect(page.getByRole('heading', { name: 'BoG / FIC Regulatory Returns' })).toBeVisible();
      await page.getByRole('button', { name: 'Recalculate Scores' }).click();
      await expect(page.getByText('Health scores recalculated.')).toBeVisible();
      await page.screenshot({ path: `${SCRATCH}/step11-regulatory-health.png`, fullPage: true });
    } finally {
      await db.end();
    }
  });
});
