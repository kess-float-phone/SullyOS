import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(__dirname, '..', file), 'utf8');

describe('啟動診斷與 520 生成失敗提示的台灣繁體顯示', () => {
  it('啟動診斷的備援提示、無障礙標籤與複製狀態使用台灣用語', () => {
    const source = read('components/StartupDiagnosticDetails.tsx');
    expect(source).toContain("'目前頁面未提供啟動紀錄。舊版本的故障無法補記。'");
    expect(source).toContain('aria-label="網頁啟動診斷"');
    expect(source).toContain("setCopyStatus('已複製，可傳給開發者排查')");
    expect(source).toContain("setCopyStatus('請長按或選取上方文字複製')");
  });

  it('520 生成失敗提示使用台灣用語，並原樣顯示 err.message', () => {
    const source = read('components/Like520Event.tsx');
    expect(source).toContain("setErrorMsg(`生成劇本失敗：${err?.message || '請重試'}`);");
  });
});
