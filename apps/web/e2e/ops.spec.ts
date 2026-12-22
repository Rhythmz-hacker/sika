import AxeBuilder from '@axe-core/playwright';
import { randomInt } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4010';
const OPS_BOOTSTRAP_SECRET = process.env.MIGRATION_DATABASE_URL ?? '';

async function expectNoSeriousA11yIssues(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    blocking,
    `Axe serious/critical violations on ${page.url()}: ${JSON.stringify(
      blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help })),
    )}`,
  ).toEqual([]);
}

test.describe('Sika Internal Ops Console E2E (desktop)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1280) < 800, 'Ops console E2E runs on desktop');

  test('non-ops user is refused on /ops and passes axe', async ({ page, request }) => {
    const tag = `${Date.now()}${randomInt(100000, 999999)}`;
    const email = `non-ops-${tag}@kitchen.gh`;
    const phone = `024${tag.slice(-7)}`;
    const password = 'StrongPassword123!';

    await request.post(`${API_URL}/v1/auth/register`, {
      data: { fullName: 'Regular Merchant', email, phone, password },
    });

    await page.goto('/login');
    await page.fill('input[name="identifier"]', email);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');

    await expect(page.getByText('New device check')).toBeVisible();
    const otpRes = await request.get(
      `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(phone)}`,
    );
    const { code } = (await otpRes.json()) as { code: string };
    await page.fill('input[name="otpCode"]', code);
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/ops');
    await expect(
      page.getByText('Platform staff access required for the Internal Ops Console.'),
    ).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('ops_admin signs in with SMS OTP and views /ops console tabs', async ({ page, request }) => {
    const tag = `${Date.now()}${randomInt(100000, 999999)}`;
    const email = `e2e-ops-${tag}@sika.gh`;
    const phone = `020${tag.slice(-7)}`;
    const password = 'StrongPassword123!';

    const reg = await request.post(`${API_URL}/v1/auth/register`, {
      data: { fullName: 'E2E Ops Admin', email, phone, password },
    });
    expect(reg.status()).toBe(201);
    const regBody = (await reg.json()) as { user: { id: string } };

    // Promote to ops_admin directly in test DB
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: OPS_BOOTSTRAP_SECRET });
    await pool.query(`UPDATE sika.users SET platform_role = 'ops_admin' WHERE id = $1`, [
      regBody.user.id,
    ]);
    await pool.end();

    await page.goto('/login');
    await page.fill('input[name="identifier"]', email);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');

    await expect(page.getByText('New device check')).toBeVisible();
    const otpRes = await request.get(
      `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(phone)}`,
    );
    const { code } = (await otpRes.json()) as { code: string };
    await page.fill('input[name="otpCode"]', code);
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/ops');
    await expect(page.getByText('Sika Ops Console')).toBeVisible();
    await expect(page.getByText('Provider Health (24h)')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    await page.click('button:has-text("Fraud Queue")');
    await expect(page.getByText('Open Fraud Review Cases')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    await page.click('button:has-text("Reconciliation")');
    await expect(page.getByText('Reconciliation Runs')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    await page.click('button:has-text("Settlements & Payouts")');
    await expect(page.getByText('Settlement Batches')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });
});
