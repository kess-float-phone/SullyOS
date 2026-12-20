#!/usr/bin/env node
// 台灣繁體 UI 文案機械套用。預設乾跑；只有 --apply --confirm <planHash> 才寫檔。
// 掃描範圍與基本排除沿用 ui-copy-scan.mjs，這裡再排除雙重用途。--check 不需要 Python/OpenCC。
import { readFileSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require(process.env.UI_COPY_TYPESCRIPT ? resolve(process.env.UI_COPY_TYPESCRIPT) : 'typescript');

const han = /\p{Script=Han}/u;
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
const sourceDirs = ['apps', 'components', 'context', 'features', 'hooks', 'utils', 'worker', 'types', 'presets', 'custom-apps'];
// 預設套用範圍（乾跑、套用與 --check 相同）；--dir 可改成其他範圍。
const defaultScope = ['apps', 'components', 'utils', 'context', 'hooks', 'constants.tsx', 'App.tsx', 'worker'];
const forbidden =/^(?:utils\/memoryPalace\/|apps\/MemoryPalaceApp\.tsx$)/;
const testFile = /(?:^|\/)(?:__tests__|__mocks__|test|tests|fixtures|mocks)(?:\/|$)|\.(?:test|spec)\./i;
// 與掃描器一致的記憶／提示詞名稱，只用在本檔自行找到的呼叫。
const protectedName = /mem(?:ory|ories)|archivist|eventBox|roomPlates?|prompt|(?:system|developer)(?:Instruction|Message|Text|Content)|提示(?:詞|词)|[記记][憶忆]/i;
// 署名／版權、刻意保留簡體的語言名稱，以及掃描器視為提示詞／原生記憶的字樣。
const keptText = /原作者|版權|版权|©|copyright|简体|簡體|提示[詞词]|[記记][憶忆]|神[經经][連连鏈链][結结接]|月度(?:精煉|精炼|總結|总结)|[線线][脈脉].{0,8}[歸归][檔档]/i;
const needleMethods = new Set(['includes', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith', 'split', 'replace', 'replaceAll', 'match', 'matchAll', 'search']);
const keyMethods = new Set(['get', 'set', 'has', 'delete', 'getItem', 'setItem', 'removeItem']);
const selectorMethods =new Set(['querySelector', 'querySelectorAll', 'closest', 'matches']);
const equality = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);

const { rules } = JSON.parse(readFileSync(join(here, 'ui-copy-policy.json'), 'utf8'));
const markers = rules.flatMap(rule => [...(rule.terms ?? []), ...(rule.characters ?? '')]);
const needsConversion = text => markers.some(marker => text.includes(marker));

const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true,
  /x$/.test(extname(path)) ? (path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX) : undefined);
const stringLike = node => !!node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)); };

function sourceFiles(root) {
  const found = [];
  const visit = (base, deep) => {
    for (const entry of readdirSync(join(root, base), { withFileTypes: true })) {
      const path = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory() && (base ? deep : sourceDirs.includes(entry.name)) && !/^(?:node_modules|dist|build|coverage|vendor)$/.test(entry.name) && !entry.name.startsWith('.')) visit(path, true);
      if (entry.isFile() && extensions.has(extname(path)) && !testFile.test(path) && !/\.bundle\.js$/.test(path)) found.push(path);
    }
  };
  visit('', false);
  return found.sort();
}

// 正則實際比對到的文字要含有「正則自己寫出、且會被轉換」的字，才算依賴原文。
function regexMatcher(literal) {
  const end = literal.lastIndexOf('/');
  const body = literal.slice(1, end);
  const own = markers.filter(marker => body.includes(marker));
  if (!own.length) return null;
  try {
    const regex = new RegExp(body, `${literal.slice(end + 1).replace(/[gy]/g, '')}g`);
    return text => [...text.matchAll(regex)].some(([hit]) => own.some(marker => hit.includes(marker)));
  } catch {
    return null; // 執行環境不支援的語法仍由詞段比對保護。
  }
}

