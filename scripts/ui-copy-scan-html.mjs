#!/usr/bin/env node
// 唯讀的 HTML 文案候選掃描：只讀下列明列檔案，JSON 輸出到 stdout。
// jsdom 不設定 runScripts／resources，不執行頁內腳本、不載入資源；沒有寫回模式，也不是 CI 門檻。
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { JSDOM, VirtualConsole } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const han = /\p{Script=Han}/u;
const excluded = [
  ['memory', /[記记](?:[憶忆得住下])|memory/i],
  ['attribution-or-legal', /原作者|版權|版权|©|copyright/i],
];

const section = (id, extra) => [
  [`#${id} > .item-head h2`, 1],
  [`#${id} > .item-head .sub`, 1],
  ...extra.map(([selector, count]) => [`#${id}${selector}`, count]),
];

// whole：整頁可見文字。blocks：[選擇器, 預期筆數]，筆數不符代表頁面已改，必須人工複核。
const allowlist = [
  { path: 'index.html', whole: true },
  { path: 'public/recover.html', whole: true },
  {
    path: 'public/changelogs/2026-12-17-fork.html',
    blocks: [
      ['header.page > h1', 1],
      ['.overview > h4', 1],
      ['.overview > ol > li', 7],
      ...section('fork-zhtw', [[' > p', 1], [' > ul.clean > li', 3]]),
      // 第 1、2 條是記憶描述，只收第 3 條。
      ...section('fork-line', [[' > p', 1], [' > ul.clean > li:nth-child(3)', 1], [' > .note > .label', 1], [' > .note > p', 1]]),
      ...section('fork-threads', [[' > p', 1], [' > ul.clean > li', 3]]),
      // 第 2 段描述跨頻道近況同步，不收。
      ...section('fork-instant', [[' > p:nth-of-type(1)', 1]]),
      ...section('fork-byok', [[' > p', 1], [' > ul.clean > li', 4]]),
      // 清單混有角色記事描述，整份不收。
      ...section('fork-engines', []),
      ...section('fork-music', [[' > p', 1], [' > ul.clean > li', 3]]),
    ],
  },
];

function scanFile(root, { path, whole, blocks }, candidates, skipped) {
  const full = join(root, path);
  if (realpathSync(full) !== full) throw new Error(`明列檔案不可是符號連結：${path}`);
  const raw = readFileSync(full, 'utf8');
  const bom = raw.startsWith('\uFEFF') ? 1 : 0;

  // 解析用 LF 且無 BOM 的副本，再把位置換算回原檔的 UTF-16 索引。
  const text = raw.slice(bom).replace(/\r\n?/g, '\n');
  const parsedStarts = [0, ...[...text.matchAll(/\n/g)].map(m => m.index + 1)];
  const rawStarts = [bom, ...[...raw.matchAll(/\r\n?|\n/g)].map(m => m.index + m[0].length)];
  const position = offset => {
    let line = parsedStarts.length - 1;
    while (parsedStarts[line] > offset) line--;
    const column = offset - parsedStarts[line];
    return { line: line + 1, column: column + 1, offset: rawStarts[line] + column };
  };

  const dom = new JSDOM(text, { includeNodeLocations: true, virtualConsole: new VirtualConsole() });
  const { document, NodeFilter } = dom.window;
  const seen = new Set();

  const add = (node, kind, value, location) => {
    if (!han.test(value)) return;
    if (!location) throw new Error(`無法定位文案：${path}（${kind}）`);
    const from = position(location.startOffset);
    const to = position(location.endOffset);
    const at = { path, line: from.line, column: from.column, start: from.offset, end: to.offset };
    const hit = excluded.find(([, pattern]) => pattern.test(node.textContent) || pattern.test(value));
    if (hit) skipped.push({ ...at, reason: hit[0] });
    else candidates.push({ ...at, kind, source: raw.slice(at.start, at.end), original: value.replace(/\s+/g, ' ').trim() });
  };

  const hidden = element => element.closest('script, style, template, textarea, [hidden], [aria-hidden="true"]');

  const collect = (element, block) => {
    if (hidden(element)) return;
    // 排除規則看整個明列段落，避免只漏掉段落中的部分子節點。
    const context = block ?? null;
    const blocked = context && excluded.find(([, pattern]) => pattern.test(context.textContent));
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (seen.has(node) || hidden(node.parentElement)) continue;
      seen.add(node);
      const kind = node.parentElement.closest('noscript') ? 'html:noscript' : 'html:text';
      add(blocked ? context : node, kind, node.data, dom.nodeLocation(node));
    }
    for (const labelled of [element, ...element.querySelectorAll('[aria-label]')]) {
      if (!labelled.hasAttribute('aria-label') || seen.has(labelled) || hidden(labelled)) continue;
      seen.add(labelled);
      add(context ?? labelled, 'html:attr:aria-label', labelled.getAttribute('aria-label'), dom.nodeLocation(labelled)?.attrs?.['aria-label']);
    }
  };

  const title = document.querySelector('head > title')?.firstChild;
  if (title) add(title, 'html:title', title.data, dom.nodeLocation(title));

  if (whole) collect(document.body);
  else {
    for (const [selector, count] of blocks) {
      const found = document.querySelectorAll(selector);
      if (found.length !== count) throw new Error(`allowlist 需人工複核：${path} 的 ${selector} 預期 ${count} 筆，實得 ${found.length} 筆`);
      for (const element of found) collect(element, element);
    }
  }
  dom.window.close();
}

function convert(candidates) {
  const list = [...new Set(candidates.map(c => c.original))];
  const result = spawnSync(process.env.UI_COPY_PYTHON || 'python', [join(here, 'ui-copy-opencc.py')], {
    input: JSON.stringify(list), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60_000,
  });
  if (result.error || result.status !== 0) throw new Error(`OpenCC 批次轉換失敗：${result.error ?? result.stderr.trim()}`);
  const { texts, ...converter } = JSON.parse(result.stdout);
  if (texts.length !== list.length || texts.some(text => typeof text !== 'string')) throw new Error('OpenCC 回傳筆數或格式不符');
  const translated = new Map(list.map((text, i) => [text, texts[i]]));
  for (const candidate of candidates) {
    candidate.opencc = translated.get(candidate.original);
    candidate.suggested = candidate.opencc.replaceAll('手賬', '手帳').replaceAll('賬號', '帳號');
    candidate.changed = candidate.original !== candidate.suggested;
  }
  return converter;
}

function main() {
  const { values } = parseArgs({ options: { root: { type: 'string' } } });
  const root = realpathSync(values.root ?? join(here, '..'));
  const candidates = [];
  const skippedNodes = [];
  for (const entry of allowlist) scanFile(root, entry, candidates, skippedNodes);
  const converter = convert(candidates);
  const summary = { candidates: candidates.length, changed: candidates.filter(c => c.changed).length, skippedNodes: skippedNodes.length };
  const scannedFiles = allowlist.map(entry => entry.path);
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, root, mode: 'dry-run', converter, summary, scannedFiles, candidates, skippedNodes }, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`HTML 文案掃描失敗：${error.message}\n`);
  process.exitCode = 2;
}
