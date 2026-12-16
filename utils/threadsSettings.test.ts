// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ThreadsSettings} from '../components/settings/ThreadsSettings';
import {disconnectThreads, fetchThreadsAuthorizeUrl, fetchThreadsStatus, pullThreadsNow, publishThreadsPost, saveThreadsSettings, type ThreadsStatus} from './threadsSync';
import {isThreadsFeedVisible} from './threadsChatDraft';

vi.mock('./threadsSync', () => ({
    disconnectThreads: vi.fn(), fetchThreadsStatus: vi.fn(), fetchThreadsAuthorizeUrl: vi.fn(),
    pullThreadsNow: vi.fn(), publishThreadsPost: vi.fn(), saveThreadsSettings: vi.fn(),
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
    it.each([undefined, false])('does not offer publisher authorization when publishing is %s', async publishEnabled => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publishEnabled});
        await render();
        expect(host.textContent).toContain('唯讀模式');
        expect(host.textContent).toContain('需要 Meta 的公開帳號讀取權限');
        expect(host.querySelector('textarea')).toBeNull();
        expect(button('授權發布帳號')).toBeUndefined();
        const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
        expect(toggle.checked).toBe(false);
        act(() => toggle.click());
        expect(isThreadsFeedVisible()).toBe(true);
        expect(publishThreadsPost).not.toHaveBeenCalled();
    });

    it('uses only her OAuth for both own and optional public reads, with a real-click authorize link', async () => {
        vi.mocked(fetchThreadsAuthorizeUrl).mockResolvedValue({authorizeUrl:'https://www.threads.com/oauth/authorize?state=test'});
        await render();
        await click('重新連線');
        expect(fetchThreadsAuthorizeUrl).toHaveBeenLastCalledWith('https://worker.example', 'fixture', 'her', false);
        expect(host.querySelector('a[href*="oauth/authorize"]')?.getAttribute('rel')).toContain('noopener');
        await click('用我的帳號授權讀取公開貼文');
        expect(fetchThreadsAuthorizeUrl).toHaveBeenLastCalledWith('https://worker.example', 'fixture', 'her', true);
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

    it('preserves the existing publisher controls only when deployment allows them', async () => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publishEnabled:true, himUsername:'actual.publisher'});
        await render();
        expect(host.textContent).toContain('@actual.publisher');
        expect(button('授權發布帳號')).toBeTruthy();
        expect(host.querySelector('textarea')?.disabled).toBe(false);
    });

    it('updates auto-sync independently from visibility and refreshes after manual sync', async () => {
        vi.mocked(saveThreadsSettings).mockResolvedValue({autoSyncEnabled:false, publicProfile:status.publicProfile!});
        vi.mocked(pullThreadsNow).mockResolvedValue({pulled:3,inserted:2,fetched:3,saved:3,serverTime:1234});
        await render();
        const auto = host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1];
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
