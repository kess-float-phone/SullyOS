import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(__dirname, 'compare-vitest-baseline.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'compare-vitest-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;
const write = (data: unknown, prefix = '') => {
  const file = path.join(dir, `${seq++}.json`);
  writeFileSync(file, prefix + JSON.stringify(data));
  return file;
};

type Status = 'passed' | 'failed' | 'skipped' | 'pending' | 'todo';
const test = (fullName: string, status: Status = 'failed') => ({ fullName, status });
const file = (name: string, assertionResults: ReturnType<typeof test>[], message = '') => ({
  name,
  message,
  status: message || assertionResults.some((a) => a.status === 'failed') ? 'failed' : 'passed',
  assertionResults,
});
const report = (...testResults: ReturnType<typeof file>[]) => ({
  success: testResults.every((f) => f.status === 'passed'),
  numFailedTests: testResults.flatMap((f) => f.assertionResults).filter((a) => a.status === 'failed').length,
  testResults,
});

const run = (base: string, current: string, ...args: string[]) =>
  spawnSync(process.execPath, [script, base, current, '--current-root', '/repo', ...args], { encoding: 'utf8' });

describe('compare-vitest-baseline', () => {
  it('基底清單已列的失敗回傳 0', () => {
    const result = run(write(['a.test.ts > old']), write(report(file('/repo/a.test.ts', [test('old')]))));
    expect(result.status).toBe(0);
  });

  it('列出新失敗的案例名', () => {
    const result = run(write([]), write(report(file('/repo/a.test.ts', [test('broken')]))));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NEW [test] a.test.ts > broken');
  });

  it('同名失敗按次數對照', () => {
    const current = write(report(file('/repo/a.test.ts', [test('dup'), test('dup')])));
    const result = run(write(['a.test.ts > dup']), current);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('new:      1 test, 0 suite');
  });

  it('套件錯誤即使同檔已有基底失敗也不漏掉', () => {
    const current = write(report(file('/repo/a.test.ts', [test('old')], 'afterAll exploded')));
    const result = run(write(['a.test.ts > old']), current);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NEW [suite] a.test.ts > (suite failed to run)');
  });

  it('整個套件載入失敗算新失敗', () => {
    const current = write(
      report(file('/repo/ok.test.ts', [test('fine', 'passed')]), file('/repo/bad.test.ts', [], 'import failed')),
    );
    const result = run(write([]), current);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NEW [suite] bad.test.ts > (suite failed to run)');
  });

  it('可拿另一個工作樹的 Windows 報告（含 BOM）當基底', () => {
    const base = write(report(file('C:\\Base\\utils\\a.test.ts', [test('old')])), '\uFEFF');
    const current = write(report(file('/repo/utils/a.test.ts', [test('old')])));
    expect(run(base, current, '--base-root', 'c:/base').status).toBe(0);
  });

  it('skipped、pending、todo 是可用的未執行狀態', () => {
    const current = write(
      report(
        file('/repo/a.test.ts', [test('ok', 'passed'), test('s', 'skipped'), test('p', 'pending'), test('t', 'todo')]),
      ),
    );
    expect(run(write([]), current).status).toBe(0);
  });

  it.each([
    ['未知的測試狀態', report(file('/repo/a.test.ts', [test('ok', 'passed'), test('x', 'disabled' as Status)]))],
    ['失敗數多於實際', { ...report(file('/repo/a.test.ts', [test('x')])), numFailedTests: 2 }],
    ['失敗數少於實際', { ...report(file('/repo/a.test.ts', [test('x')])), numFailedTests: 0 }],
    ['標示成功卻有失敗案例', { ...report(file('/repo/a.test.ts', [test('x')])), success: true }],
    ['標示成功卻有套件錯誤', { ...report(file('/repo/a.test.ts', [test('ok', 'passed')], 'boom')), success: true }],
    ['沒有任何測試被執行', report(file('/repo/a.test.ts', [test('later', 'skipped')]))],
    ['標示失敗卻抽不出失敗項', { ...report(file('/repo/a.test.ts', [test('ok', 'passed')])), success: false }],
    ['路徑在根目錄外', report(file('/elsewhere/a.test.ts', [test('x')]))],
    ['不是 Vitest 報告', {}],
  ])('報告不可用時回傳 2：%s', (_label, current) => {
    expect(run(write([]), write(current)).status).toBe(2);
  });

  it('報告不存在時回傳 2', () => {
    expect(run(write([]), path.join(dir, 'missing.json')).status).toBe(2);
  });
});
