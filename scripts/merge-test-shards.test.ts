import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isTestFile, mergeShards, readManifest } from '../.github/scripts/merge-test-shards.mjs';

const ROOT = resolve('/repo');

function shard(index: number, file: string, status: 'passed' | 'failed' = 'passed') {
  const failed = status === 'failed' ? 1 : 0;
  return {
    meta: { shard: index, total: 2, exitCode: failed, sha: 'abc' },
    run: { files: 1, unhandledErrors: 0 },
    report: {
      numTotalTests: 1,
      numFailedTests: failed,
      numFailedTestSuites: failed,
      testResults: [{ name: resolve(ROOT, file), status, assertionResults: [{ status }] }],
    },
  };
}

const good = () => [shard(1, 'utils/a.test.ts'), shard(2, 'worker/b.test.ts', 'failed')];
const merge = (shards: ReturnType<typeof good>) =>
  mergeShards({ shards, total: 2, expectedFiles: ['utils/a.test.ts', 'worker/b.test.ts'], root: ROOT, sha: 'abc' });

describe('merge-test-shards', () => {
  it('合併完整的分片，保留失敗項交給 baseline 判定', () => {
    const { errors, merged } = merge(good());
    expect(errors).toEqual([]);
    expect(merged.numTotalTests).toBe(2);
    expect(merged.numFailedTests).toBe(1);
    expect(merged.testResults).toHaveLength(2);
  });

  it('報告的絕對路徑輸出成 baseline 用的相對路徑', () => {
    expect(merge(good()).merged.testResults.map((f: any) => f.name)).toEqual(['utils/a.test.ts', 'worker/b.test.ts']);
  });

  const withManifest = (content: string | Buffer, run: (path: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'shard-manifest-'));
    try {
      writeFileSync(join(dir, 'manifest'), content);
      run(join(dir, 'manifest'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('讀取 git ls-files -z 的清單', () => {
    withManifest('utils/a.test.ts\0docs/中文 說明.md\0', (path) => {
      expect(readManifest(path)).toEqual(['utils/a.test.ts', 'docs/中文 說明.md']);
    });
  });

  it.each<[string, string | Buffer]>([
    ['空檔', ''],
    ['只有 NUL', '\0'],
    ['結尾被截斷', 'utils/a.test.ts\0worker/b'],
    ['用換行分隔', 'utils/a.test.ts\nworker/b.test.ts\n'],
    ['混入換行', 'utils/a.test.ts\nworker/b.test.ts\0'],
    ['空項目', 'utils/a.test.ts\0\0'],
    ['UTF-16', Buffer.from('\ufeffutils/a.test.ts\0', 'utf16le')],
    ['絕對路徑', '/repo/utils/a.test.ts\0'],
    ['磁碟機路徑', 'C:/repo/utils/a.test.ts\0'],
    ['反斜線', 'utils\\a.test.ts\0'],
    ['跳出目錄', '../a.test.ts\0'],
    ['重複路徑', 'utils/a.test.ts\0utils/a.test.ts\0'],
  ])('清單%s時擋下', (_label, content) => {
    withManifest(content, (path) => expect(() => readManifest(path)).toThrow());
  });

  it('清單檔不存在時擋下', () => {
    withManifest('', (path) => expect(() => readManifest(`${path}-missing`)).toThrow());
  });

  const broken: [string, (s: any[]) => void][] = [
    ['缺少分片', (s) => s.pop()],
    ['分片重複', (s) => s.push(s[0])],
    ['分片總數不符', (s) => { s[0].meta.total = 3; }],
    ['跑的不是同一個 commit', (s) => { s[0].meta.sha = 'old'; }],
    ['沒有 JSON 報告', (s) => { s[0].report = null; }],
    ['沒跑到結束', (s) => { s[0].run = null; }],
    ['有未捕捉的錯誤', (s) => { s[1].run.unhandledErrors = 1; }],
    ['exit code 沒有對應的失敗', (s) => { s[0].meta.exitCode = 1; }],
    ['被訊號中止', (s) => { s[1].meta.exitCode = 137; }],
    ['收集到檔案但沒有測試', (s) => { s[0].report.testResults[0].assertionResults = []; s[0].report.numTotalTests = 0; }],
    ['測試數與明細不符', (s) => { s[0].report.numTotalTests = 2; }],
    ['檔案漏跑', (s) => { s[0].report.testResults = []; s[0].report.numTotalTests = 0; s[0].run.files = 0; }],
    ['同一檔案跑兩次', (s) => { s[0].report.testResults[0].name = resolve(ROOT, 'worker/b.test.ts'); }],
    ['檔案沒有 status', (s) => { delete s[0].report.testResults[0].status; }],
    ['檔案 status 不認得', (s) => { s[0].report.testResults[0].status = 'unknown'; }],
    ['測試沒有 status', (s) => { delete s[0].report.testResults[0].assertionResults[0].status; }],
    ['測試 status 不認得', (s) => { s[0].report.testResults[0].assertionResults[0].status = 'unknown'; }],
  ];

  it.each(broken)('%s 時擋下', (_label, mutate) => {
    const shards = good();
    mutate(shards);
    expect(merge(shards).errors.length).toBeGreaterThan(0);
  });

  it.each(['skipped', 'pending', 'todo'])('檔內部分測試是 %s 時放行', (status) => {
    const shards = good();
    shards[0].report.testResults[0].assertionResults.push({ status: status as any });
    shards[0].report.numTotalTests = 2;
    expect(merge(shards).errors).toEqual([]);
  });

  // 單一分片、單一檔案，每個測試的 status 依序給定。
  const mergeFile = (file: string, statuses: string[]) => {
    const one = shard(1, file);
    one.meta.total = 1;
    one.report.numTotalTests = statuses.length;
    one.report.testResults[0].assertionResults = statuses.map((status) => ({ status: status as any }));
    return mergeShards({ shards: [one], total: 1, expectedFiles: [file], root: ROOT, sha: 'abc' });
  };

  const optIn = ['utils/wardrobeAcceptance.test.ts', 'scripts/privacy-maintenance.integration.test.ts'];

  it.each(optIn)('選擇性測試 %s 整檔 skipped 時放行', (file) => {
    expect(mergeFile(file, ['skipped', 'skipped']).errors).toEqual([]);
  });

  it.each<[string, string[]]>([
    ['utils/a.test.ts', ['skipped']],
    ['utils/a.test.ts', ['pending']],
    ['utils/a.test.ts', ['todo']],
    ['utils/a.test.ts', ['skipped', 'todo']],
    ['utils/x/wardrobeAcceptance.test.ts', ['skipped']],
    [optIn[0], ['pending']],
    [optIn[1], ['todo']],
    [optIn[1], ['skipped', 'pending']],
  ])('%s 整檔沒執行（%j）時擋下', (file, statuses) => {
    expect(mergeFile(file, statuses).errors).toEqual([`shard 1/1: every test was skipped, pending or todo: ${file}`]);
  });

  it.each(optIn)('選擇性測試 %s 沒有任何測試明細時仍擋下', (file) => {
    expect(mergeFile(file, []).errors).toEqual([`shard 1/1: collected but ran no tests: ${file}`]);
  });

  // 在暫存 git 庫裡刪一個檔，跑真正的 check-baseline.mjs。
  const checkDeletion = (file: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'baseline-delete-'));
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=no-hooks', ...args],
        { cwd: dir, encoding: 'utf8' },
      ).trim();
    try {
      git('init', '-q');
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), 'x\n');
      writeFileSync(join(dir, 'results.json'), '{"testResults":[]}');
      writeFileSync(join(dir, 'baseline.json'), '[]');
      git('add', '.');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      git('rm', '-q', file);
      git('commit', '-qm', 'delete');
      return spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, '../.github/scripts/check-baseline.mjs'), 'results.json', 'baseline.json'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, HEAD_SHA: git('rev-parse', 'HEAD') } },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.each([
    'art/chibi/arm-qa.ts',
    'utils/a.test.ts',
    'components/a.test.tsx',
    'utils/中文 說明.test.ts',
    ' leading-space/a.test.ts',
  ])('刪除測試檔 %s 時擋下', (file) => {
    const result = checkDeletion(file);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain(`DELETED TEST FILES:\n - ${file}`);
  });

  it.each(['art/chibi/pose.ts', 'art/chibi/fixtures/pose.json', 'utils/arm-qa.ts', 'test/fixtures/inbox-qa.html'])(
    '刪除非測試檔 %s 時放行',
    (file) => {
      const result = checkDeletion(file);
      expect(result.status, result.stderr).toBe(0);
    },
  );

  it('預期清單沿用 vitest.config.ts 的收錄範圍', () => {
    for (const file of ['utils/a.test.ts', 'utils/x/y.test.ts', 'utils/contractActivity.test.tsx', 'art/chibi/arm-qa.ts']) {
      expect(isTestFile(file), file).toBe(true);
    }
    for (const file of ['utils/other.test.tsx', 'components/a.test.ts', 'test/ui-copy-scan.test.mjs', 'dist/utils/a.test.ts']) {
      expect(isTestFile(file), file).toBe(false);
    }
  });

  it('聚合 job 保留 test 名稱、失敗時仍執行，分片數一致', () => {
    const yml = readFileSync(resolve(import.meta.dirname, '../.github/workflows/pr-checks.yml'), 'utf8').replace(/\r/g, '');
    expect(yml).toMatch(/\n  test:\n    needs: \[ui-copy, test-shard\]\n    if: \$\{\{ always\(\) \}\}/);
    const total = Number(yml.match(/SHARD_TOTAL: (\d+)/)![1]);
    const matrix = yml.match(/shard: \[([\d, ]+)\]/)![1].split(',').map(Number);
    expect(matrix).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(yml).not.toContain('continue-on-error');
    // 清單指令獨立成一步，git 失敗就讓 job 失敗；聚合讀的是同一個檔。
    expect(yml).toContain('run: git ls-files -z > "$RUNNER_TEMP/tracked-files.nul"\n');
    expect(yml).toContain('"$SHARD_TOTAL" "$RUNNER_TEMP/tracked-files.nul" test-results.json\n');
  });
});
