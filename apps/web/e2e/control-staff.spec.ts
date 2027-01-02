import { randomInt } from 'node:crypto';
import pg from 'pg';
import { expect, test } from '@playwright/test';

const API_URL = process.env.E2E_API_URL ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5433/sika';
const ARTIFACT_DIR =
  '/Users/peeaarmah/.gemini/antigravity/brain/2b220d49-2fa2-4ac6-8e49-41815c03ea93/scratch';

function uniqueTag() {
  return `${Date.now()}${randomInt(1000, 9999)}`;
}

test('super admin adds Finance user -> invite accepted -> sees Finance menus only -> /control/settings/staff denied', async ({
  page,
  browser,
  request,
}, testInfo) => {
  const tag = uniqueTag();
  const superEmail = `sa-staff-${tag}@sika.gh`;
  const superPhone = `024${tag.slice(-7)}`;
  const password = 'StrongPassword123!';

  const reg = await request.post(`${API_URL}/v1/auth/register`, {
    data: { fullName: `Super ${tag}`, email: superEmail, phone: superPhone, password },
  });
  expect(reg.status()).toBe(201);
  const regBody = (await reg.json()) as { user: { id: string } };

  const db = new pg.Pool({ connectionString: DB_URL });
  await db.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [regBody.user.id]);
  await db.query(`INSERT INTO sika.staff_roles (user_id, role) VALUES ($1, 'super_admin') ON CONFLICT DO NOTHING`, [
    regBody.user.id,
  ]);
  await db.end();

  // Super admin signs in (no SMS OTP required for super_admin) and opens /control/settings/staff
  await page.goto('/login');
  await page.fill('input[name="identifier"]', superEmail);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/control');

  await page.getByRole('link', { name: 'Staff & roles' }).click();
  await page.waitForURL('**/control/settings/staff');
  await expect(page.getByRole('heading', { name: 'Add staff member' })).toBeVisible();

  // Screenshot of Add form + staff list
  const finEmail = `fin-inv-${tag}@sika.gh`;
  const finPhone = `055${tag.slice(-7)}`;
  await page.getByLabel('Full name').fill(`Kwame Finance ${tag}`);
  await page.getByLabel('Work email').fill(finEmail);
  await page.getByLabel('Ghana phone number').fill(finPhone);
  await page.getByLabel('Reason').fill('New finance analyst');
  if (testInfo.project.name === 'desktop') {
    await page.screenshot({ path: `${ARTIFACT_DIR}/staff-add-form.png`, fullPage: false });
  }

  await page.getByRole('button', { name: 'Send staff invite' }).click();
  const inviteInput = page.getByLabel('Invite link');
  await expect(inviteInput).toBeVisible();
  const inviteUrl = await inviteInput.inputValue();
  if (testInfo.project.name === 'desktop') {
    await page.getByRole('heading', { name: /Staff Members/ }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${ARTIFACT_DIR}/staff-list.png`, fullPage: false });
  }

  // Finance invitee opens the link in a fresh browser context
  const finCtx = await browser.newContext();
  const finPage = await finCtx.newPage();
  await finPage.goto(inviteUrl);
  await expect(finPage.getByText(`Akwaaba, Kwame Finance ${tag}`)).toBeVisible();
  await finPage.getByRole('button', { name: 'Send SMS Verification Code' }).click();
  await expect(finPage.getByLabel('6-digit SMS code')).toBeVisible();

  const otpRes = await request.get(
    `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(`+23355${tag.slice(-7)}`)}&purpose=signup`,
  );
  const { code } = (await otpRes.json()) as { code: string };
  await finPage.getByLabel('6-digit SMS code').fill(code);
  await finPage.getByLabel('Set password (10+ characters)').fill('FinancePass123!');
  await finPage.getByRole('button', { name: 'Activate & Open Sika Control' }).click();

  await finPage.waitForURL('**/control');
  await expect(finPage.getByRole('button', { name: 'Finance' })).toBeVisible();
  await expect(finPage.getByRole('button', { name: 'Providers & System' })).not.toBeVisible();
  await expect(finPage.getByRole('link', { name: 'Staff & roles' })).not.toBeVisible();

  // Visiting /control/settings/staff directly shows friendly access denied
  await finPage.goto('/control/settings/staff');
  await expect(finPage.getByText("You don't have access to this")).toBeVisible();
  await finCtx.close();
});
