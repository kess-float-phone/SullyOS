// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ApiPresetPicker from '../components/settings/ApiPresetPicker';

it('opens with all presets, enables typing on request, and resets after selection', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const config = { baseUrl: 'https://example.test/v1', model: 'demo', apiKey: '' };
  const presets = [
    { id: 'a', name: '写作', group: '日常', config },
    { id: 'b', name: '翻译', group: '工作', config },
  ];
  const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());
  const names = () => Array.from(host.querySelectorAll('.api-preset-row'), row => row.textContent);
  try {
    act(() => root.render(createElement(ApiPresetPicker, {
      presets,
      children: (preset, close) => createElement('button', { onClick: close }, preset.name),
    })));
    click('.api-preset-trigger');
    expect(names().sort()).toEqual(['写作', '翻译']);
    expect(host.querySelector('dialog input')).toBeNull();

    click('button[aria-label="分組"]');
    const group = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === '工作')!;
    act(() => group.click());
    expect(names()).toEqual(['翻译']);

    click('.api-preset-search button');
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).toBe(input);
    expect(input.autocomplete).toBe('off');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '写');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(names()).toEqual(['写作']);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, config.baseUrl);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(names()).toEqual([]);
    click('button[aria-label="分組"]');
    act(() => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === '工作')!.click());
    expect(names()).toEqual(['翻译']);
    expect(host.querySelector('dialog input')).toBeNull();
    click('.api-preset-row button');
    expect(host.querySelector('dialog')).toBeNull();
    click('.api-preset-trigger');
    expect(host.querySelector('dialog input')).toBeNull();
    expect(names().sort()).toEqual(['写作', '翻译']);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('只翻譯系統未分組標籤，套用分組後仍以原始值篩選，不改舊分組與名稱', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const config = { baseUrl: 'https://example.test/v1', model: 'demo', apiKey: '' };
  const savedPresets = [{ id: 'legacy', name: '写作', config }, { id: 'grouped', name: '閱讀', group: '日常', config }];
  const render = (presets: typeof savedPresets) => act(() => root.render(createElement(ApiPresetPicker, {
    presets, activePresetId: 'legacy', children: (preset) => createElement('button', null, preset.name),
  })));
  try {
    render(savedPresets);
    expect(host.querySelector('.api-preset-trigger-value')?.textContent).toBe('未分組 · 写作');
    act(() => host.querySelector<HTMLElement>('.api-preset-trigger')!.click());
    act(() => host.querySelector<HTMLElement>('[aria-label="分組"]')!.click());
    const fallback = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === '未分組')!;
    act(() => fallback.click());
    expect(Array.from(host.querySelectorAll('.api-preset-row'), row => row.textContent)).toEqual(['写作']);
    expect(savedPresets[0].group).toBeUndefined();
    act(() => host.querySelector<HTMLElement>('.api-preset-sheet header button')!.click());
    render([{ ...savedPresets[0], group: '未分组' }, savedPresets[1]]);
    expect(host.querySelector('.api-preset-trigger-value')?.textContent).toBe('未分组 · 写作');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
