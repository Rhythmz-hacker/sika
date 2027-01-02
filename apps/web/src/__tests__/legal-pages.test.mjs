import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const PUBLIC_FILES = [
  'src/config/company.ts',
  'src/components/sika-footer.tsx',
  'src/components/home-motion.tsx',
  'src/app/page.tsx',
  'src/app/privacy/page.tsx',
  'src/app/terms/page.tsx',
  'src/app/refunds/page.tsx',
  'src/app/about/page.tsx',
  'src/app/contact/page.tsx',
  'src/app/status/page.tsx',
  'src/app/developers/page.tsx',
  'src/app/partners/apply/page.tsx',
];

const PLACEHOLDER_RE = /\[[A-Z][A-Z0-9_]*\]/;
const DRAFT_RE = /\bdraft\b/i;
const LEGAL_REVIEW_RE = /\blegal review\b/i;

test('public pages contain no [PLACEHOLDER] tokens, "draft", or "legal review"', async () => {
  for (const rel of PUBLIC_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    const content = await fs.readFile(abs, 'utf8');
    assert.equal(
      PLACEHOLDER_RE.test(content),
      false,
      `Found [PLACEHOLDER] pattern in ${rel}`,
    );
    assert.equal(
      DRAFT_RE.test(content),
      false,
      `Found forbidden word "draft" in ${rel}`,
    );
    assert.equal(
      LEGAL_REVIEW_RE.test(content),
      false,
      `Found forbidden phrase "legal review" in ${rel}`,
    );
  }
});
