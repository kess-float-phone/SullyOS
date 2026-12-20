import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../scripts/ui-copy-apply.mjs', import.meta.url));

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'sully-ui-apply-'));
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
  return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
}

const contracts = `export function Example({ saved, addToast, log }) {
  if (saved === '关闭') return null;
  if (log.includes('超时')) return null;
  const table = { '网络': 1 };
  localStorage.setItem('mode', '编辑');
  const systemPrompt = '请导入图片';
  addToast('关闭');
  addToast('请求超时');
  addToast('网络');
  return <div><p>简体中文</p><p>记忆宫殿</p></div>;
}`;

test('CI 門檻：套用清單排除比對、搜尋、物件鍵、儲存、提示詞與保留字', (t) => {
  const root = fixture(t, { 'apps/Example.tsx': contracts, 'apps/Plain.tsx': `export const P = ({ addToast }) => { addToast('设置已删除'); return null; };` });
  const { status, report, stderr } = run(root, '--check');
  assert.equal(status, 1, stderr);
  assert.deepEqual(report.pending, [{ path: 'apps/Plain.tsx', line: 1 }]);
});

test('CI 門檻：錯誤狀態只收訊息，鍵、提示詞範圍、記憶字樣與範圍外目錄不收', (t) => {
  const root = fixture(t, {
    'apps/Errors.tsx': `export function E({ setError, setFormError, setDraft, addToast, cache, cause, buildPrompt }) {
  setError({ part: '数据', message: cause || '加载失败' });
  setFormError('请填写时间');
  setDraft('标题');
  cache.get('缓存');
  addToast('缓存');
  buildPrompt(() => addToast('图片过大'));
  setError('神经链接异常');
}`,
    'App.tsx': `export const A = () => <p>刚刚</p>;`,
    'features/Other.tsx': `export const O = () => <p>设置</p>;`,
    'utils/memoryPalace/store.ts': `export const s = (addToast) => addToast('设置');`,
  });
  const { status, report, stderr } = run(root, '--check');
  assert.equal(status, 1, stderr);
  assert.deepEqual(report.pending, [{ path: 'App.tsx', line: 1 }, { path: 'apps/Errors.tsx', line: 2 }, { path: 'apps/Errors.tsx', line: 3 }]);
  assert.deepEqual(run(root, '--check', '--dir', 'features').report.pending, [{ path: 'features/Other.tsx', line: 1 }]);
});

test('CI 門檻：預設檢查涵蓋套用範圍的每個目錄與入口，流程不另外縮小範圍', (t) => {
  const scope = ['App.tsx', 'apps/A.tsx', 'components/A.tsx', 'constants.tsx', 'context/A.tsx', 'hooks/A.tsx', 'utils/A.tsx'];
  const worker = 'worker/demo/src/index.ts';
  const root = fixture(t, {
    ...Object.fromEntries(scope.map(path => [path, `export const A = () => <p>设置</p>;`])),
    [worker]: `self.registration.showNotification('发送失败');\nnew Response('无法处理', { headers: { 'content-type': 'text/plain' } });`,
  });
  const { status, report, stderr } = run(root, '--check');
  assert.equal(status, 1, stderr);
  assert.deepEqual(report.pending, [...scope, worker].map(path => ({ path, line: 1 })));
  const workflow = readFileSync(new URL('../.github/workflows/pr-checks.yml', import.meta.url), 'utf8');
  assert.match(workflow, /run: node scripts\/ui-copy-apply\.mjs --check$/m);
});

test('CI 門檻：記憶頁只收純 JSX 顯示文案，記憶引擎與守門頁面即使指定也不收', (t) => {
  const page = 'components/settings/LineConversationMemoryPage.tsx';
  const root = fixture(t, {
    [page]: `export const LineConversationMemoryPage = ({ rows, addToast, save }) => {
  const systemPrompt = '请导入图片';
  addToast('设置');
  save({ label: '默认' });
  return <div>
    <button aria-label="删除这笔">删除</button>
    {rows.map(row => <p key={row.id}>{row.content}</p>)}
  </div>;
};`,
    'apps/MemoryPalaceApp.tsx': `export const A = () => <p>删除</p>;`,
    'utils/memoryPalace/Label.tsx': `export const A = () => <p>删除</p>;`,
  });
  const { status, report, stderr } = run(root, '--check');
  assert.equal(status, 1, stderr);
  assert.deepEqual(report.pending, [{ path: page, line: 6 }, { path: page, line: 6 }]);
  const guarded = run(root, '--check', '--dir', 'utils/memoryPalace', '--dir', 'apps/MemoryPalaceApp.tsx');
  assert.equal(guarded.status, 0, guarded.stderr);
  assert.deepEqual(guarded.report.pending, []);
});

