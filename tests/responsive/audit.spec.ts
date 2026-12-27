import { randomInt } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

const API_URL = process.env.E2E_API_URL ?? process.env.API_URL ?? 'http://127.0.0.1:4000';
const DB_URL =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sika:sika_dev_password@localhost:5433/sika';
const SCREENSHOT_DIR = path.resolve(__dirname, 'screenshots');
const AUDIT_MD_PATH = path.resolve(__dirname, '../../docs/responsive-audit.md');

const VIEWPORTS = [
  { name: '320x568', label: 'Small phone', width: 320, height: 568 },
  { name: '360x800', label: 'Common Android', width: 360, height: 800 },
  { name: '390x844', label: 'iPhone', width: 390, height: 844 },
  { name: '430x932', label: 'Large phone', width: 430, height: 932 },
  { name: '768x1024', label: 'Tablet portrait', width: 768, height: 1024 },
  { name: '1024x768', label: 'Tablet landscape', width: 1024, height: 768 },
  { name: '1280x800', label: 'Laptop', width: 1280, height: 800 },
  { name: '1920x1080', label: 'Desktop', width: 1920, height: 1080 },
] as const;

interface DomAuditResult {
  docScrollWidth: number;
  innerWidth: number;
  horizontalScroll: boolean;
  overflowElements: string[];
  smallTapTargets: string[];
  smallText: string[];
  overlappingSticky: string[];
}

interface PageViewportReport {
  route: string;
  role: string;
  viewport: string;
  pass: boolean;
  audit: DomAuditResult;
  screenshotRelPath: string;
}

