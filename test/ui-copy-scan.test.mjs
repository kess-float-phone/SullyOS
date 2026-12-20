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
  assert.deepEqual(checked.report.violations.map(x => x.rule), ['default', 'account', 'simplified']);
  const base = join(root, 'base.json');
  writeFileSync(base, JSON.stringify(checked.report), 'utf8');
  assert.equal(run(root, '--check', '--baseline', base).status, 0);
  writeFileSync(join(root, path), sample(2), 'utf8');
  const newCopy = run(root, '--check', '--baseline', base);
  assert.equal(newCopy.status, 1);
  assert.deepEqual(newCopy.report.violations.map(x => x.rule), ['default', 'account', 'simplified']);
  assert.ok(newCopy.report.violations.every(x => x.path === path && x.column > checked.report.violations[0].column));
});

const page = (...texts) => `export const Example = () => <div>${texts.map(text => `<p>${text}</p>`).join('')}</div>;`;

test('CI 門檻擋下舊詞組以外的常見簡體字詞', (t) => {
  const texts = ['设置', '删除', '保存设置', '开启', '发送', '关闭', '编辑', '导入', '选择', '确认', '时间', '图片', '手机', '网络', '无法', '稍后'];
  const root = fixture(t, { 'apps/Example.tsx': page(...texts) });
  const { status, report } = run(root, '--check');
  assert.equal(status, 1);
  assert.deepEqual(report.violations.map(x => x.original), texts);
  assert.ok(report.violations.every(x => x.rule === 'simplified' && x.terms.length));
});

test('CI 門檻不誤判台灣繁體常用字詞', (t) => {
  const texts = [
    '權限設定', '皇后與公里', '只有一台', '干擾與若干', '批准出版', '划船比賽', '了解范例', '占卜面板', '才能制服',
    '余先生的山谷', '茶几與斗笠', '手機網路', '預設帳號', '舞臺著作', '準備好了嗎？稍後再試', '裡外鄰里', '群組峰值',
  ];
  const root = fixture(t, { 'apps/Example.tsx': page(...texts) });
  const { status, report } = run(root, '--check');
  assert.deepEqual(report.violations, []);
  assert.equal(status, 0);
});

test('CI 門檻的簡體單字不含任何 Big5 漢字', () => {
  const { rules } = JSON.parse(readFileSync(new URL('../scripts/ui-copy-policy.json', import.meta.url), 'utf8'));
  const decoder = new TextDecoder('big5');
  const big5 = new Set();
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  for (const lead of [...range(0xa4, 0xc6), ...range(0xc9, 0xf9)]) {
    for (const trail of [...range(0x40, 0x7e), ...range(0xa1, 0xfe)]) big5.add(decoder.decode(new Uint8Array([lead, trail])));
  }
  assert.ok(big5.has('權') && big5.has('臺') && !big5.has('权'), 'Big5 解碼表異常');
  assert.deepEqual([...rules.find(rule => rule.id === 'simplified').characters].filter(char => big5.has(char)), []);
});

test('CI 門檻不檢查提示詞、使用者內容、比對字串與鍵值', (t) => {
  const source = `export function Example({ saved, userInput }) {
  const systemPrompt = '请删除设置';
  const table = { '设置': '删除' };
  return <div data-id="设置" key="设置">
    {saved === '设置' ? saved : userInput}
    <input value="设置" /><textarea>删除设置</textarea>
    <Editor systemPrompt={<span>请删除设置</span>} />
    <p>{\`哈囉 \${"设置"}\`}</p>
  </div>;
}`;
  const root = fixture(t, { 'apps/Example.tsx': source });
  const { status, report } = run(root, '--check');
  assert.deepEqual(report.violations, []);
  assert.equal(status, 0);
});

test('CI 門檻的基準逐筆計數、改值不放行，且只能縮小', (t) => {
  const path = 'apps/Example.tsx';
  const root = fixture(t, { [path]: page('设置', '设置', '删除') });
  const file = name => join(root, name);
  const emit = (...args) => {
    const result = spawnSync(process.execPath, [cli, '--root', root, '--check', '--emit-baseline', ...args], { encoding: 'utf8', timeout: 25_000 });
    assert.ifError(result.error);
    return { status: result.status, text: result.stdout, violations: JSON.parse(result.stdout).violations };
  };
  const first = emit();
  assert.equal(first.status, 0);
  assert.equal(first.violations.length, 3);
  assert.ok(!first.text.includes('sully-ui-copy-'), '基準不得含本機路徑');
  writeFileSync(file('base.json'), first.text, 'utf8');
  assert.equal(run(root, '--check', '--baseline', file('base.json'), '--previous', file('base.json')).status, 0);

  writeFileSync(file(path), page('设置', '设置', '删除全部'), 'utf8');
  const changed = run(root, '--check', '--baseline', file('base.json'));
  assert.equal(changed.status, 1);
  assert.deepEqual(changed.report.violations.map(x => x.original), ['删除全部']);
  assert.deepEqual(changed.report.stale.map(x => [x.original, x.count]), [['删除', 1]]);

  writeFileSync(file(path), page('设置', '刪除'), 'utf8');
  const retired = run(root, '--check', '--baseline', file('base.json'));
  assert.equal(retired.status, 1);
  assert.deepEqual(retired.report.violations, []);
  assert.equal(retired.report.stale.length, 2);
  const shrunk = emit('--baseline', file('base.json'));
  assert.equal(shrunk.status, 0);
  assert.deepEqual(shrunk.violations.map(x => x.original), ['设置']);
  writeFileSync(file('shrunk.json'), shrunk.text, 'utf8');
  assert.equal(run(root, '--check', '--baseline', file('shrunk.json'), '--previous', file('base.json')).status, 0);

  const grown = run(root, '--check', '--baseline', file('base.json'), '--previous', file('shrunk.json'));
  assert.equal(grown.status, 1);
  assert.deepEqual(grown.report.grown.map(x => [x.original, x.count]), [['删除', 1], ['设置', 1]]);
});

