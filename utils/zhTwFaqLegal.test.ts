import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(__dirname, '..', file), 'utf8');

describe('FAQ 更新日誌的台灣繁體顯示', () => {
  it('每一筆更新日誌卡片都有顯示用的繁體文案', () => {
    const faq = read('apps/FAQApp.tsx');
    const block = faq.slice(faq.indexOf('const CHANGELOG_ENTRIES'), faq.indexOf('// iOS 包不显示'));
    const entries = block.split(/^    },?\s*$/m).filter(entry => /\bsrc:\s*['"]changelogs\//.test(entry));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const src = entry.match(/\bsrc:\s*['"]([^'"]+)/)?.[1];
      expect(entry, src).toMatch(/\bdisplay:\s*\{\s*title:/);
    }
  });
});
