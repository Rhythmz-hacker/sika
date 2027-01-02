import { expect, test } from '@playwright/test';

const SCRATCH = '/Users/peeaarmah/.gemini/antigravity/brain/2b220d49-2fa2-4ac6-8e49-41815c03ea93/scratch';

test.describe('Paystack Activation Legal Pages', () => {
  test('renders /privacy, /terms, /refunds, /contact, /about without draft labels and captures 390 & 1280 screenshots', async ({
    page,
  }) => {
    const pages = [
      { route: '/privacy', slug: 'privacy', heading: 'Privacy Policy' },
      { route: '/terms', slug: 'terms', heading: 'Terms of Service' },
      { route: '/refunds', slug: 'refunds', heading: 'Refund & Dispute Policy' },
      { route: '/contact', slug: 'contact', heading: 'Contact Sika' },
    ];

    for (const vp of [
      { name: '390', width: 390, height: 844 },
      { name: '1280', width: 1280, height: 800 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const p of pages) {
        await page.goto(p.route);
        await expect(page.getByRole('heading', { name: p.heading })).toBeVisible();
        const rawText = await page.locator('body').innerText();
        expect(rawText).not.toMatch(/\[[A-Z][A-Z0-9_]*\]/);
        const bodyText = rawText.toLowerCase();
        expect(bodyText).not.toContain('draft');
        expect(bodyText).not.toContain('requires legal review');
        expect(bodyText).not.toContain('needs legal review');
        expect(bodyText).not.toContain('legal review');
        const footer = page.locator('footer');
        await expect(footer.getByRole('link', { name: 'Privacy' })).toBeVisible();
        await expect(footer.getByRole('link', { name: 'Terms' })).toBeVisible();
        await expect(footer.getByRole('link', { name: 'Refunds' })).toBeVisible();
        await expect(footer.getByRole('link', { name: 'Contact' })).toBeVisible();
        await page.screenshot({ path: `${SCRATCH}/legal-${p.slug}-${vp.name}.png`, fullPage: true });
      }
    }

    await page.goto('/about');
    await expect(page.getByRole('heading', { name: 'About Sika' })).toBeVisible();
    await expect(page.getByText('processed by licensed payment service providers').first()).toBeVisible();
  });
});