function slugifyRoute(route: string): string {
  if (route === '/') return 'home';
  return route.replace(/^\//, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
}

async function inspectDom(page: Page): Promise<DomAuditResult> {
  return page.evaluate(() => {
    const innerWidth = window.innerWidth;
    const docScrollWidth = document.documentElement.scrollWidth;
    const horizontalScroll = docScrollWidth > innerWidth + 1;

    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const txt = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32);
      return `${tag}${id}${txt ? `("${txt}")` : ''}`;
    };

    const isVisible = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const overflowElements: string[] = [];
    const smallTapTargets: string[] = [];
    const smallText: string[] = [];
    const overlappingSticky: string[] = [];

    const all = Array.from(document.querySelectorAll('body *'));
    const stickyEls: Array<{ el: Element; rect: DOMRect }> = [];

    for (const el of all) {
      if (!isVisible(el)) continue;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();

      // Skip visually hidden .sr-only elements (e.g. file inputs paired with a labelled button)
      const isSrOnly =
        el.classList.contains('sr-only') ||
        (rect.width <= 2 && rect.height <= 2 && style.overflow === 'hidden' && style.position === 'absolute');
      if (isSrOnly) continue;

      // Skip elements inside an intentionally horizontally scrollable container (e.g. table wrapper or code block)
      let inScrollBox = false;
      let p: Element | null = el.parentElement;
      while (p && p !== document.body) {
        const ps = window.getComputedStyle(p);
        if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
          inScrollBox = true;
          break;
        }
        p = p.parentElement;
      }

      if (!inScrollBox && rect.right > innerWidth + 2) {
        overflowElements.push(`${describe(el)} right=${Math.round(rect.right)}>${innerWidth}`);
      } else if (
        !inScrollBox &&
        el.clientWidth > 0 &&
        el.scrollWidth > el.clientWidth + 2 &&
        style.overflowX !== 'auto' &&
        style.overflowX !== 'scroll'
      ) {
        overflowElements.push(`${describe(el)} scrollW=${el.scrollWidth}>clientW=${el.clientWidth}`);
      }

      if (el.matches('a, button, input, select, textarea, [role="button"]')) {
        // WCAG 2.5.8 inline exception: links inside prose sentences (p, li, td, span) are exempt
        const isInlineProseLink =
          el.tagName === 'A' &&
          style.display === 'inline' &&
          Boolean(el.closest('p, li, td, blockquote'));
        if (!isInlineProseLink && (rect.width < 43.5 || rect.height < 43.5)) {
          smallTapTargets.push(`${describe(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
        }
      }

      // Check direct text nodes for <12px font size
      const hasDirectText = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0,
      );
      if (hasDirectText) {
        const fs = parseFloat(style.fontSize);
        if (fs < 11.9) {
          smallText.push(`${describe(el)} ${fs.toFixed(1)}px`);
        }
      }

      if (style.position === 'fixed' || style.position === 'sticky') {
        stickyEls.push({ el, rect });
      }
    }

    for (let i = 0; i < stickyEls.length; i += 1) {
      for (let j = i + 1; j < stickyEls.length; j += 1) {
        const a = stickyEls[i]!;
        const b = stickyEls[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const overlap =
          a.rect.left < b.rect.right &&
          a.rect.right > b.rect.left &&
          a.rect.top < b.rect.bottom &&
          a.rect.bottom > b.rect.top;
        if (overlap) {
          overlappingSticky.push(`${describe(a.el)} overlaps ${describe(b.el)}`);
        }
      }
    }

    return {
      docScrollWidth,
      innerWidth,
      horizontalScroll,
      overflowElements: overflowElements.slice(0, 12),
      smallTapTargets: smallTapTargets.slice(0, 12),
      smallText: smallText.slice(0, 12),
      overlappingSticky: overlappingSticky.slice(0, 6),
    };
  });
}

async function loginViaUi(page: Page, identifier: string, password: string, phone: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.fill('input[name="identifier"]', identifier);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForTimeout(800);
  if (await page.locator('input[name="otpCode"]').isVisible()) {
    const otpRes = await page.request.get(
      `${API_URL}/v1/auth/test-otp?destination=${encodeURIComponent(phone)}`,
    );
    const { code } = (await otpRes.json()) as { code: string };
    await page.fill('input[name="otpCode"]', code);
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|console|control)/);
}

test('Responsive audit across all routes and 8 viewports', async ({ browser, request }) => {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  await fs.mkdir(path.dirname(AUDIT_MD_PATH), { recursive: true });

  const tag = `${Date.now()}${randomInt(1000, 9999)}`;
  const password = 'StrongPassword123!';
  const db = new pg.Pool({ connectionString: DB_URL });

  // Seed merchant + payment, developer, and staff (super_admin)
  const merchEmail = `audit-merch-${tag}@sika.gh`;
  const merchPhone = `+23324${tag.slice(-7)}`;
  const mReg = await request.post(`${API_URL}/v1/auth/register`, {
    data: { fullName: `Audit Merchant ${tag}`, email: merchEmail, phone: merchPhone, password },
  });
  expect(mReg.status()).toBe(201);
  const mTokens = (await mReg.json()) as { tokens: { accessToken: string } };

  const orgRes = await request.post(`${API_URL}/v1/organizations`, {
    headers: { Authorization: `Bearer ${mTokens.tokens.accessToken}` },
    data: { type: 'merchant', displayName: `Audit Shop ${tag}` },
  });
  expect(orgRes.status()).toBe(201);
  const org = (await orgRes.json()) as { id: string };

  const keyRes = await request.post(`${API_URL}/v1/organizations/${org.id}/api-keys`, {
    headers: { Authorization: `Bearer ${mTokens.tokens.accessToken}` },
    data: { livemode: false },
  });
  expect(keyRes.status()).toBe(201);
  const key = (await keyRes.json()) as { secretKey: string };

  const payRes = await request.post(`${API_URL}/v1/payments`, {
    headers: {
      Authorization: `Bearer ${key.secretKey}`,
      'Idempotency-Key': `audit-pay-${tag}`,
    },
    data: { amountMinor: 24500, rail: 'mtn_momo', payerPhone: '0241234567' },
  });
  expect(payRes.status()).toBe(201);
  const payment = (await payRes.json()) as { reference: string };

  const devEmail = `audit-dev-${tag}@sika.gh`;
  const devPhone = `+23354${tag.slice(-7)}`;
  const dReg = await request.post(`${API_URL}/v1/auth/register`, {
    data: { fullName: `Audit Dev ${tag}`, email: devEmail, phone: devPhone, password },
  });
  expect(dReg.status()).toBe(201);
  const dTokens = (await dReg.json()) as { tokens: { accessToken: string } };
  await request.post(`${API_URL}/v1/organizations`, {
    headers: { Authorization: `Bearer ${dTokens.tokens.accessToken}` },
    data: { type: 'developer', displayName: `Audit Studio ${tag}` },
  });

  const staffEmail = `audit-staff-${tag}@sika.gh`;
  const staffPhone = `+23350${tag.slice(-7)}`;
  const sReg = await request.post(`${API_URL}/v1/auth/register`, {
    data: { fullName: `Audit Staff ${tag}`, email: staffEmail, phone: staffPhone, password },
  });
  expect(sReg.status()).toBe(201);
  const sBody = (await sReg.json()) as { user: { id: string } };
  await db.query(`UPDATE sika.users SET platform_role = 'super_admin' WHERE id = $1`, [sBody.user.id]);

  const routeGroups: Array<{
    role: string;
    login?: { email: string; phone: string };
    routes: string[];
  }> = [
    {
      role: 'public',
      routes: [
        '/',
        '/developers',
        '/contact',
        '/partners/apply',
        '/login',
        '/signup',
        '/developers/signup',
        '/reset-password',
        '/verify-email',
        '/unsubscribe',
        '/terms',
        '/privacy',
        '/control/invite?token=audit-preview',
        '/this-route-does-not-exist-404',
      ],
    },
    {
      role: 'merchant',
      login: { email: merchEmail, phone: merchPhone },
      routes: [
        '/dashboard',
        '/dashboard/activate',
        '/dashboard/payments',
        `/dashboard/payments/${payment.reference}`,
        '/dashboard/payment-links',
        '/dashboard/payouts',
        '/dashboard/developers',
        '/dashboard/team',
        '/dashboard/settings/security',
      ],
    },
    {
      role: 'developer',
      login: { email: devEmail, phone: devPhone },
      routes: ['/console'],
    },
    {
      role: 'control',
      login: { email: staffEmail, phone: staffPhone },
      routes: ['/control', '/control/settings/staff'],
    },
  ];

  const reports: PageViewportReport[] = [];

  try {
    for (const group of routeGroups) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      if (group.login) {
        await loginViaUi(page, group.login.email, password, group.login.phone);
      }

      for (const route of group.routes) {
        const slug = slugifyRoute(route);
        await fs.mkdir(path.join(SCREENSHOT_DIR, slug), { recursive: true });

        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.goto(route, { waitUntil: 'networkidle' }).catch(() => undefined);
          await page.waitForTimeout(250);

          const screenshotPath = path.join(SCREENSHOT_DIR, slug, `${vp.name}.png`);
          await page.screenshot({ path: screenshotPath, fullPage: true });

          const audit = await inspectDom(page);
          const pass = !audit.horizontalScroll && audit.overflowElements.length === 0;
          reports.push({
            route,
            role: group.role,
            viewport: vp.name,
            pass,
            audit,
            screenshotRelPath: `tests/responsive/screenshots/${slug}/${vp.name}.png`,
          });
        }
      }

      await context.close();
    }
  } finally {
    await db.end();
  }

  // Generate docs/responsive-audit.md
  const lines: string[] = [];
  lines.push('# Sika Responsive Audit (Step 0 Baseline)');
  lines.push('');
  lines.push(`- **Generated**: ${new Date().toISOString()}`);
  lines.push(`- **Viewports**: ${VIEWPORTS.map((v) => `${v.name} (${v.label})`).join(', ')}`);
  lines.push(`- **Screenshots folder**: \`tests/responsive/screenshots/\``);
  lines.push(
    '- **Note**: No hosted `/checkout` or `/pay/[slug]` route exists in `apps/web/src/app` yet (payment links are managed under `/dashboard/payment-links`); checkout responsiveness will be audited/built when hosted checkout is added.',
  );
  lines.push('');

  const totalChecks = reports.length;
  const failedChecks = reports.filter((r) => !r.pass).length;
  const hScrollFails = reports.filter((r) => r.audit.horizontalScroll).length;
  const tapTargetIssues = reports.filter((r) => r.audit.smallTapTargets.length > 0).length;
  const smallTextIssues = reports.filter((r) => r.audit.smallText.length > 0).length;

  lines.push('## Summary');
  lines.push('');
  lines.push(`- **Total route × viewport checks**: ${totalChecks}`);
  lines.push(`- **Passed (no horizontal scroll or overflowing elements)**: ${totalChecks - failedChecks}`);
  lines.push(`- **Failed**: ${failedChecks} (${hScrollFails} with horizontal scroll)`);
  lines.push(`- **Checks with tap targets < 44×44px**: ${tapTargetIssues}`);
  lines.push(`- **Checks with text < 12px**: ${smallTextIssues}`);
  lines.push('');

  lines.push('## Page × Viewport Matrix');
  lines.push('');
  lines.push(`| Route | Role | ${VIEWPORTS.map((v) => v.name).join(' | ')} |`);
  lines.push(`| --- | --- | ${VIEWPORTS.map(() => '---').join(' | ')} |`);

  const byRoute = new Map<string, PageViewportReport[]>();
  for (const r of reports) {
    const arr = byRoute.get(r.route) ?? [];
    arr.push(r);
    byRoute.set(r.route, arr);
  }

  for (const [route, items] of byRoute.entries()) {
    const role = items[0]?.role ?? '';
    const cells = VIEWPORTS.map((vp) => {
      const hit = items.find((i) => i.viewport === vp.name);
      if (!hit) return '—';
      const tags: string[] = [];
      if (hit.audit.horizontalScroll) tags.push(`hScroll(${hit.audit.docScrollWidth})`);
      if (hit.audit.overflowElements.length > 0) tags.push(`ovf(${hit.audit.overflowElements.length})`);
      if (hit.audit.smallTapTargets.length > 0) tags.push(`tap(${hit.audit.smallTapTargets.length})`);
      if (hit.audit.smallText.length > 0) tags.push(`txt(${hit.audit.smallText.length})`);
      return hit.pass ? `PASS${tags.length ? ` (${tags.join(', ')})` : ''}` : `**FAIL** (${tags.join(', ')})`;
    });
    lines.push(`| \`${route}\` | ${role} | ${cells.join(' | ')} |`);
  }

  lines.push('');
  lines.push('## Worst Problems by Page');
  lines.push('');

  for (const [route, items] of byRoute.entries()) {
    const fails = items.filter(
      (i) =>
        !i.pass ||
        i.audit.smallTapTargets.length > 0 ||
        i.audit.smallText.length > 0 ||
        i.audit.overlappingSticky.length > 0,
    );
    if (fails.length === 0) continue;
    lines.push(`### \`${route}\``);
    const sample = fails[0]!;
    if (sample.audit.horizontalScroll) {
      lines.push(`- **Horizontal scroll** at \`${sample.viewport}\`: \`scrollWidth=${sample.audit.docScrollWidth}\` > \`innerWidth=${sample.audit.innerWidth}\``);
    }
    if (sample.audit.overflowElements.length > 0) {
      lines.push(`- **Overflowing elements** (${sample.viewport}): ${sample.audit.overflowElements.slice(0, 5).join('; ')}`);
    }
    if (sample.audit.smallTapTargets.length > 0) {
      lines.push(`- **Tap targets < 44×44px** (${sample.viewport}): ${sample.audit.smallTapTargets.slice(0, 5).join('; ')}`);
    }
    if (sample.audit.smallText.length > 0) {
      lines.push(`- **Text < 12px** (${sample.viewport}): ${sample.audit.smallText.slice(0, 5).join('; ')}`);
    }
    if (sample.audit.overlappingSticky.length > 0) {
      lines.push(`- **Overlapping sticky/fixed** (${sample.viewport}): ${sample.audit.overlappingSticky.join('; ')}`);
    }
    lines.push('');
  }

  await fs.writeFile(AUDIT_MD_PATH, lines.join('\n'), 'utf8');

  if (process.env.AUDIT_STRICT === 'true') {
    expect(failedChecks, `Responsive audit found ${failedChecks} failures. See docs/responsive-audit.md`).toBe(0);
  } else {
    expect(totalChecks).toBeGreaterThan(0);
  }
});
