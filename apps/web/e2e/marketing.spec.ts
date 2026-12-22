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
  test('marketing homepage renders Ghanaian branding, pricing, CTAs, and passes axe', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByText('Akwaaba — Built for Ghana')).toBeVisible();
    await expect(page.getByText('1.95%')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start in Test Mode' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Read API Docs' })).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });

  test('developer portal renders API quickstart, sandbox test wallets, and passes axe', async ({
    page,
  }) => {
    await page.goto('/developers');
    await expect(page.getByText('Sandbox Test Wallets & Cards')).toBeVisible();
    await expect(page.getByRole('cell', { name: '0244123456' })).toBeVisible();
    await expect(page.getByText('AMA SERWAA MENSAH')).toBeVisible();
    await expect(page.getByText('Idempotency-Key', { exact: false }).first()).toBeVisible();
    await expectNoSeriousA11yIssues(page);
  });
});
