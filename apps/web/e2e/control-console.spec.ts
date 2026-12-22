import { randomInt } from 'node:crypto';
import pg from 'pg';
import { expect, test } from '@playwright/test';

const API_URL = process.env.E2E_API_URL ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5433/sika';

function uniqueTag() {
  return `${Date.now()}${randomInt(1000, 9999)}`;
}

test.describe('Part 3: /console, /control & middleware E2E', () => {
  test('1. middleware blocks unauthenticated /console and /control and blocks non-staff from /control', async ({
    page,
    request,
  }) => {
    // Unauthenticated /console -> /login
    const consoleRes = await request.get('/console', { maxRedirects: 0 });
    expect(consoleRes.status()).toBe(307);
    expect(consoleRes.headers()['location']).toContain('/login');
    expect(consoleRes.headers()['cache-control']).toContain('no-store');

    // Unauthenticated /control -> /login
    const controlRes = await request.get('/control', { maxRedirects: 0 });
    expect(controlRes.status()).toBe(307);
    expect(controlRes.headers()['location']).toContain('/login');
    expect(controlRes.headers()['cache-control']).toContain('no-store');

    // Sign up as a regular developer via /developers/signup
    const tag = uniqueTag();
    await page.goto('/developers/signup');
    await page.getByLabel('Your full name').fill(`Dev ${tag}`);
    await page.getByLabel('Project or studio name').fill(`Studio ${tag}`);
    await page.getByLabel('Email').fill(`dev-${tag}@sika.gh`);
    await page.getByLabel('Ghana phone number').fill(`024${tag.slice(-7)}`);
    await page.getByLabel('Password (10+ characters)').fill('StrongPassword123!');
    await page.getByRole('button', { name: 'Open Developer Console' }).click();

    await page.waitForURL('**/console');
    await expect(page.getByText('SIKA DEVELOPER CONSOLE')).toBeVisible();

    // Non-staff developer trying to open /control is redirected away by middleware -> /dashboard -> /console
    await page.goto('/control');
    await page.waitForURL('**/console**');
    await expect(page.getByText('Command Centre')).not.toBeVisible();
  });

  test('2. developer console creates sandbox app, test key, and initiates Take this project live', async ({
    page,
  }) => {
    const tag = uniqueTag();
    await page.goto('/developers/signup');
    await page.getByLabel('Your full name').fill(`Dev ${tag}`);
    await page.getByLabel('Project or studio name').fill(`PayApp ${tag}`);
    await page.getByLabel('Email').fill(`dev2-${tag}@sika.gh`);
    await page.getByLabel('Ghana phone number').fill(`054${tag.slice(-7)}`);
    await page.getByLabel('Password (10+ characters)').fill('StrongPassword123!');
    await page.getByRole('button', { name: 'Open Developer Console' }).click();

    await page.waitForURL('**/console');
    await expect(page.getByText(`Sandbox Apps (PayApp ${tag})`)).toBeVisible();
    await page.getByPlaceholder('App name (e.g. Checkout Web)').fill(`Checkout ${tag}`);
    await page.getByRole('button', { name: 'Create App' }).click();
    await expect(page.getByText('Sandbox app created.')).toBeVisible();

    await page.getByRole('button', { name: 'Sandbox Keys' }).click();
    await page.getByRole('button', { name: 'Generate Test Key' }).click();
    await expect(page.getByText(/sk_test_/)).toBeVisible();

    await page.getByRole('button', { name: 'Take this project live' }).click();
    await page.getByPlaceholder("Business name (e.g. Afua's Kitchen)").fill(`Shop ${tag}`);
    await page.getByPlaceholder('Owner full name').fill(`Owner ${tag}`);
    await page.getByPlaceholder('Owner email').fill(`owner-${tag}@sika.gh`);
    await page.getByPlaceholder('Owner Ghana phone (0244...)').fill(`020${tag.slice(-7)}`);
    await page.getByRole('button', { name: 'Invite Business Owner to Go Live' }).click();
    await expect(page.getByText(/Invitation sent to owner-/)).toBeVisible();
  });

  test('3. Sika Control renders Home command centre, global search, Merchants, KYC, and Developers & Partners', async ({
    page,
    request,
  }) => {
    const tag = uniqueTag();
    const email = `ctrl-${tag}@sika.gh`;
    const phone = `024${tag.slice(-7)}`;
    const password = 'StrongPassword123!';

    // Register via API and promote to super_admin via test-mode helper or check if ops test already exists
    const reg = await request.post(`${API_URL}/v1/auth/register`, {
      data: { fullName: `Staff ${tag}`, email, phone, password },
    });
    expect(reg.status()).toBe(201);
    const { user } = (await reg.json()) as { user: { id: string } };

    // Promote to super_admin in test DB
    const pool = new pg.Pool({ connectionString: DB_URL });
    await pool.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [user.id]);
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
    await page.waitForURL('**/dashboard');

    await page.goto('/control');
    await expect(page.getByRole('heading', { name: 'Command Centre' })).toBeVisible();
    await expect(page.getByText('Total GMV')).toBeVisible();

    await page.getByRole('button', { name: /Merchants/ }).click();
    await expect(page.getByRole('heading', { name: 'Merchants & Partners' })).toBeVisible();

    await page.getByRole('button', { name: /Onboarding & KYC/ }).click();
    await expect(page.getByRole('heading', { name: 'Onboarding & KYC Queue' })).toBeVisible();

    await page.getByRole('button', { name: /Developers & Partners/ }).click();
    await expect(page.getByRole('heading', { name: 'Developers & Partners' })).toBeVisible();

    await page.getByRole('button', { name: /^Transactions$/ }).click();
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();

    await page.getByRole('button', { name: /^Finance$/ }).click();
    await expect(page.getByRole('heading', { name: 'Finance & Treasury' })).toBeVisible();
  });

  test('4. account switcher switches between merchant and developer consoles, and developer-only login never sees merchant pages', async ({
    page,
  }) => {
    const tag = uniqueTag();
    const email = `switcher-${tag}@sika.gh`;
    const phone = `024${tag.slice(-7)}`;
    const password = 'StrongPassword123!';

    // 1. Developer-only user signs up -> lands on /console, and visiting /dashboard redirects back to /console
    await page.goto('/developers/signup');
    await page.getByLabel('Your full name').fill(`Switch ${tag}`);
    await page.getByLabel('Project or studio name').fill(`DevOrg ${tag}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Ghana phone number').fill(phone);
    await page.getByLabel('Password (10+ characters)').fill(password);
    await page.getByRole('button', { name: 'Open Developer Console' }).click();
    await page.waitForURL('**/console');

    await page.goto('/dashboard');
    await page.waitForURL('**/console**');
    await expect(page.getByText('SIKA DEVELOPER CONSOLE')).toBeVisible();
    await expect(page.getByText('Available Balance')).not.toBeVisible();

    // 2. Create a merchant organization via the same logged-in session using the BFF
    const csrfRes = await page.request.get('/api/auth/csrf');
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    const createMerchRes = await page.request.post('/api/proxy/organizations', {
      headers: { 'X-CSRF-Token': csrfToken },
      data: { type: 'merchant', displayName: `MerchOrg ${tag}` },
    });
    expect(createMerchRes.status()).toBe(201);
    const merchOrg = (await createMerchRes.json()) as { id: string };

    // Reload /console -> Account Switcher lists both DevOrg and MerchOrg
    await page.reload();
    const switcher = page.getByLabel('Switch account');
    await expect(switcher).toBeVisible();
    await switcher.selectOption(merchOrg.id);
    await page.waitForURL('**/dashboard**');
    await expect(page.getByText('Available Balance')).toBeVisible();

    // Switch back to DevOrg from /dashboard's Account Switcher -> lands on /console
    const dashSwitcher = page.getByLabel('Switch account');
    const devOption = await dashSwitcher.locator('option', { hasText: `DevOrg ${tag}` }).getAttribute('value');
    expect(devOption).toBeTruthy();
    await dashSwitcher.selectOption(devOption!);
    await page.waitForURL('**/console**');
    await expect(page.getByText('SIKA DEVELOPER CONSOLE')).toBeVisible();
  });
});
