import { expect, test } from '@playwright/test';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';

test.describe('Sika Merchant Web E2E', () => {
  test('4-step sign-up, new-device SMS OTP sign-in, API key creation, and viewing a test payment', async ({
    page,
    context,
    request,
  }) => {
    const ts = Date.now();
    const email = `e2e-${ts}@kitchen.gh`;
    const phone = `024${String(ts).slice(-7)}`;
    const password = 'StrongPassword123!';

    // 1. 4-step Merchant Sign-up
    await page.goto('/signup');
    await page.fill('input[name="fullName"]', 'Afua Serwaa');
    await page.fill('input[name="email"]', email);
    await page.fill('input[name="phone"]', phone);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');

    // Step 2: Business
    await expect(page.getByText('Step 2 of 4: Business')).toBeVisible();
    await page.fill('input[name="displayName"]', "Afua's Kitchen E2E");
    await page.click('button[type="submit"]');

    // Step 3: Payouts (MoMo first)
    await expect(page.getByText('Step 3 of 4: Payouts')).toBeVisible();
    await page.fill('input[name="accountNumber"]', '0244123456');
    await page.click('button[type="submit"]');

    // Step 4: Done
    await expect(page.getByText('Ayekoo!')).toBeVisible();
    await expect(page.getByText('VERIFIED MOMO (3456)')).toBeVisible();
    await page.click('button:has-text("Go to Dashboard")');

    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('test-mode-banner')).toBeVisible();

    // Verify session is in httpOnly cookies, NEVER localStorage
    const lsLength = await page.evaluate(() => window.localStorage.length);
    expect(lsLength).toBe(0);
    const cookies = await context.cookies();
    const accessCookie = cookies.find((c) => c.name === 'sika_access');
    expect(accessCookie?.httpOnly).toBe(true);

    // 2. Sign out and clear device cookie -> Sign in from a new device (triggers SMS OTP)
    await page.click('button:has-text("Sign out")');
    await expect(page).toHaveURL(/\/login$/);
    await context.clearCookies();

    await page.fill('input[name="identifier"]', email);
    await page.fill('input[name="password"]', password);
    await page.click('button[type="submit"]');

    await expect(page.getByText('New device check')).toBeVisible();
    const otpRes = await request.get(`${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(phone)}`);
    expect(otpRes.ok()).toBe(true);
    const { code } = (await otpRes.json()) as { code: string };
    expect(code).toMatch(/^\d{6}$/);

    await page.fill('input[name="otpCode"]', code);
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/dashboard$/);

    // 3. Create an API key -> secret shown once with copy button, hidden after reload
    await page.click('a:has-text("API & Webhooks")');
    await expect(page).toHaveURL(/\/dashboard\/developers$/);
    await page.click('button:has-text("Create Test API Key")');

    await expect(page.getByTestId('one-time-secret-box')).toBeVisible();
    const secretKey = (await page.getByTestId('one-time-secret-value').textContent())?.trim() ?? '';
    expect(secretKey).toMatch(/^sk_test_/);

    await page.reload();
    await expect(page.getByTestId('one-time-secret-box')).toHaveCount(0);

    // 4. Create a test payment using sk_test_ and view it in /dashboard/payments
    const payRes = await request.post(`${API_URL}/v1/payments`, {
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Idempotency-Key': `e2e-pay-${ts}`,
      },
      data: {
        amountMinor: 24500,
        currency: 'GHS',
        rail: 'mtn_momo',
        payerPhone: '0244123456',
      },
    });
    expect(payRes.status()).toBe(201);
    const payment = (await payRes.json()) as { reference: string };

    await page.click('a:has-text("Payments")');
    await expect(page).toHaveURL(/\/dashboard\/payments$/);
    await expect(page.getByTestId('test-mode-banner')).toBeVisible();
    await expect(page.getByText(payment.reference)).toBeVisible();
    await expect(page.getByText('₵245.00')).toBeVisible();
  });
});
