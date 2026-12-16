// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import UserCameraModePicker from '../components/call/UserCameraModePicker';

it('renders Taiwan camera copy and still routes selections through the same mode IDs', async () => {
  const rootHost = document.createElement('div');
  document.body.append(rootHost);
  const root = createRoot(rootHost);
  const select = vi.fn(), pickImage = vi.fn(), close = vi.fn();
  const render = (hasFakeImage: boolean) => act(async () => root.render(React.createElement(UserCameraModePicker, {
    mode: 'off', hasFakeImage, accentColor: '#ff0000',
    onSelect: select, onChooseFakeImage: pickImage, onRemoveFakeImage: vi.fn(), onClose: close,
  })));
  const button = (label: string) => {
    const matches = Array.from(rootHost.querySelectorAll('button')).filter(node =>
      Array.from(node.querySelectorAll('span')).some(span => span.textContent === label));
    expect(matches).toHaveLength(1);
    return matches[0];
  };
  try {
    await render(false);
    expect(rootHost.textContent).toContain('鏡頭預設關閉');
    for (const label of ['關閉', '裝置情緒辨識', '每輪快照', '靜態畫面']) {
      await act(async () => button(label).click());
    }
    expect(select.mock.calls).toEqual([['off'], ['emotion'], ['snapshot']]);
    expect(pickImage).toHaveBeenCalledTimes(1);
    await render(true);
    expect(rootHost.textContent).toContain('用一張圖片當通話畫面，不會傳給角色');
    await act(async () => button('靜態畫面').click());
    expect(select).toHaveBeenLastCalledWith('fake');
    expect(pickImage).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    rootHost.remove();
  }
});

it('keeps camera privacy messaging on the existing guide and starts without a camera', () => {
  const source = readFileSync(path.resolve(__dirname, '../apps/CallApp.tsx'), 'utf8');
  const guide = readFileSync(path.resolve(__dirname, '../components/call/CallSetupGuide.tsx'), 'utf8');
  expect(source).toContain("useState<UserCameraMode>('off')");
  expect(source).toContain('beginSelectedCall(setupCameraMode)');
  expect(source).toContain('await captureUserCameraEmotionContext()');
  expect(source).toContain('prepareUserCameraSnapshot(messages, userCameraSnapshot)');
  expect(guide).toContain('只套用到這次通話；下次會從關閉鏡頭開始。');
  expect(guide).toContain('情緒辨識只傳情緒文字，不傳鏡頭畫面。');
  expect(guide).toContain('靜態畫面不會傳給角色。');
});
