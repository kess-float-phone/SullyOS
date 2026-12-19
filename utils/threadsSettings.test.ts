// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ThreadsSettings} from '../components/settings/ThreadsSettings';
import {disconnectThreads, fetchThreadsAuthorizeUrl, fetchThreadsStatus, pullThreadsNow, saveThreadsSettings, type ThreadsStatus} from './threadsSync';
import {isThreadsFeedVisible} from './threadsChatDraft';

vi.mock('./threadsSync', () => ({
    disconnectThreads: vi.fn(), fetchThreadsStatus: vi.fn(), fetchThreadsAuthorizeUrl: vi.fn(),
    pullThreadsNow: vi.fn(), saveThreadsSettings: vi.fn(),
}));
const status: ThreadsStatus = {enabled:true,
    tokens:{her:{configured:true,status:'valid',expiresAt:null}, him:{configured:false,status:'missing',expiresAt:null}},
    lastPullAt:0, lastPullError:null, herUsername:'reader', autoSyncEnabled:true,
    publicProfile:{username:'public.writer',status:'permission_required'}};
let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
async function click(label: string) {
    expect(button(label), label).toBeTruthy();
    await act(async () => { button(label)!.click(); });
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(fetchThreadsStatus).mockResolvedValue(status);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});
async function render() {
    await act(async () => {
        root.render(React.createElement(ThreadsSettings, {workerUrl:'https://worker.example', workerToken:'fixture'}));
    });
}

describe('Threads in-app settings', () => {
    it.each([undefined, false, true])('never offers publisher authorization or posting, even with legacy publishEnabled=%s', async publishEnabled => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publishEnabled} as ThreadsStatus);
        await render();
        expect(host.textContent).toContain('外部唯讀');
        expect(host.textContent).toContain('不會在 Threads 發文、留言或按讚');
        expect(host.textContent).toContain('Meta 審查通過才能用，目前未申請。');
        expect(host.querySelector('textarea')).toBeNull();
        expect(button('授權發布帳號')).toBeUndefined();
        expect(button('公開發布')).toBeUndefined();
        const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
        expect(toggle.checked).toBe(false);
        act(() => toggle.click());
        expect(isThreadsFeedVisible()).toBe(true);
    });

    it('only exposes own-account OAuth and disables public discovery even with a legacy username', async () => {
        vi.mocked(fetchThreadsAuthorizeUrl).mockResolvedValue({authorizeUrl:'https://www.threads.com/oauth/authorize?state=test'});
        await render();
        await click('重新連線');
        expect(fetchThreadsAuthorizeUrl).toHaveBeenLastCalledWith('https://worker.example', 'fixture', 'her', false);
        expect(host.querySelector('a[href*="oauth/authorize"]')?.getAttribute('rel')).toContain('noopener');
        const field = host.querySelector<HTMLInputElement>('input[aria-describedby="threads-public-review-note"]')!;
        expect(field.disabled).toBe(true);
        expect(field.value).toBe('public.writer');
        expect(host.textContent).toContain('請更新 Worker 以停止同步');
        expect(button('儲存帳號')).toBeUndefined();
        expect(button('用我的帳號授權讀取公開貼文')).toBeUndefined();
        expect(fetchThreadsAuthorizeUrl).toHaveBeenCalledOnce();
        expect(saveThreadsSettings).not.toHaveBeenCalled();
        const controls = host.querySelector('.ff-threads-connection-actions')!;
        expect([...controls.querySelectorAll('button')].map(button => button.textContent)).toEqual(['重新連線','重新檢查','斷開連線']);
    });

    it('keeps a preserved old handle disabled without warning once the upgraded Worker confirms it cannot sync', async () => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publicProfile:{username:'public.writer',status:'disabled'}});
        await render();
        expect(host.querySelector<HTMLInputElement>('input[aria-describedby="threads-public-review-note"]')?.disabled).toBe(true);
        expect(host.textContent).not.toContain('請更新 Worker 以停止同步');
    });

    it('only disconnects after confirmation; leaves Meta revocation as a separate action', async () => {
        vi.mocked(disconnectThreads).mockResolvedValue(undefined);
        await render();
        await click('斷開連線');
        expect(disconnectThreads).not.toHaveBeenCalled();
        await click('取消');
        expect(disconnectThreads).not.toHaveBeenCalled();
        await click('斷開連線');
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, tokens:{...status.tokens, her:{configured:false,status:'missing',expiresAt:null}}, herUsername:null});
        await click('確認斷開連線');
        expect(disconnectThreads).toHaveBeenCalledOnce();
        expect(disconnectThreads).toHaveBeenCalledWith('https://worker.example','fixture','her');
        expect(host.textContent).toContain('尚未連線');
        expect(host.querySelector('a[href*="/settings/website_permissions"]')).toBeTruthy();
    });

    it('keeps only disconnect cleanup for a legacy publisher connection, even if legacy status claims publishing', async () => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({
            ...status, publishEnabled:true, himUsername:'actual.publisher',
            tokens:{...status.tokens, him:{configured:true,status:'valid',expiresAt:null}},
        } as ThreadsStatus);
        vi.mocked(disconnectThreads).mockResolvedValue(undefined);
        await render();
        expect(host.textContent).toContain('舊的發布帳號連線');
        expect(button('授權發布帳號')).toBeUndefined();
        expect(button('公開發布')).toBeUndefined();
        expect(host.querySelector('textarea')).toBeNull();
        const disconnectButtons = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '斷開連線');
        expect(disconnectButtons).toHaveLength(2);
        await act(async () => { disconnectButtons[1].click(); });
        vi.mocked(fetchThreadsStatus).mockResolvedValue(status);
        await click('確認斷開連線');
        expect(disconnectThreads).toHaveBeenCalledWith('https://worker.example','fixture','him');
        expect(host.textContent).not.toContain('舊的發布帳號連線');
    });

    it('updates auto-sync independently from visibility and refreshes after manual sync', async () => {
        vi.mocked(saveThreadsSettings).mockResolvedValue({autoSyncEnabled:false, publicProfile:status.publicProfile!});
        vi.mocked(pullThreadsNow).mockResolvedValue({pulled:3,inserted:2,fetched:3,saved:3,serverTime:1234});
        await render();
        const toggles = host.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
        expect(toggles[0].closest('label')).not.toBe(toggles[1].closest('label'));
        const auto = toggles[1];
        await act(async () => { auto.click(); });
        expect(saveThreadsSettings).toHaveBeenCalledOnce();
        expect(saveThreadsSettings).toHaveBeenCalledWith('https://worker.example','fixture',{autoSyncEnabled:false});
        expect(auto.checked).toBe(false);
        expect(isThreadsFeedVisible()).toBe(false);
        await click('立即同步');
        expect(pullThreadsNow).toHaveBeenCalledOnce();
        expect(host.textContent).toContain('已同步 2 則新貼文');
    });
});
