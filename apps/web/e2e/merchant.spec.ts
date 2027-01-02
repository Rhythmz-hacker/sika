import AxeBuilder from '@axe-core/playwright';
import { createHmac, randomInt } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';
const SANDBOX_SECRET = process.env.SANDBOX_CALLBACK_SECRET ?? 'sika-dev-sandbox-callback-secret';

function uniqueSuffix() {
  return `${Date.now()}${randomInt(1000000, 9999999)}`;
}

async function expectNoSeriousA11yIssues(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    blocking,
    `Axe serious/critical violations on ${page.url()}: ${JSON.stringify(
      blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })),
      null,
      2,
    )}`,
  ).toEqual([]);
}

async function createMerchantViaApi(request: APIRequestContext, tag: string) {
  const email = `e2e-${tag}@kitchen.gh`;
  const phone = `024${tag.slice(-7)}`;
  const password = 'StrongPassword123!';

  const regRes = await request.post(`${API_URL}/v1/auth/register`, {
    data: {
      fullName: `Afua ${tag}`,
      email,
      phone,
      password,
      deviceFingerprint: `api-fp-${tag}`,
    },
  });
  expect(regRes.status()).toBe(201);
  const reg = (await regRes.json()) as {
    tokens: { accessToken: string };
  };

  const orgRes = await request.post(`${API_URL}/v1/organizations`, {
    headers: { Authorization: `Bearer ${reg.tokens.accessToken}` },
    data: {
      type: 'merchant',
      displayName: `Afua Kitchen ${tag}`,
    },
  });
  expect(orgRes.status()).toBe(201);
  const org = (await orgRes.json()) as { id: string };

  return { email, phone, password, accessToken: reg.tokens.accessToken, orgId: org.id };
}

async function signInInBrowser(
  page: Page,
  request: APIRequestContext,
  creds: { email: string; phone: string; password: string },
) {
  await page.goto('/login');
  await expectNoSeriousA11yIssues(page);

  await page.fill('input[name="identifier"]', creds.email);
  await page.fill('input[name="password"]', creds.password);
  await page.click('button[type="submit"]');

  await expect(page.getByText('New device check')).toBeVisible();
  await expectNoSeriousA11yIssues(page);

  const otpRes = await request.get(
    `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(creds.phone)}`,
  );
  expect(otpRes.ok()).toBe(true);
  const { code } = (await otpRes.json()) as { code: string };
  expect(code).toMatch(/^\d{6}$/);

  await page.fill('input[name="otpCode"]', code);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/dashboard$/);
}

