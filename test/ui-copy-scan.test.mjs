import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../scripts/ui-copy-scan.mjs', import.meta.url));

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'sully-ui-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relative, source] of Object.entries(files)) {
    const path = join(root, relative);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, source, 'utf8');
  }
  return root;
}

function run(root, ...args) {
  const result = spawnSync(process.execPath, [cli, '--root', root, ...args], { encoding: 'utf8', timeout: 25_000 });
  assert.ifError(result.error);
  assert.ok(result.stdout, `應產生 JSON 報告：${result.stderr}`);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

test('dry-run 用 OpenCC s2twp 轉換實際 JSX 文字與顯示屬性，來源不變', (t) => {
  const path = 'apps/Example.tsx';
  const source = `\uFEFFexport function Example() {
  return <section title="视频通话"><h1>默认账号</h1>
    <input placeholder={'打开手账'} aria-label="选择账号" />
    <img alt="视频通话" /><button>{enabled ? '继续' : '取消'}</button>
    <Modal description="视频通话" />
  </section>;
}`;
  const root = fixture(t, { [path]: source });
  const { status, report } = run(root);
  assert.equal(status, 0);
  assert.equal(report.converter.config, 's2twp.json');
  assert.deepEqual(report.candidates.map(c => [c.original, c.suggested]), [
    ['视频通话', '視訊通話'], ['默认账号', '預設帳號'], ['打开手账', '開啟手帳'],
    ['选择账号', '選擇帳號'], ['视频通话', '視訊通話'], ['继续', '繼續'], ['取消', '取消'], ['视频通话', '視訊通話'],
  ]);
  const heading = report.candidates[1];
  assert.equal(heading.path, path);
  assert.equal(heading.line, 2);
  assert.equal(source.slice(heading.start, heading.end), heading.source);
  assert.equal(readFileSync(join(root, path), 'utf8'), source);
});

test('只擷取已知 UI 通知及確認呼叫的顯示欄位，逐字保留插值', (t) => {
  const first = '${ /* 保留简体 */ user.name ?? "默认账号" }';
  const second = '${String({ "键": "值" })}';
  const source = `import { useOS } from '../context/OSContext';
import { useConfirmDialog as useDialog } from '../hooks/useConfirmDialog';
export function Example() {
  const { addToast: notify } = useOS();
  const { requestConfirm: ask } = useDialog();
  notify(\`欢迎，${first}！视频通话 ${second}\`, '账号');
  ask({ title: '默认账号', message: <strong>关闭视频通话？</strong>, confirmText: '继续', variant: '保留' });
  function shadow(notify) { notify('不应该扫描'); }
  return <ConfirmDialog title="视频通话" message="删除账号？" />;
}`;
  const root = fixture(t, { 'apps/Example.tsx': source });
  const { report } = run(root);
  assert.deepEqual(report.candidates.map(c => c.kind), [
    'toast', 'confirm:title', 'jsx:text', 'confirm:confirmText', 'jsx:attr:title', 'jsx:attr:message',
  ]);
  const [toast] = report.candidates;
  assert.deepEqual(toast.parts.flatMap(p => p.interpolation ?? []), [first, second]);
  assert.equal(toast.suggested, `歡迎，${first}！視訊通話 ${second}`);
  assert.equal(source.slice(toast.start, toast.end), toast.source);
});

test('略過提示詞、比較、儲存與埋點、使用者內容、測試和原生記憶', (t) => {
  const source = `export function Example({ saved }) {
  const systemPrompt = '提示词原文';
  const instructions = <p>模型提示词</p>;
  trackEvent('默认账号', { label: '手账' });
  save({ '默认账号': '手账' });
  const nativeMemorySync = () => <p>视频通话</p>;
  return <div data-id="默认账号" key="默认账号">
    {saved.label === '默认账号' ? '视频通话' : saved.text}
    <input value="默认账号" placeholder={saved.note} />
    <option>默认账号</option><option value="默认账号">默认账号</option>
    <Editor systemPrompt={<span>模型指令</span>} />
    <Editor config={<span>不明用途</span>} />
    <textarea>用户原文</textarea>
    <section><p>记忆宫殿</p></section>
  </div>;
}`;
  const root = fixture(t, {
    'apps/Example.tsx': source,
    'apps/Example.test.tsx': 'export const Fake = () => <p>视频通话</p>;',
    'test/fixtures/Fake.tsx': 'export const Fake = () => <p>视频通话</p>;',
    'components/settings/LineConversationMemoryPage.tsx': 'This deliberately is not valid TSX <',
    'apps/NativeMemory.tsx': 'This deliberately is not valid TSX <',
    'ios/Example.tsx': 'This deliberately is not valid TSX <',
    'apps/Mixed.tsx': `import { store } from '../utils/memoryPalace/vectorStore'; export const Mixed = () => <p>默认账号</p>;`,
  });
  const { report } = run(root);
  assert.deepEqual(report.candidates.map(c => c.original), ['视频通话', '默认账号']);
  assert.deepEqual(report.summary.skippedFiles, { 'test-fixture-or-seed': 2, 'native-or-memory': 3, 'shared-with-native-memory': 1 });
  for (const reason of ['model-prompt', 'comparison', 'analytics', 'user-content-or-data', 'implicit-option-value', 'native-or-memory', 'non-display-or-unresolved']) {
    assert.ok(report.skippedNodes.some(n => n.reason === reason), reason);
  }
  assert.ok(report.skippedNodes.every(n => !('source' in n)));
});

test('CI 門檻只擋列出的詞組，基準只放行同檔同類文案的既有筆數', (t) => {
  const path = 'apps/Example.tsx';
  const sample = n => `export const Example = () => <div>${'<p>打开默认账号</p>'.repeat(n)}<p>已綁定</p><Widget label="視頻通話" /><input value="手账" />{\`哈囉 \${"默认账号"}\`}</div>;`;
  const root = fixture(t, { [path]: sample(1) });
  const checked = run(root, '--check');
  assert.equal(checked.status, 1);
  assert.deepEqual(checked.report.violations.map(x => x.rule), ['default', 'account']);
  const base = join(root, 'base.json');
  writeFileSync(base, JSON.stringify(checked.report), 'utf8');
  assert.equal(run(root, '--check', '--baseline', base).status, 0);
  writeFileSync(join(root, path), sample(2), 'utf8');
  const newCopy = run(root, '--check', '--baseline', base);
  assert.equal(newCopy.status, 1);
  assert.deepEqual(newCopy.report.violations.map(x => x.rule), ['default', 'account']);
  assert.ok(newCopy.report.violations.every(x => x.path === path && x.column > checked.report.violations[0].column));
});
