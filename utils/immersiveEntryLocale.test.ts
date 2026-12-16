// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import DateEntryScreen from '../components/date/DateEntryScreen';
import { CompanionCameraSource } from '../components/companion/CompanionCameraSource';
import type { CharacterProfile } from '../types';

vi.mock('../utils/blobRef', () => ({ useBlobRefUrl: () => '' }));
vi.mock('../hooks/useLocalBackHandler', () => ({ useLocalBackHandler: () => {} }));
vi.mock('../components/date/DateSettings', () => ({ default: () => null }));
vi.mock('../components/date/DateExperiencePicker', () => ({ default: () => null }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('shows Taiwan labels without changing the selected opening or the role name', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host), onConfirm = vi.fn().mockRejectedValueOnce(new Error('synthetic'));
  try {
    const noop = () => {};
    await act(async () => root.render(React.createElement(DateEntryScreen, {
      char: { name: '角色名称' } as CharacterProfile, experience: {}, onExperienceChange: noop,
      onSaveDefault: noop, onBack: noop, onReset: noop, onConfirm,
    })));
    expect(host.querySelector('h1')?.textContent).toBe('見面');
    expect(host.querySelector('h2')?.textContent).toBe('角色名称');
    expect(host.querySelector('[aria-label="靠近 TA"]')?.getAttribute('aria-checked')).toBe('true');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="讓 TA 靠近"]')!.click());
    const enter = host.querySelector<HTMLButtonElement>('[aria-label="確認進入見面"]')!;
    await act(async () => enter.click());
    expect(onConfirm).toHaveBeenCalledWith('invite');
    expect(host.textContent).toContain('進入失敗，請再試一次');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="直接見面"]')!.click());
    await act(async () => enter.click());
    expect(onConfirm).toHaveBeenLastCalledWith('direct');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it('lists the same video device IDs and excludes audio devices', async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: vi.fn().mockResolvedValue([
      { kind: 'videoinput', deviceId: 'opaque-vts', label: '' },
      { kind: 'audioinput', deviceId: 'opaque-mic', label: 'Audio device' },
    ]),
  }});
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host), change = vi.fn();
  try {
    await act(async () => root.render(React.createElement(CompanionCameraSource, { selected: '', active: false, change })));
    const picker = host.querySelector<HTMLElement>('[data-choice-label="鏡頭來源"]')!;
    expect(picker).not.toBeNull();
    expect(picker.textContent).toContain('自動選擇（手機優先使用後鏡頭）');
    const options = host.querySelector<HTMLElement>('[role="radiogroup"][aria-label="鏡頭來源"]')!;
    expect(options.textContent).toContain('鏡頭 1（尚未取得名稱）');
    expect(options.querySelector('[value="opaque-mic"]')).toBeNull();
    await act(async () => options.querySelector<HTMLInputElement>('[value="opaque-vts"]')!.click());
    expect(change).toHaveBeenCalledWith('opaque-vts');
  } finally {
    await act(async () => root.unmount()); host.remove();
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});
