import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../scripts/ui-copy-scan-html.mjs', import.meta.url));
const forkPath = 'public/changelogs/2026-12-17-fork.html';

const items = n => Array.from({ length: n }, (_, i) => `<li>项目${i}</li>`).join('');
const part = (id, body = '') => `<section id="${id}"><div class="item-head"><h2>标题</h2><div class="sub">副标题</div></div>${body}</section>`;
const list = n => `<ul class="clean">${items(n)}</ul>`;

const fork = `<html><head><title>更新说明</title></head><body>
<header class="page"><h1>二改更新</h1><p>原作者的署名段落</p></header>
<div class="overview"><h4>概览</h4><ol>${items(7)}</ol></div>
${part('fork-zhtw', `<p>默认账号</p>${list(3)}`)}
${part('fork-line', `<p>接入说明</p><ul class="clean"><li>记忆桥接</li><li>记忆管理</li><li>主动消息</li></ul><div class="note"><div class="label">准备</div><p>部署说明</p></div>`)}
${part('fork-threads', `<p>只读</p>${list(3)}`)}
${part('fork-instant', '<p>对账补齐</p><p>近况同步段落</p>')}
${part('fork-byok', `<p>金钥</p>${list(4)}`)}
${part('fork-engines', '<ul class="clean"><li>角色日记</li></ul>')}
${part('fork-music', `<p>他记得这首歌</p>${list(3)}`)}
<footer class="page">页尾署名</footer></body></html>`;

const index = '\uFEFF<!DOCTYPE html>\r\n<html><head><meta name="application-name" content="不收的中繼資料"><title>糯米机</title>\r\n<style>.a::after{content:"样式文字"}</style></head>\r\n<body><!-- 注释 --><p>😀 默认&amp;账号</p>\r\n<button aria-label="打开手账">x</button><div hidden>隐藏文字</div><div aria-hidden="true">装饰文字</div>\r\n<template>模板文字</template><textarea>用户原文</textarea><p>记忆宫殿</p>\r\n<script>document.body.append("脚本产生的文字")</script><script src="https://example.invalid/x.js"></script></body></html>';

const recover = '<html><head><title>启动修复</title></head><body><noscript>请启用脚本</noscript></body></html>';

function fixture(t, overrides = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sully-ui-copy-html-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = { 'index.html': index, 'public/recover.html': recover, [forkPath]: fork, ...overrides };
  for (const [relative, source] of Object.entries(files)) {
    const path = join(root, relative);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, source, 'utf8');
  }
  return root;
}

const run = root => spawnSync(process.execPath, [cli, '--root', root], { encoding: 'utf8', timeout: 90_000 });

test('只收明列內容，保留原檔位置，不執行腳本也不改 HTML', (t) => {
  const root = fixture(t);
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.converter.config, 's2twp.json');

  const of = path => report.candidates.filter(c => c.path === path);
  assert.deepEqual(of('index.html').map(c => [c.kind, c.original]), [
    ['html:title', '糯米机'], ['html:text', '😀 默认&账号'], ['html:attr:aria-label', '打开手账'],
  ]);
  assert.deepEqual(of('public/recover.html').map(c => c.kind), ['html:title', 'html:noscript']);

  const [, paragraph, label] = of('index.html');
  assert.equal(paragraph.line, 4);
  assert.equal(paragraph.source, '😀 默认&amp;账号');
  assert.equal(paragraph.suggested, '😀 預設&帳號');
  assert.equal(label.line, 5);
  assert.equal(label.source, 'aria-label="打开手账"');
  for (const c of of('index.html')) assert.equal(index.slice(c.start, c.end), c.source);

  const forkText = of(forkPath).map(c => c.original).join('|');
  for (const wanted of ['更新说明', '默认账号', '主动消息', '部署说明', '对账补齐']) assert.ok(forkText.includes(wanted), wanted);
  assert.doesNotMatch(forkText, /原作者|页尾|记忆|记得|近况|日记/);
  assert.deepEqual(report.skippedNodes.map(n => n.reason), ['memory', 'memory']);
  assert.ok(report.skippedNodes.every(n => !('source' in n) && !('original' in n)));

  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), index);
  assert.equal(readFileSync(join(root, forkPath), 'utf8'), fork);
});

test('明列段落筆數改變就停止，不輸出部分報告', (t) => {
  const changed = fork.replace('<ol>', '<ol><li>新增项目</li>');
  const result = run(fixture(t, { [forkPath]: changed }));
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /人工複核/);
});
