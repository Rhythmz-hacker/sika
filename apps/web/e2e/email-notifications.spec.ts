import { expect, test } from '@playwright/test';
import { execSync } from 'node:child_process';
import { Pool } from 'pg';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.DATABASE_URL ??
  'postgresql://sika_app:sika_app_dev_password@localhost:5432/sika';

test.describe('Email Notifications & Control Test Mailbox', () => {
  test('sign up -> verify-email appears in Control Test mailbox -> click link -> email verified + template screenshots', async ({
    page,
  }) => {
    const ts = Date.now();
    const userEmail = `verify-e2e-${ts}@sika.gh`;
    const adminEmail = `comms-admin-${ts}@sika.gh`;
    const adminPhone = `024${String(ts).slice(-7)}`;

    // 1. Register new user via API (queues verify_email in sika.notifications)
    const regRes = await page.request.post(`${API_URL}/v1/auth/register`, {
      data: {
        fullName: 'Esi Verify',
        email: userEmail,
        password: 'Password123!',
      },
    });
    expect(regRes.ok()).toBeTruthy();

    // 2. Provision a super_admin to inspect Sika Control -> Comms -> Test mailbox
    const pool = new Pool({ connectionString: DB_URL });
    try {
      await page.request.post(`${API_URL}/v1/auth/register`, {
        data: {
          fullName: 'Comms Super Admin',
          email: adminEmail,
          phone: adminPhone,
          password: 'AdminPassword123!',
          deviceFingerprint: 'pw-comms-fp',
        },
      });
      await pool.query(
        `UPDATE sika.users SET platform_role = 'super_admin' WHERE email = $1`,
        [adminEmail],
      );
      await pool.query(
        `INSERT INTO sika.staff_roles (user_id, role)
         SELECT id, 'super_admin'::sika.platform_role FROM sika.users WHERE email = $1
         ON CONFLICT DO NOTHING`,
        [adminEmail],
      );
    } finally {
      await pool.end();
    }

    // 3. Sign in to Sika Control as super_admin
    await page.goto('/login');
    await page.fill('input[name="identifier"]', adminEmail);
    await page.fill('input[name="password"]', 'AdminPassword123!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/control');

    await page.getByRole('button', { name: /Comms, Pricing & Settings/i }).click();

    // 4. Open Test mailbox and verify the verify-email message is listed
    await page.getByRole('button', { name: /Test mailbox/i }).click();
    await expect(page.getByText(userEmail).first()).toBeVisible({ timeout: 10_000 });

    // Extract the verify-email link from the rendered email iframe
    const frame = page.frameLocator('iframe[title^="Email preview"]').first();
    const verifyHref = await frame
      .locator('a[href*="/verify-email?token="]')
      .first()
      .getAttribute('href');
    expect(verifyHref).toBeTruthy();

    // 5. Capture screenshots of 3 templates (verify_email, staff_invite, payout_sent)
    await page.getByRole('button', { name: /Template previews/i }).click();
    const scratchDir =
      '/Users/peeaarmah/.gemini/antigravity/brain/2b220d49-2fa2-4ac6-8e49-41815c03ea93/scratch';

    for (const tpl of ['verify_email', 'staff_invite', 'payout_sent'] as const) {
      await page.locator('#tpl-preview-select').selectOption(tpl);
      const tplFrame = page.locator(`iframe[title="Template preview ${tpl}"]`);
      await expect(tplFrame).toBeVisible();
      await tplFrame.screenshot({ path: `${scratchDir}/tpl-${tpl}.png` });
    }

    // 6. Visit the verify-email link and confirm email verification succeeds
    const urlPath = new URL(verifyHref!, 'http://127.0.0.1:3000');
    await page.goto(`${urlPath.pathname}${urlPath.search}`);
    await expect(page.getByText(/Your email address is now verified/i)).toBeVisible({
      timeout: 10_000,
    });
  });
});
