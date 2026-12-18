// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {LineSettingsPages} from '../components/settings/LineSettings';
import {saveLineChannel, EMPTY_LINE_CHANNEL} from './lineChannel';
import type {APIConfig, UserProfile} from '../types';

vi.mock('./lineConversationMemory', () => ({discardPendingLineMemoryReceipts:vi.fn()}));
vi.mock('./lineSnapshot', () => ({
  migrateLegacyLineMirrors:vi.fn(), syncLineMessages:vi.fn(), uploadCurrentLineSnapshot:vi.fn(),
}));
vi.mock('./lineSnapshotSync', () => ({markLineSnapshotDirty:vi.fn()}));
vi.mock('./lineProvider', () => ({
  resolveLineProvider:vi.fn(), syncLineProvider:vi.fn(), LineProviderSyncError:Error,
}));

let host: HTMLElement;
let root: Root;
let effectiveMs: number;
let legacy: boolean;
let blocked: boolean;
const toast = vi.fn();
const worker = 'https://line-settings.example';
const fetchStub = vi.fn(async (input: string, request?: RequestInit) => {
  const path = new URL(input).pathname;
  if (path === '/line-status') return Response.json({ok:true,enabled:true});
  const proactive = {enabled:true,dailyCap:3,todaySent:0};
  if (path === '/proactive-status') return Response.json({proactive:{...proactive,...(!legacy && {minSpacingMs:effectiveMs})},limits:{minSpacingMs:effectiveMs}});
  if (path === '/proactive-config') {
    const body = JSON.parse(String(request?.body));
    if (!legacy) effectiveMs = body.minSpacingMs;
    return Response.json({proactive:{...proactive,...(!legacy && {minSpacingMs:effectiveMs})}});
  }
  if (path === '/social-suggest') return Response.json({ok:true,postId:'p1',postText:'今天的貓',draft:'這隻貓好像妳',reason:'很可愛',dryRun:true});
  if (path === '/proactive-run') return Response.json(blocked
    ? {ok:true,sent:false,decision:'skip',reason:'quiet_hours_taipei'}
    : {ok:true,sent:true,decision:'send',draft:'LINE 測試訊息'});
  throw new Error('Unexpected test fetch');
});

beforeEach(() => {
  localStorage.clear();
  toast.mockClear();
  fetchStub.mockClear();
  legacy = blocked = false;
  effectiveMs = 3600000;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',fetchStub);
  saveLineChannel({...EMPTY_LINE_CHANNEL,workerUrl:worker,token:'fixture',characterId:'c1'});
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(React.createElement(LineSettingsPages,{
    onClose:vi.fn(),addToast:toast,characters:[],userProfile:{} as UserProfile,apiConfig:{} as APIConfig,
  })));
}

function button(scope: Element, label: string) {
  const found = Array.from(scope.querySelectorAll('button')).find(x => x.getAttribute('aria-label') === label || x.textContent?.trim() === label);
  expect(found,label).toBeTruthy();
  return found!;
}

async function click(scope: Element, label: string) {
  await act(async () => button(scope,label).click());
}

function spacingControls() {
  return host.querySelector('[role="group"][aria-label="每則最短發送間隔"]')!;
}
const calls = (path:string) => fetchStub.mock.calls.filter(([url]) => new URL(url).pathname === path);

it('steps by half an hour, shows the effective value only after saving, and respects the minimum', async () => {
  await render();
  const group = spacingControls();
  const input = group.querySelector('input')!;
  expect(Number(input.min)).toBe(0.5);
  expect(Number(input.max)).toBe(24);
  expect(Number(input.step)).toBe(0.5);
  expect(input.value).toBe('1');
  expect(button(group,'儲存').disabled).toBe(true);
  await click(group,'發送間隔減半小時');
  expect(input.value).toBe('0.5');
  expect(button(group,'發送間隔減半小時').disabled).toBe(true);
  expect(host.textContent).toContain('每則至少間隔：1 小時');
  expect(calls('/proactive-config')).toHaveLength(0);
  await click(group,'儲存');
  expect(calls('/proactive-config')).toHaveLength(1);
  expect(JSON.parse(String(calls('/proactive-config')[0][1]?.body))).toEqual({minSpacingMs:1800000});
  expect(host.textContent).toContain('每則至少間隔：0.5 小時');
  expect(toast).toHaveBeenCalledWith('發送間隔已改成 0.5 小時','success');
});

it('does not claim a successful write if an old Worker silently ignores the new field', async () => {
  legacy = true;
  await render();
  await click(spacingControls(),'發送間隔加半小時');
  await click(spacingControls(),'儲存');
  expect(host.textContent).toContain('每則至少間隔：1 小時');
  expect(toast).toHaveBeenCalledWith('發送間隔未變更，請更新 LINE Worker 後再試','error');
});

it('sends an explicit manual test request and distinguishes sent from blocked by quiet hours', async () => {
  await render();
  expect(host.textContent).toContain('會真的傳一則 LINE 訊息（測試用）');
  await click(host,'立即測試');
  expect(JSON.parse(String(calls('/proactive-run')[0][1]?.body))).toEqual({force:true});
  expect(host.textContent).toContain('已發送到 LINE：LINE 測試訊息');
  toast.mockClear();
  blocked = true;
  await click(host,'立即測試');
  expect(host.textContent).toContain('現在是安靜時段，他不會發');
  expect(toast).not.toHaveBeenCalledWith('已發送到 LINE','success');
});

it('生活與感知：試跑社群建議只打 /social-suggest，顯示草稿且不送出', async () => {
  await render();
  const section = host.querySelector('section[aria-label="生活與感知"]')!;
  expect(section).toBeTruthy();
  await click(section,'試跑社群建議（不會送出）');
  expect(calls('/social-suggest')).toHaveLength(1);
  expect(calls('/social-share')).toHaveLength(0);
  expect(section.textContent).toContain('挑中的貼文：今天的貓');
  expect(section.textContent).toContain('LINE 草稿（沒有送出）：這隻貓好像妳');
  expect(toast).toHaveBeenCalledWith('試跑完成，草稿沒有送出','success');
});
