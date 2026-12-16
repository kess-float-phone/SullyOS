// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import BackupProgressDialog from '../components/settings/BackupProgressDialog';

it.each([
    '正在打包图片和附件 · 总进度约 25%\n当前部分：合成角色\n当前文件：自定義文件.zip\n已读 25 条',
    '正在打包圖片和附件 · 總進度約 25%\n目前部分：合成角色\n目前檔案：自定義文件.zip\n已讀 25 則',
])('保留舊備份工作回報的欄位解析，不翻譯檔名或角色資料', message => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    const onCancel = vi.fn();
    try {
        act(() => root.render(createElement(BackupProgressDialog, {
            startedAt: performance.now(), message, progress: 25.9, onCancel,
        })));
        expect(host.querySelector('h2')?.textContent).toBe('正在打包圖片和附件');
        expect(host.textContent).toContain('合成角色');
        expect(host.textContent).toContain('自定義文件.zip');
        expect(host.textContent).toContain('已讀 25 則');
        const meter = host.querySelector('[role="progressbar"]')!;
        expect(meter.getAttribute('aria-label')).toBe('備份總進度');
        expect(meter.getAttribute('aria-valuenow')).toBe('25');
        act(() => host.querySelector('button')!.click());
        expect(onCancel).toHaveBeenCalledOnce();
    } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});
