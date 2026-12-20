// @vitest-environment jsdom
// LINE 總開關：Worker 確認後才切換；另外，總開關關著時按「立即同步對話」：要停下（不動現有綁定保護），並講清楚原因是停用，不是綁定變更。
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {LineSettingsPages} from '../components/settings/LineSettings';
import {loadLineChannel, saveLineChannel, EMPTY_LINE_CHANNEL} from './lineChannel';
import type {APIConfig, UserProfile} from '../types';

// 故意不 mock ./lineSnapshot：訊息來自真正的同步路徑。
vi.mock('./lineSnapshotSync', () => ({markLineSnapshotDirty:vi.fn()}));

let host: HTMLElement;
let root: Root;
const toast = vi.fn();
// null：連不上 Worker
let adminStatus: number | null = 200;
const fetchStub = vi.fn(async (input: string, _init?: RequestInit) => {
  const path = new URL(input).pathname;
  if (path === '/line-status') return Response.json({ok:true,enabled:false});
  if (path === '/line-admin') {
    if (adminStatus === null) throw new TypeError('Failed to fetch');
    return Response.json({}, {status:adminStatus});
  }
  return new Response(null, {status:404});
});

beforeEach(() => {
  localStorage.clear();
  toast.mockClear();
  fetchStub.mockClear();
  adminStatus = 200;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',fetchStub);
  saveLineChannel({...EMPTY_LINE_CHANNEL,workerUrl:'https://line-settings.example',token:'fixture',characterId:'c1',enabled:false});
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('says LINE is switched off, without claiming the binding changed or calling /line-sync', async () => {
  await act(async () => root.render(React.createElement(LineSettingsPages,{
    onClose:vi.fn(),addToast:toast,characters:[],userProfile:{} as UserProfile,apiConfig:{} as APIConfig,
  })));
  const button = Array.from(host.querySelectorAll('button')).find(x => x.textContent?.trim() === '立即同步對話')!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());

  expect(fetchStub.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/line-sync'))).toHaveLength(0);
  const [message, type] = toast.mock.calls[0];
  expect(type).toBe('error');
  expect(message).toContain('停用');
  expect(message).not.toContain('綁定已變更');
});

const flipSwitch = async () => {
  await act(async () => root.render(React.createElement(LineSettingsPages,{
    onClose:vi.fn(),addToast:toast,characters:[],userProfile:{} as UserProfile,apiConfig:{} as APIConfig,
  })));
  const toggle = host.querySelector<HTMLElement>('[aria-label="LINE 總開關"]')!;
  expect(toggle).toBeTruthy();
  await act(async () => toggle.click());
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());
};

it.each([null, 500, 401])('停用時 Worker 沒確認（%s）：開關保持開啟，不說已停用', async status => {
  saveLineChannel({...loadLineChannel(),enabled:true});
  adminStatus = status;
  await flipSwitch();
  expect(loadLineChannel().enabled).toBe(true);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast.mock.calls[0][0]).toContain('他可能還會回覆');
  expect(toast.mock.calls[0][1]).toBe('error');
});

it.each([false, true])('Worker 確認後才切換本機開關（原本 %s）', async enabled => {
  saveLineChannel({...loadLineChannel(),enabled});
  await flipSwitch();
  const call = fetchStub.mock.calls.find(([url]) => new URL(url).pathname === '/line-admin')!;
  expect(JSON.parse(String(call[1]?.body))).toEqual({enabled:!enabled});
  expect(loadLineChannel().enabled).toBe(!enabled);
  expect(toast.mock.calls[0][0]).toContain(enabled ? 'LINE 已停用' : 'LINE 已開啟');
});
