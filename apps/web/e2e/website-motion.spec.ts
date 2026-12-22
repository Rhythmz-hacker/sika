import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Part 4: Website Motion Graphics, Calculator & Accessibility', () => {
  test('1. hero payment loop completes and passes axe on desktop and phone', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Get paid the way Ghana pays/i })).toBeVisible();
    await expect(page.getByTestId('hero-phone-loop')).toBeVisible();

    // Wait for the hero loop to reach the final Paid state (<= 6s)
    await expect(page.getByTestId('hero-paid-badge')).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('hero-paid-badge')).toContainText('₵1,445.00');

    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking).toEqual([]);
  });

  test('2. fee calculator updates live in integer pesewas using [YOUR RATE]', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('calc-amount')).toHaveText('₵245.00');
    await expect(page.getByTestId('calc-fee')).toHaveText('[YOUR RATE]');
    await expect(page.getByTestId('calc-receive')).toHaveText('₵245.00 − [YOUR RATE]');

    const slider = page.getByLabel(/Payment amount:/);
    await slider.fill('100000');
    await expect(page.getByTestId('calc-amount')).toHaveText('₵1,000.00');
    await expect(page.getByTestId('calc-receive')).toHaveText('₵1,000.00 − [YOUR RATE]');
  });

  test('3. prefers-reduced-motion shows the final state immediately without looping', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');

    // Final hero state and JSON response appear immediately
    await expect(page.getByTestId('hero-paid-badge')).toBeVisible({ timeout: 1000 });
    await expect(page.getByTestId('hero-paid-badge')).toContainText('₵1,445.00');
    await expect(page.getByTestId('dev-code-preview').getByText(/201 Created/)).toBeVisible({
      timeout: 1000,
    });
  });
});