test('CI 門檻：其他檔案用子字串或正則搜尋的文案不收，未被搜尋的照收', (t) => {
  const page = 'apps/Upload.tsx';
  const files = {
    [page]: `export const Upload = ({ addToast, setError, n }) => {
  addToast('上传超时');
  setError(\`第 \${n} 步写入失败\`);
  addToast('屏幕闪烁');
  addToast('图片已删除');
  return <div>
    <Badge label="上传超时" />
    <p>上传超时</p>
    <button>关闭窗口</button>
  </div>;
};`,
  };
  const pending = lines => lines.map(line => ({ path: page, line }));
  // 對照組：沒有其他檔案搜尋時全部可套用，證明下面的排除來自跨檔契約。
  const free = run(fixture(t, files), '--check');
  assert.deepEqual(free.report.pending, pending([2, 3, 4, 5, 7, 8, 9]), free.stderr);

  const { status, report, stderr } = run(fixture(t, {
    ...files,
    'utils/classify.ts': `export const kind = (msg) => msg.includes('超时') ? 'timeout' : /写入失败|断开/.test(msg) ? 'write' : /闪|惊/.test(msg) ? 'flash' : /[一-龥]/.test(msg) ? 'text' : '';`,
    'utils/readDom.ts': `export const isClose = (el) => el.textContent.includes('关闭窗口');`,
    'utils/writeDom.ts': `export const mark = (el, msg) => { if (msg.includes('上传')) el.textContent = msg; };`,
    'utils/classify.test.ts': `'x'.includes('已删除');`,
  }), '--check');
  assert.equal(status, 1, stderr);
  // 原生標籤內的文字不會傳到只讀參數的檔案；讀 DOM 的檔案則照樣擋。
  assert.deepEqual(report.pending, pending([5, 8]));
  assert.equal(report.excluded, 5);
  assert.deepEqual(report.crossFileNeedles, {
    'utils/classify.ts 超时': 2,
    'utils/classify.ts 写入失败': 1,
    'utils/classify.ts /闪|惊/': 1,
    'utils/readDom.ts 关闭窗口': 1,
  });
});

test('CI 門檻：只進畫面的文案不受別處同名鍵值影響，會讀畫面的檔案與來源不明的用途照擋', (t) => {
  const page = 'apps/Show.tsx';
  const { status, report, stderr } = run(fixture(t, {
    [page]: `import { useOS } from '../context/OSContext';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
const TABS = [{ id: 'a', label: '离开' }];
export function Show({ kind, mode, host }) {
  const { addToast } = useOS();
  const { requestConfirm } = useConfirmDialog();
  if (kind === '删除') return null;
  addToast('失败');
  host.addToast('失败');
  requestConfirm({ title: '删除' });
  return <div>
    <p>删除</p>
    <button aria-label="关闭">{mode ? '失败' : ''}</button>
    {TABS.map(tab => <b key={tab.id}>{tab.label}</b>)}
    <Badge label="失败" />
    <i>时间</i>
    <em aria-label="网络" />
  </div>;
}`,
    'utils/table.ts': `export const TABLE = { '失败': 1, '离开': 2, '关闭': 3 };`,
    'utils/readText.ts': `export const isTime = (el) => el.textContent === '时间';`,
    'utils/readLabel.ts': `export const isNetwork = (el) => el.getAttribute('aria-label') === '网络';`,
  }), '--check');
  assert.equal(status, 1, stderr);
  assert.deepEqual(report.pending, [3, 8, 10, 12, 13, 13].map(line => ({ path: page, line })));
  // 第 9 行無法證明是 useOS 的通知、第 15 行是自訂元件屬性、第 16 與 17 行有檔案讀畫面比對。
  assert.equal(report.excluded, 4);
});

// 以下需要 Python/OpenCC。
test('套用預設乾跑；確認碼相符才寫入，保留 BOM、CRLF、引號與插值，且可重複', (t) => {
  const source = '\uFEFFexport const E = ({ addToast, n }) => {\r\n  addToast(`删除 ${n /* 简体 */} 个图片`);\r\n  return <Modal title="设置">\r\n    <p>默认账号</p>\r\n  </Modal>;\r\n};\r\n';
  const root = fixture(t, { 'apps/E.tsx': source });
  const read = () => readFileSync(join(root, 'apps/E.tsx'), 'utf8');
  const dry = run(root);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.report.changes, 3);
  assert.equal(read(), source);
  assert.equal(run(root, '--apply', '--confirm', 'wrong').status, 2);
  assert.equal(read(), source);
  assert.equal(run(root, '--apply', '--confirm', dry.report.planHash).status, 0);
  assert.equal(read(), source.replace('删除 ', '刪除 ').replace(' 个图片', ' 個圖片').replace('设置', '設定').replace('默认账号', '預設帳號'));
  assert.equal(run(root).report.changes, 0);
});
