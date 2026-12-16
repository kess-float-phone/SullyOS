// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CompanionSetupGuide, serviceTitles } from '../components/companion/CompanionSetupGuide';
import { CompanionMicMeter } from '../components/companion/CompanionMicMeter';
import type { ListeningDiagnostics } from './companion/listening';
import { StoryAppearanceButton, StoryTheaterThemeProvider } from '../components/date/story/StoryTheaterTheme';
import type { APIConfig } from '../types';

vi.mock('../context/OSContext', () => ({ useOS: () => ({ theme: {}, characters: [], registerBackHandler: () => () => {} }) }));
vi.mock('../components/companion/CompanionApiTest', () => ({ CompanionApiTest: () => null }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('shows Taiwan service labels while keeping the selected STT IDs', async () => {
  const host = document.createElement('div');
  const root = createRoot(host), save = vi.fn(), navigate = vi.fn(), beforeTest = vi.fn();
  const set = (api: APIConfig) => act(async () => root.render(React.createElement(CompanionSetupGuide, {
    service: 'stt', api, canListen: true, navigate, save, imageMode: 'none', changeImageMode: vi.fn(), beforeTest,
  })));
  const click = async (label: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.startsWith(label));
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  };
  try {
    expect(serviceTitles).toEqual({ dialogue: '對話模型', stt: '語音辨識', video: '影片理解', voice: '角色語音' });
    await set({} as APIConfig);
    await click('瀏覽器語音辨識');
    expect(save).toHaveBeenLastCalledWith({ companionSttProvider: 'browser' });
    await set({ companionSttProvider: 'browser' } as APIConfig);
    await click('沿用語音設定');
    expect(save).toHaveBeenLastCalledWith({ companionSttProvider: 'settings' });
    await click('設定語音辨識');
    expect(navigate).toHaveBeenLastCalledWith('stt', 'browser');
    expect(beforeTest).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it('shows mic help without rewriting the device-supplied name or counts', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const data = { device: '设备原名', rms: 0.1, packets: 12, responses: 1, muted: true, contextState: 'running' } as ListeningDiagnostics;
  try {
    await act(async () => root.render(React.createElement(CompanionMicMeter, { active: true, data })));
    expect(host.textContent).toContain('设备原名');
    expect(host.textContent).toContain('請確認麥克風是否靜音');
    expect(host.textContent).toContain('12 包 · 收到 1 次回應');
    await act(async () => root.render(React.createElement(CompanionMicMeter, { data, active: false })));
    expect(host.textContent).toContain('已停止收音');
  } finally { await act(async () => root.unmount()); }
});

it('opens the real theater appearance overlay and maps the revised label to the same cinema mode', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(StoryTheaterThemeProvider, null,
      React.createElement(StoryAppearanceButton))));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="劇情外觀"]')!.click());
    const dialog = Array.from(document.querySelectorAll('[role="dialog"]')).find(panel => panel.textContent?.includes('劇情放映廳外觀'));
    expect(dialog?.textContent).toContain('不影響私聊或記憶宮殿');
    const cinema = Array.from(dialog!.querySelectorAll('button')).find(button => button.textContent === '劇院風')!;
    await act(async () => cinema.click());
    expect(host.querySelector('.story-decor-cinema')).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