// 全庫的「這個字串也當資料用」索引。
function dualUseIndex(root) {
  // 字串 → 把它當資料用的檔案。
  const exact = new Map();
  const needles = new Map();
  const selectors = [];
  // 跨檔搜尋契約；domReaders 是會讀畫面文字的檔案。
  const searches = [];
  const domReaders = new Set();
  for (const path of sourceFiles(root)) {
    const local = [];
    needles.set(path, local);
    const search = needle => { if (needsConversion(needle)) searches.push({ path, needle, matches: text => text.includes(needle) }); };
    const keepText = text => { if (han.test(text)) exact.set(text, (exact.get(text) ?? new Set()).add(path)); };
    const keep = node => { if (stringLike(node)) keepText(node.text); };
    walk(parse(path, readFileSync(join(root, path), 'utf8')), node => {
      if (ts.isBinaryExpression(node) && equality.has(node.operatorToken.kind)) { keep(node.left); keep(node.right); }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) keep(node.left);
      if (ts.isCaseClause(node)) keep(node.expression);
      if (ts.isLiteralTypeNode(node)) keep(node.literal);
      if (ts.isElementAccessExpression(node)) keep(node.argumentExpression);
      if (ts.isArrayLiteralExpression(node) && node.elements.length && node.elements.every(stringLike)) node.elements.forEach(keep);
      if (ts.isJsxAttribute(node) && node.name.getText() === 'value' && node.initializer) keep(node.initializer);
      if ((ts.isPropertyAssignment(node) || ts.isPropertySignature(node) || ts.isEnumMember(node)) && node.name) {
        const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
        if (stringLike(name) || ts.isIdentifier(name)) keepText(name.text);
        if (ts.isEnumMember(node)) keep(node.initializer);
      }
      if (ts.isRegularExpressionLiteral(node)) {
        const fragments = node.text.match(/\p{Script=Han}+/gu) ?? [];
        local.push(...fragments);
        // 單字多半來自字元類或選項，交給正則本身判斷。
        fragments.filter(f => f.length > 1).forEach(search);
        const matches = regexMatcher(node.text);
        if (matches) searches.push({ path, needle: node.text, matches });
      }
      if (ts.isPropertyAccessExpression(node) && /^(?:textContent|innerText|nodeValue)$/.test(node.name.text)
        && !(ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)) domReaders.add(path);
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        const first = node.arguments[0];
        if (keyMethods.has(method)) keep(first);
        // 無障礙名稱等顯示屬性也可能被讀回來比對。
        if (method === 'getAttribute' && stringLike(first) && /^(?:title|alt|placeholder|aria-[a-z]+)$/.test(first.text)) domReaders.add(path);
        if (needleMethods.has(method) && stringLike(first) && han.test(first.text)) { local.push(first.text); search(first.text); }
        if (selectorMethods.has(method) && stringLike(first) && han.test(first.text)) selectors.push(first.text);
      }
    });
  }
  return { exact, needles, selectors, searches, domReaders };
}

// 掃描器白名單以外、仍可由呼叫名稱確認是畫面用途的訊息。
function callTargets(path, text) {
  const file = parse(path, text);
  const targets = [];
  const add = node => {
    if (!node) return;
    if (ts.isConditionalExpression(node)) { add(node.whenTrue); add(node.whenFalse); return; }
    if (ts.isParenthesizedExpression(node)) return add(node.expression);
    if (ts.isBinaryExpression(node)) {
      if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) add(node.left);
      if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(node.operatorToken.kind)) add(node.right);
      return;
    }
    if (!stringLike(node) && !ts.isTemplateExpression(node)) return;
    for (let p = node.parent; p; p = p.parent) {
      if (p.name && ts.isIdentifier(p.name) && protectedName.test(p.name.text)) return;
    }
    const parts = [];
    if (ts.isTemplateExpression(node)) {
      parts.push({ text: node.head.text });
      let from = node.head.end - 2;
      for (const span of node.templateSpans) {
        parts.push({ interpolation: text.slice(from, span.literal.getStart(file) + 1) }, { text: span.literal.text });
        from = span.literal.end - 2;
      }
    } else parts.push({ text: node.text });
    const start = node.getStart(file);
    targets.push({ path, start, end: node.end, line: file.getLineAndCharacterOfPosition(start).line + 1, source: text.slice(start, node.end), parts });
  };
  walk(file, node => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression.getText(file).replace(/\?/g, '');
    if (/(?:^|\.)(?:addToast|showToast)$/.test(callee) || /^(?:window\.)?alert$/.test(callee) || callee === 'window.confirm') add(node.arguments[0]);
    // 錯誤／通知狀態：字面訊息，或 { message } 欄位；同物件的其他欄位不動。
    if (/^set\w*(?:Error|Err|Notice)$/.test(callee)) {
      const first = node.arguments[0];
      if (first && ts.isObjectLiteralExpression(first)) {
        for (const p of first.properties) if (ts.isPropertyAssignment(p) && p.name.getText(file) === 'message') add(p.initializer);
      } else add(first);
    }
  });
  return targets;
}