test.describe('Sika Merchant Web E2E', () => {
  test('1. 4-step merchant sign-up sets SameSite=Strict httpOnly cookies and passes axe', async ({
    page,
    context,
  }) => {
    const tag = uniqueSuffix();
    const email = `signup-${tag}@kitchen.gh`;
    const phone = `024${tag.slice(-7)}`;
    const password = 'StrongPassword123!';

    await page.goto('/signup');
    await expectNoSeriousA11yIssues(page);

    await page.fill('input[name="fullName"]', 'Afua Serwaa');
    await page.fill('input[name="email"]', email);
    await page.fill('input[name="phone"]', phone);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');

    await expect(page.getByText('Step 2 of 4: Business')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.fill('input[name="displayName"]', `Afua Kitchen ${tag}`);
    await page.click('button[type="submit"]');

    await expect(page.getByText('Step 3 of 4: Payouts')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.fill('input[name="accountNumber"]', '0244123456');
    await page.click('button[type="submit"]');

    await expect(page.getByText('Ayekoo!')).toBeVisible();
    await expect(page.getByText('VERIFIED MOMO (3456)')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
    await page.click('button:has-text("Go to Dashboard")');

    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('test-mode-banner')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    const lsLength = await page.evaluate(() => window.localStorage.length);
    expect(lsLength).toBe(0);
    const cookies = await context.cookies();
    const accessCookie = cookies.find((c) => c.name === 'sika_access');
    const refreshCookie = cookies.find((c) => c.name === 'sika_refresh');
    const csrfCookie = cookies.find((c) => c.name === 'sika_csrf');
    expect(accessCookie?.httpOnly).toBe(true);
    expect(accessCookie?.sameSite).toBe('Strict');
    expect(refreshCookie?.httpOnly).toBe(true);
    expect(refreshCookie?.sameSite).toBe('Strict');
    expect(csrfCookie?.sameSite).toBe('Strict');
  });

  test('2. sign-in with new-device SMS OTP sets SameSite=Strict cookies and passes axe', async ({
    page,
    context,
    request,
  }) => {
    const tag = uniqueSuffix();
    const creds = await createMerchantViaApi(request, tag);

    await signInInBrowser(page, request, creds);
    await expect(page.getByTestId('test-mode-banner')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    const cookies = await context.cookies();
    const accessCookie = cookies.find((c) => c.name === 'sika_access');
    expect(accessCookie?.httpOnly).toBe(true);
    expect(accessCookie?.sameSite).toBe('Strict');

    // Visiting /login while signed in must redirect back to /dashboard
    await page.goto('/login');
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('3. create API key (shown once then masked) and send test webhook on developers page', async ({
    page,
    request,
  }) => {
    const tag = uniqueSuffix();
    const creds = await createMerchantViaApi(request, tag);
    await signInInBrowser(page, request, creds);

    await page.goto('/dashboard/developers');
    await expect(page).toHaveURL(/\/dashboard\/developers$/);
    await expectNoSeriousA11yIssues(page);

    await page.click('button:has-text("Create Test API Key")');
    await expect(page.getByTestId('one-time-secret-box')).toBeVisible();
    const secretKey = (await page.getByTestId('one-time-secret-value').textContent())?.trim() ?? '';
    expect(secretKey).toMatch(/^sk_test_/);

    await page.reload();
    await expect(page.getByTestId('one-time-secret-box')).toHaveCount(0);
    await expect(page.getByText(/sk_test_/)).toBeVisible();

    await page.fill('input[type="url"]', 'https://example.com/webhooks/sika');
    await page.click('button:has-text("Add Endpoint")');
    await expect(page.getByText('https://example.com/webhooks/sika')).toBeVisible();

    const sendTestBtn = page.getByRole('button', { name: 'Send test webhook' }).first();
    await expect(sendTestBtn).toBeVisible();
    await sendTestBtn.click();
    await expect(page.getByText('webhook.test')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('4. view a test payment detail page and refund it', async ({ page, request }) => {
    const tag = uniqueSuffix();
    const creds = await createMerchantViaApi(request, tag);

    const keyRes = await request.post(`${API_URL}/v1/organizations/${creds.orgId}/api-keys`, {
      headers: { Authorization: `Bearer ${creds.accessToken}` },
      data: { name: 'E2E Payment Key', livemode: false },
    });
    expect(keyRes.status()).toBe(201);
    const { secretKey } = (await keyRes.json()) as { secretKey: string };

    const payRes = await request.post(`${API_URL}/v1/payments`, {
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Idempotency-Key': `e2e-pay-${tag}`,
      },
      data: {
        amountMinor: 24500,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
      },
    });
    expect(payRes.status()).toBe(201);
    const payment = (await payRes.json()) as {
      reference: string;
      providerReference: string;
    };

    const cbBody = JSON.stringify({
      providerReference: payment.providerReference,
      status: 'succeeded',
      amountMinor: 24500,
      currency: 'GHS',
    });
    const cbSig = createHmac('sha256', SANDBOX_SECRET).update(cbBody).digest('hex');
    const cbRes = await request.post(`${API_URL}/v1/callbacks/sandbox_aggregator`, {
      headers: {
        'Content-Type': 'application/json',
        'x-sika-sandbox-signature': cbSig,
      },
      data: cbBody,
    });
    expect(cbRes.status()).toBe(200);

    await expect
      .poll(
        async () => {
          const r = await request.get(
            `${API_URL}/v1/organizations/${creds.orgId}/payments/${payment.reference}?livemode=false`,
            { headers: { Authorization: `Bearer ${creds.accessToken}` } },
          );
          if (!r.ok()) return '';
          const d = (await r.json()) as { payment: { status: string } };
          return d.payment.status;
        },
        { timeout: 10_000 },
      )
      .toBe('succeeded');

    await signInInBrowser(page, request, creds);

    await page.goto('/dashboard/payments');
    await expect(page).toHaveURL(/\/dashboard\/payments$/);
    await expect(page.getByTestId('test-mode-banner')).toBeVisible();
    await expect(page.getByText(payment.reference)).toBeVisible();
    await expect(page.getByText('₵245.00')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    await page.click(`a:has-text("${payment.reference}")`);
    await expect(page).toHaveURL(new RegExp(`/dashboard/payments/${payment.reference}$`));
    await expectNoSeriousA11yIssues(page);

    await page.fill('input[name="refundAmountGhs"]', '100.00');
    const refundBtn = page.getByRole('button', { name: 'Refund Payment' });
    await expect(refundBtn).toBeVisible();
    await refundBtn.click();

    await expect(page.getByText(/Refund RF-/)).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('5. sign out from header menu clears session, blocks back button, and redirects to sign-in', async ({
    page,
    request,
  }) => {
    const tag = `${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const creds = await createMerchantViaApi(request, tag);
    await page.goto('/');
    await signInInBrowser(page, request, creds);

    // Back button after sign-in must NOT go back to /login (history was replaced)
    await page.goBack();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goForward();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Sign out -> replace history to /login?reason=signed_out
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('You have been signed out.')).toBeVisible();

    // Back button after sign-out must NOT show dashboard content (not even briefly)
    await page.goBack();
    await expect(page.getByTestId('test-mode-banner')).toHaveCount(0);

    // Direct navigation to /dashboard without session must redirect server-side to /login
    const rawRes = await page.request.get('/dashboard', { maxRedirects: 0 });
    expect(rawRes.status()).toBe(307);
    expect(rawRes.headers()['location']).toContain('/login');
    expect(rawRes.headers()['cache-control']).toContain('no-store');
  });

  test('6. Settings > Security lists active sessions and signs out another device', async ({
    page,
    request,
  }) => {
    const tag = `${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const creds = await createMerchantViaApi(request, tag);
    await signInInBrowser(page, request, creds);

    await page.goto('/dashboard/settings/security');
    await expect(page.getByRole('heading', { name: 'Active sessions' })).toBeVisible();
    await expect(page.getByText('Current', { exact: true })).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    // Sign out the other session (created by createMerchantViaApi)
    const signOutOtherBtns = page.locator('[data-testid^="session-row-"]').getByRole('button', {
      name: 'Sign out',
    });
    await expect(signOutOtherBtns.first()).toBeVisible();
    await signOutOtherBtns.first().click();
    await expect(page.getByText('Device signed out and un-trusted.')).toBeVisible();
  });

  test('7. two browsers: signing out browser 1 from browser 2 Security redirects browser 1 to /login without showing dashboard content', async ({
    browser,
    request,
  }) => {
    const tag = `${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const creds = await createMerchantViaApi(request, tag);

    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();

    try {
      await signInInBrowser(page1, request, creds);
      await expect(page1.getByTestId('test-mode-banner')).toBeVisible();

      await signInInBrowser(page2, request, creds);
      await page2.goto('/dashboard/settings/security');
      await expect(page2.getByRole('heading', { name: 'Active sessions' })).toBeVisible();

      const signOutOther = page2
        .locator('[data-testid^="session-row-"]')
        .getByRole('button', { name: 'Sign out' });
      await expect(signOutOther.first()).toBeVisible();
      await signOutOther.first().click();
      await expect(page2.getByText('Device signed out and un-trusted.')).toBeVisible();

      // Browser 1 navigates to another dashboard route -> must land on /login without showing dashboard content
      await page1.goto('/dashboard/payments');
      await expect(page1).toHaveURL(/\/login\?reason=session_ended/);
      await expect(page1.getByText('Your session ended. Please sign in again.')).toBeVisible();
      await expect(page1.getByTestId('test-mode-banner')).toHaveCount(0);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });

  test('8. merchant dashboard renders all 5 plain-language charts with test data, 7/30/90 toggle, and accessible table view', async ({
    page,
    request,
  }) => {
    const tag = `${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const creds = await createMerchantViaApi(request, tag);

    const keyRes = await request.post(`${API_URL}/v1/organizations/${creds.orgId}/api-keys`, {
      headers: { Authorization: `Bearer ${creds.accessToken}` },
      data: { label: 'Charts Test Key', livemode: false },
    });
    expect(keyRes.status()).toBe(201);
    const { secretKey } = (await keyRes.json()) as { secretKey: string };

    // Create 1 succeeded test payment so charts have real data
    const payRes = await request.post(`${API_URL}/v1/payments`, {
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Idempotency-Key': `charts-pay-${tag}`,
      },
      data: {
        amountMinor: 15000,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
      },
    });
    expect(payRes.status()).toBe(201);
    const payment = (await payRes.json()) as { reference: string; providerReference: string };
    const cbBody = { providerReference: payment.providerReference, status: 'succeeded', amountMinor: 15000 };
    const cbSig = createHmac('sha256', SANDBOX_SECRET).update(JSON.stringify(cbBody)).digest('hex');
    await request.post(`${API_URL}/v1/callbacks/sandbox_aggregator`, {
      headers: { 'Content-Type': 'application/json', 'x-sika-sandbox-signature': cbSig },
      data: cbBody,
    });

    await signInInBrowser(page, request, creds);
    await expect(page.getByTestId('chart-money-in-out')).toBeVisible();
    await expect(page.getByTestId('chart-network-mix')).toBeVisible();
    await expect(page.getByTestId('chart-success-rate')).toBeVisible();
    await expect(page.getByTestId('chart-payouts')).toBeVisible();
    await expect(page.getByText("Payouts start once you're live")).toBeVisible();
    await expect(page.getByTestId('chart-busiest-hours')).toBeVisible();
    await expect(page.getByText(/100 of every 100 payments went through/)).toBeVisible();

    // Switch date range to 7 days & toggle Table view on first chart
    await page.getByRole('button', { name: '7 days' }).click();
    await page.getByTestId('chart-money-in-out').getByRole('button', { name: 'Table view' }).click();
    await expect(page.getByTestId('chart-money-in-out').locator('table')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });
});
