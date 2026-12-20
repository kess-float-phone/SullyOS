// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Live2DTouchCalibrationPanel } from '../components/call/Live2DTouchCalibration';

vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));

type PanelProps = React.ComponentProps<typeof Live2DTouchCalibrationPanel>;

let root: Root | undefined;

/** 渲染真正的校準面板；只合成它讀取的 calibration 狀態，不載入模型。 */
async function renderPanel(overrides: Record<string, unknown> = {}) {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const calibration = {
    mode: 'pick', setMode: vi.fn(), drawPart: 'hair', setDrawPart: vi.fn(),
    colorsVisible: true, setColorsVisible: vi.fn(), canvasProps: { showTouchOverlay: true },
    regions: [], removeRegion: vi.fn(), probe: undefined,
    elements: [], byId: new Map(), selectedId: '', selectElement: vi.fn(), setPart: vi.fn(),
    groupCandidates: [], groups: [], setParts: vi.fn(), setPreviewIds: vi.fn(),
    classified: false, classify: vi.fn(), busy: false, report: '',
    ...overrides,
  } as unknown as PanelProps['calibration'];
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Live2DTouchCalibrationPanel, { calibration })));
  return host;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

it('部位選項顯示台灣繁體，option.value 與順序不變', async () => {
  const host = await renderPanel({ mode: 'draw' });
  const options = host.querySelectorAll<HTMLOptionElement>('select[aria-label="要圈的部位"] option');

  expect(Array.from(options, option => [option.value, option.textContent])).toEqual([
    ['hair', '頭髮'],
    ['head', '頭頂'],
    ['face', '臉'],
    ['shoulder', '肩膀'],
    ['arm', '手臂'],
    ['hand', '手'],
    ['chest', '胸口'],
    ['waist', '腰部'],
    ['body', '身體'],
    ['other', '其他（角色身邊）'],
  ]);
});

it.each([
  ['沒有 part：head 區域', { zone: 'head' }, '頭髮'],
  ['沒有 part：face 區域', { zone: 'face' }, '臉頰'],
  ['沒有 part：hand 區域', { zone: 'hand' }, '手'],
  ['沒有 part：body 區域', { zone: 'body' }, '肩膀'],
  ['沒有 part：other 區域', { zone: 'other' }, '其他（角色身邊）'],
  ['有 part：hair', { zone: 'head', part: 'hair' }, '頭髮'],
  ['舊資料的未知 part', { zone: 'face', part: 'legacy-part' }, '臉頰'],
  ['part 是繼承屬性名稱', { zone: 'face', part: 'constructor' }, '臉頰'],
  ['zone 和 part 都無法辨識', { zone: 'constructor', part: 'legacy-part' }, '未辨識部位'],
])('試點結果顯示台灣繁體（%s）', async (_name, hit, label) => {
  const host = await renderPanel({ probe: { ...hit, source: 'live2d-mesh', rawAreas: [] } });

  expect(host.querySelector('[role="status"]')?.textContent).toBe(`試點結果 · ${label}`);
});

it('色塊圖例顯示台灣繁體，區域順序不變', async () => {
  const host = await renderPanel();
  const legend = host.querySelectorAll('[aria-label="色塊對應部位"] > span');

  expect(Array.from(legend, item => item.textContent)).toEqual(['頭部', '臉', '手臂和手', '身體', '其他']);
});

it('模型原始分組名照原樣顯示，不做繁簡轉換', async () => {
  const host = await renderPanel({
    groupCandidates: [{ id: 'ArtMesh1', name: '头发', kind: 'drawable' }],
    groups: [{ label: '头发', elementIds: ['ArtMesh1'], part: 'hair' }],
    classified: true,
  });

  expect(host.querySelector('.live2d-calibration__group-row label span')?.textContent).toBe('头发');
  expect(host.querySelector('input[aria-label="選擇分組 头发"]')).not.toBeNull();
});
