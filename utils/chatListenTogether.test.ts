// @vitest-environment jsdom
// 聊天頁 ＋ 號選單要有「一起聽」入口（Kess 2026-12-16 手機實測：選單裡沒有）。
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatInputArea from '../components/chat/ChatInputArea';

vi.mock('../utils/analytics', () => ({ trackEvent: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function renderInput(patch: Record<string, unknown> = {}) {
  const props = {
    input: '', setInput: vi.fn(), isTyping: false, selectionMode: false,
    showPanel: 'actions', setShowPanel: vi.fn(), onSend: vi.fn(), onGenerate: vi.fn(),
    onDeleteSelected: vi.fn(), selectedCount: 0, emojis: [], onPanelAction: vi.fn(),
    onImageSelect: vi.fn(), isSummarizing: false, onReroll: vi.fn(), canReroll: false,
    ...patch,
  };
  act(() => root.render(React.createElement(ChatInputArea, props as never)));
  return props;
}

function tileByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    b => b.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
}

describe('聊天 ＋ 號選單：一起聽', () => {
  it('選單第一頁有「一起聽」，點了發出 listen-together', () => {
    const props = renderInput();
    const tile = tileByText('一起聽');
    expect(tile).toBeDefined();
    act(() => tile!.click());
    expect(props.onPanelAction).toHaveBeenCalledWith('listen-together');
  });

  it('群聊傳自己的 actionsContent 時不出現內建的一起聽格', () => {
    renderInput({ actionsContent: React.createElement('div', null, '群聊功能格') });
    expect(tileByText('一起聽')).toBeUndefined();
    expect(container.textContent).toContain('群聊功能格');
  });
});