const found = report => report.violations.map(x => `${x.path} ${x.original}`).sort();
const expected = (path, ...texts) => texts.map(text => `${path} ${text}`);

// '设置' 是現行掃描器就抓得到的對照組，證明 fixture 有被掃到。
const nonJsxSource = `const ACTIONS = [{ id: '默认', label: '删除' }];
export function Example({ busy, count, saved, userInput }) {
  const buttonText = busy ? '发送中' : '开启';
  const summary = \`删除 \${count} 项\`;
  const picked = '选择';
  const table = { '网络': 1 };
  localStorage.setItem('mode', '编辑');
  DB.saveThing({ name: '时间' });
  post(JSON.stringify({ action: '确认' }));
  const systemPrompt = '请导入图片';
  if (saved === '关闭' || saved === picked) return null;
  return <div>
    <p>设置</p><p>{userInput}</p><p>{picked}</p><p>{summary}</p>
    <button>{buttonText}</button>
    {ACTIONS.map(action => <button key={action.id}>{action.label}</button>)}
  </div>;
}`;

test('CI 門檻涵蓋非 JSX 的自有按鈕字串，保留鍵、比對、持久化、傳輸與提示詞', (t) => {
  const path = 'apps/Example.tsx';
  const root = fixture(t, { [path]: nonJsxSource });
  const { status, report } = run(root, '--check');
  assert.equal(status, 1);
  assert.deepEqual(found(report), expected(path, '删除', '删除 ${count} 项', '发送中', '开启', '设置').sort());
});

test('CI 門檻涵蓋 Worker 渲染給使用者的訊息，保留比對、儲存與模型訊息', (t) => {
  const path = 'worker/demo/src/index.ts';
  const root = fixture(t, {
    'apps/Control.tsx': page('设置'),
    [path]: `export default {
  async fetch(request, env) {
    if (request.headers.get('x-mode') === '关闭') return new Response(null);
    await env.KV.put('mode', '默认');
    await callModel([{ role: 'system', content: '请删除设置' }]);
    return new Response('无法处理请求', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};
self.addEventListener('push', () => self.registration.showNotification('发送失败', { body: '请稍后再试' }));`,
    'worker/demo/src/index.test.ts': `new Response('无法处理请求');`,
  });
  const { report } = run(root, '--check');
  assert.deepEqual(found(report), [
    ...expected('apps/Control.tsx', '设置'),
    ...expected(path, '无法处理请求', '发送失败', '请稍后再试'),
  ].sort());
});

test('CI 門檻不收圖片端點的錯誤本文，其他純文字回應照擋', (t) => {
  const path = 'worker/relay.js';
  const endpoint = (name, types, message) => `export async function ${name}(request) {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const upstream = await fetch(request.url);
    const mime = upstream.headers.get('content-type') || '';
    if (!${JSON.stringify(types)}.includes(mime)) throw new Error('bad type');
    return new Response(await upstream.arrayBuffer(), { headers: { ...headers, 'Content-Type': mime } });
  } catch (e) {
    return new Response(e.status ? e.message : '${message}', { status: 502, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}
`;
  const root = fixture(t, {
    [path]: endpoint('image', ['image/jpeg', 'image/png'], '图片暂时无法读取')
      + endpoint('mixed', ['image/jpeg', 'text/html'], '网页无法读取')
      + `export function plain() {
  return new Response('无法处理请求', { status: 400, headers: { 'Content-Type': 'text/plain' } });
}
`,
  });
  const { status, report } = run(root, '--check');
  assert.equal(status, 1);
  assert.deepEqual(found(report), expected(path, '网页无法读取', '无法处理请求').sort());
  const scan = run(root, '--no-convert').report;
  assert.ok(scan.skippedNodes.some(n => n.path === path && n.reason === 'image-endpoint-error'));
});

test('CI 門檻只收記憶頁的純顯示文案，引擎與守門頁面不收', (t) => {
  const path = 'components/settings/LineConversationMemoryPage.tsx';
  const root = fixture(t, {
    'apps/Control.tsx': page('设置'),
    [path]: `export const View = ({ rows }) => {
  const systemPrompt = '请导入图片';
  save({ label: '默认' });
  return <div><button>删除</button>{rows.map(row => <p key={row.id}>{row.content}</p>)}</div>;
};`,
    'apps/MemoryPalaceApp.tsx': page('删除'),
    'utils/memoryPalace/labels.ts': `export const label = '删除';`,
  });
  const { report } = run(root, '--check');
  assert.deepEqual(found(report), [...expected('apps/Control.tsx', '设置'), ...expected(path, '删除')].sort());
});

test('dry-run 反向盤點：可證實的顯示字串列為候選，混用字串列出位址與理由', (t) => {
  const path = 'apps/Example.tsx';
  const root = fixture(t, { [path]: nonJsxSource });
  const { report } = run(root);
  const originals = report.candidates.map(c => c.original);
  for (const text of ['删除', '发送中', '开启']) assert.ok(originals.includes(text), `漏掉 ${text}`);
  assert.ok(!originals.includes('选择'));
  const mixed = report.skippedNodes.find(n => n.path === path && n.line === 5);
  assert.ok(mixed?.column && mixed.reason, '混用字串須列出位址與理由');
});