function collect(root, dirs) {
  const scan = spawnSync(process.execPath, [join(here, 'ui-copy-scan.mjs'), '--root', root, '--no-convert'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (scan.error || scan.status !== 0) throw new Error(`掃描失敗：${scan.error ?? scan.stderr.trim()}`);
  const { scannedFiles, candidates, skippedNodes } = JSON.parse(scan.stdout);
  // 掃描器已判定為提示詞、記憶、比對、埋點或混用的節點，不得由呼叫名稱重新放行。
  const blocked = new Set(skippedNodes.filter(n => n.reason !== 'non-display-or-unresolved').map(n => `${n.path}\0${n.start}`));
  const inScope = path => !forbidden.test(path) && dirs.some(dir => path === dir || path.startsWith(`${dir}/`));
  // batch:false 只放行自訂元件的顯示屬性；Worker 回應本文可能被客戶端解析，不套用。
  const all = candidates.filter(c => inScope(c.path) && (c.batch || (c.confidence === 'review' && c.kind.startsWith('jsx:attr:'))));
  // 記憶頁例外只收掃描器認可的純 JSX。
  for (const path of scannedFiles) {
    if (inScope(path) && !path.startsWith('worker/') && path !== 'components/settings/LineConversationMemoryPage.tsx') all.push(...callTargets(path, readFileSync(join(root, path), 'utf8')).filter(t => !blocked.has(`${t.path}\0${t.start}`)));
  }
  // 同一節點以掃描器候選為準：它帶有 rendered，呼叫名稱找到的沒有。
  const unique = new Map();
  for (const c of all) if (!unique.has(`${c.path}\0${c.start}`)) unique.set(`${c.path}\0${c.start}`, c);
  const { exact, needles, selectors, searches, domReaders } = dualUseIndex(root);
  // 錯誤狀態、元件屬性與來源不明的訊息會以資料離開本檔，任何檔案的比對或搜尋都可能碰到；
  // rendered 的文字只進 DOM，只有會讀畫面文字的檔案碰得到，別處同名的鍵或比對值與它無關。
  const usedAsData = (target, text) => [...(exact.get(text) ?? [])].some(path => !target.rendered || domReaders.has(path));
  const ownNeedles = target => !target.rendered || domReaders.has(target.path) ? needles.get(target.path) ?? [] : [];
  const crossFile = (target, texts) => searches.find(s => s.path !== target.path && (!target.rendered || domReaders.has(s.path)) && texts.some(s.matches));
  const targets = [];
  const excluded = [];
  for (const target of unique.values()) {
    const texts = target.parts.flatMap(p => p.text && han.test(p.text) ? [p.text] : []);
    if (!texts.some(needsConversion)) continue;
    const reason = texts.some(t => keptText.test(t)) ? 'kept-text'
      : texts.some(t => usedAsData(target, t) || usedAsData(target, t.trim())) ? 'compared-or-key'
      : texts.some(t => ownNeedles(target).some(n => needsConversion(n) && t.includes(n))) ? 'searched'
      : texts.some(t => selectors.some(s => s.includes(t.trim()))) ? 'selector' : null;
    const contract = reason ? null : crossFile(target, texts);
    if (reason) excluded.push({ path: target.path, line: target.line, reason });
    else if (contract) excluded.push({ path: target.path, line: target.line, reason: 'searched-cross-file', needle: contract.needle, searchedIn: contract.path });
    else targets.push(target);
  }
  targets.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.start - b.start);
  return { targets, excluded };
}

// 原始碼切片去掉 ${…}，只把靜態片段交給 OpenCC；引號、跳脫與換行因此原樣保留。
function split(target) {
  const chunks = [];
  let rest = target.source;
  for (const { interpolation } of target.parts.filter(p => p.interpolation)) {
    let at = rest.indexOf(interpolation);
    while (at > 0 && /(?:^|[^\\])(?:\\\\)*\\$/.test(rest.slice(0, at))) at = rest.indexOf(interpolation, at + 1);
    if (at < 0) throw new Error(`插值定位失敗：${target.path}:${target.line}`);
    chunks.push({ convert: rest.slice(0, at) }, { keep: interpolation });
    rest = rest.slice(at + interpolation.length);
  }
  chunks.push({ convert: rest });
  return chunks;
}

function openCC(list) {
  if (!list.length) return new Map();
  const result = spawnSync(process.env.UI_COPY_PYTHON || 'python', [join(here, 'ui-copy-opencc.py')], {
    input: JSON.stringify(list), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60_000,
  });
  if (result.error || result.status !== 0) throw new Error(`OpenCC 批次轉換失敗：${result.error ?? result.stderr.trim()}`);
  const { texts } = JSON.parse(result.stdout);
  if (texts.length !== list.length) throw new Error('OpenCC 回傳筆數不符');
  return new Map(list.map((text, i) => [text, texts[i].replaceAll('手賬', '手帳').replaceAll('賬號', '帳號')]));
}

const nonHan = text => text.replace(/\p{Script=Han}/gu, '');

// 改寫前後的語法樹葉節點必須一一對應，只有指定範圍內的字面值可以不同。
function sameShape(path, before, after, edits) {
  const leaves = text => {
    const file = parse(path, text);
    if (file.parseDiagnostics.length) return null;
    const out = [];
    const visit = node => {
      let children = 0;
      ts.forEachChild(node, child => { children++; visit(child); });
      if (!children) out.push({ kind: node.kind, pos: node.end, text: ts.isJsxText(node) ? node.text : node.text ?? '' });
    };
    visit(file);
    return out;
  };
  const a = leaves(before);
  const b = leaves(after);
  return !!a && !!b && a.length === b.length && a.every((leaf, i) => leaf.kind === b[i].kind
    && (leaf.text === b[i].text || edits.some(e => leaf.pos > e.start && leaf.pos <= e.end)));
}

function main() {
  const { values } = parseArgs({ options: { root: { type: 'string' }, dir: { type: 'string', multiple: true }, check: { type: 'boolean' }, apply: { type: 'boolean' }, confirm: { type: 'string' } } });
  if (values.check && values.apply) throw new Error('--check 與 --apply 不可併用');
  if (values.apply && !values.confirm) throw new Error('--apply 需要 --confirm <乾跑印出的 planHash>');
  const root = realpathSync(values.root ?? join(here, '..'));
  const dirs = (values.dir ?? defaultScope).map(d => d.replaceAll('\\', '/').replace(/\/+$/, ''));
  const { targets, excluded } = collect(root, dirs);
  // 哪個檔案的哪個搜尋字串擋下幾筆，不必逐句看 excluded。
  const crossFileNeedles = excluded.filter(e => e.reason === 'searched-cross-file')
    .reduce((counts, e) => (counts[`${e.searchedIn} ${e.needle}`] = (counts[`${e.searchedIn} ${e.needle}`] ?? 0) + 1, counts), {});
  if (values.check) {
    process.stdout.write(`${JSON.stringify({ mode: 'check', pending: targets.map(t => ({ path: t.path, line: t.line })), excluded: excluded.length, crossFileNeedles }, null, 2)}\n`);
    process.exitCode = targets.length ? 1 : 0;
    return;
  }
  const chunked = targets.map(target => ({ target, chunks: split(target) }));
  const translated = openCC([...new Set(chunked.flatMap(c => c.chunks.flatMap(p => p.convert && han.test(p.convert) ? [p.convert] : [])))]);
  const byPath = new Map();
  for (const { target, chunks } of chunked) {
    const after = chunks.map(p => p.keep ?? translated.get(p.convert) ?? p.convert).join('');
    // 仍會被 --check 列為待處理，必須回報而不是靜默略過。
    if (after === target.source) { excluded.push({ path: target.path, line: target.line, reason: 'opencc-unchanged' }); continue; }
    if (nonHan(after) !== nonHan(target.source)) { excluded.push({ path: target.path, line: target.line, reason: 'non-han-changed' }); continue; }
    if (!byPath.has(target.path)) byPath.set(target.path, []);
    byPath.get(target.path).push({ path: target.path, line: target.line, start: target.start, end: target.end, before: target.source, after });
  }
  const writes = [];
  const edits = [];
  for (const [path, list] of byPath) {
    const before = readFileSync(join(root, path), 'utf8');
    let after = '';
    let at = 0;
    for (const edit of list) {
      if (edit.start < at || before.slice(edit.start, edit.end) !== edit.before) throw new Error(`位置不符或重疊：${path}:${edit.line}`);
      after += before.slice(at, edit.start) + edit.after;
      at = edit.end;
    }
    after += before.slice(at);
    if (!sameShape(path, before, after, list)) {
      excluded.push(...list.map(e => ({ path, line: e.line, reason: 'structure-changed' })));
      continue;
    }
    writes.push([join(root, path), after]);
    edits.push(...list.map(({ line, before, after }) => ({ path, line, before, after })));
  }
  const planHash = createHash('sha256').update(JSON.stringify(edits)).digest('hex').slice(0, 12);
  if (values.apply) {
    if (values.confirm !== planHash) throw new Error(`planHash 不符（目前 ${planHash}），請重新乾跑`);
    for (const [path, content] of writes) writeFileSync(path, content, 'utf8');
  }
  const tally = excluded.reduce((counts, e) => (counts[e.reason] = (counts[e.reason] ?? 0) + 1, counts), {});
  process.stdout.write(`${JSON.stringify({ mode: values.apply ? 'apply' : 'dry-run', planHash, files: writes.length, changes: edits.length, excludedSummary: tally, crossFileNeedles, edits, excluded }, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`UI 文案套用失敗：${error.message}\n`);
  process.exitCode = 2;
}
