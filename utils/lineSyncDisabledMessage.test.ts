// @vitest-environment jsdom
// 總開關關著時按「立即同步對話」：要停下（不動現有綁定保護），並講清楚原因是停用，不是綁定變更。
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {LineSettingsPages} from '../components/settings/LineSettings';
import {saveLineChannel, EMPTY_LINE_CHANNEL} from './lineChannel';
import type {APIConfig, UserProfile} from '../types';

// 故意不 mock ./lineSnapshot：訊息來自真正的同步路徑。
vi.mock('./lineSnapshotSync', () => ({markLineSnapshotDirty:vi.fn()}));

let host: HTMLElement;
let root: Root;
const toast = vi.fn();
const fetchStub = vi.fn(async (input: string) => {
  const path = new URL(input).pathname;
  if (path === '/line-status') return Response.json({ok:true,enabled:false});
  return new Response(null, {status:404});
});

beforeEach(() => {
  localStorage.clear();
  toast.mockClear();
  fetchStub.mockClear();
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
