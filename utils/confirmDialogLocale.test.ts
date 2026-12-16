// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useConfirmDialog } from '../hooks/useConfirmDialog';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const action = vi.fn();
function Demo({ recordName }: {recordName: string}) {
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    async function run() {
        if (!await requestConfirm({ title: '確認範圍？', message: recordName, variant: 'warning' })) return;
        if (!await requestConfirm({ title: '再確認一次', message: '這項操作無法復原。', confirmText: '確定繼續', variant: 'danger' })) return;
        action();
    }
    return React.createElement(React.Fragment, null,
        React.createElement('button', {type:'button',onClick:()=>void run()},'開啟測試'),confirmDialog);
}
const press = async (text: string) => {
    const button = [...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===text);
    expect(button, text).toBeTruthy();
    await act(async()=>{button!.click();});
};
beforeEach(async()=>{
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
    action.mockClear();
    host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);
    await act(async()=>root.render(React.createElement(Demo,{recordName:'假资料原名'})));
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
it('shows the Traditional default without rewriting data; cancel still aborts',async()=>{
    await press('開啟測試');
    expect(host.textContent).toContain('假资料原名');
    await press('取消');
    expect(action).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('再確認一次');
});
it('each confirmation remains independent; only two approved steps execute',async()=>{
    await press('開啟測試');await press('確認');
    expect(host.textContent).toContain('再確認一次');
    expect(action).not.toHaveBeenCalled();
    await press('取消');
    expect(action).not.toHaveBeenCalled();
    await press('開啟測試');await press('確認');await press('確定繼續');
    expect(action).toHaveBeenCalledOnce();
});
