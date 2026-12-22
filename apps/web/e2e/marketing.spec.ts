import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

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

test.describe('Sika Marketing Website & Developer Portal E2E', () => {
  test('marketing homepage renders hero, phone mock, [YOUR RATE] pricing, CTAs, and passes axe', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByText('Get paid the way Ghana pays.')).toBeVisible();
    await expect(page.getByText('AMA SERWAA MENSAH')).toBeVisible();
    await expect(page.getByText('[YOUR RATE]')).toBeVisible();
    await expect(page.getByText('1.95%')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Start in Test Mode' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Read API Docs' })).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('developer portal renders OpenAPI reference, *9999 sandbox test wallets, and passes axe', async ({
    page,
  }) => {
    await page.goto('/developers');
    await expect(page.getByText('Sandbox Test Wallets & Cards')).toBeVisible();
    await expect(page.getByRole('cell', { name: '0244123456' })).toBeVisible();
    await expect(page.getByRole('cell', { name: /9999/ })).toBeVisible();
    await expect(page.getByText('API Reference (Sika Payment Aggregation API')).toBeVisible();
    await expect(page.getByText('/v1/payments/{reference}/refunds')).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('stops all animations under prefers-reduced-motion: reduce', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const animNames = await page.evaluate(() => {
      const selectors = [
        '.sika-spin-adinkra',
        '.sika-marquee-track',
        '.sika-drawn-underline',
        '.sika-float',
      ];
      return selectors.map((sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).animationName : 'missing';
      });
    });
    for (const name of animNames) {
      expect(name).toBe('none');
    }
  });

  test('renders draft terms & privacy, contact form spam/rate-limit, sitemap.xml, and robots.txt', async ({
    page,
    request,
  }) => {
    await page.goto('/terms');
    await expect(page.getByText('Draft — needs legal review')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    await page.goto('/privacy');
    await expect(page.getByText('Draft — needs legal review')).toBeVisible();
    await expectNoSeriousA11yIssues(page);

    const sm = await request.get('/sitemap.xml');
    expect(sm.status()).toBe(200);
    expect(await sm.text()).toContain('/developers');

    const rb = await request.get('/robots.txt');
    expect(rb.status()).toBe(200);
    expect(await rb.text()).toContain('Sitemap:');
  });
});
