// @vitest-environment jsdom
import React, { act } from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ThreadsSettings} from '../components/settings/ThreadsSettings';
import {fetchThreadsStatus, getLocalThreadsPosts, publishThreadsPost} from './threadsSync';
import {isThreadsFeedVisible} from './threadsChatDraft';

vi.mock('./threadsSync', () => ({
    fetchThreadsStatus: vi.fn(), fetchThreadsAuthorizeUrl: vi.fn(), pullThreadsNow: vi.fn(),
    publishThreadsPost: vi.fn(), syncThreadsFromWorker: vi.fn(), getLocalThreadsPosts: vi.fn(),
}));
vi.mock('../worker/line/src/threads', () => ({THREADS_MAX_CHARS:500}));
const status = {enabled:true, tokens:{her:{status:'valid'}, him:{status:'missing'}},
    lastPullAt:0, lastPublishAt:0, lastPullError:null, herUsername:'reader'};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(getLocalThreadsPosts).mockResolvedValue([]);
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

describe('Threads frontend defaults to read-only', () => {
    it.each([undefined, false])('hides publishing and blocks publisher OAuth when publishEnabled=%s', async publishEnabled => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publishEnabled});
        await render();
        expect(host.textContent).toContain('唯讀模式');
        expect(host.querySelector('textarea')).toBeNull();
        const oauth = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '授權');
        expect(oauth.map(b => b.disabled)).toEqual([false, true]);
        expect(publishThreadsPost).not.toHaveBeenCalled();
        const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
        expect(toggle.checked).toBe(false);
        act(() => toggle.click());
        expect(isThreadsFeedVisible()).toBe(true);
    });

    it('uses the verified publisher name only when allowed', async () => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, enabled:false,
            publishEnabled:true, himUsername:'actual.publisher'});
        await render();
        expect(host.textContent).toContain('@actual.publisher');
        expect(host.querySelector('textarea')?.disabled).toBe(false);
        expect(publishThreadsPost).not.toHaveBeenCalled();
    });

    it('does not allow composing for an unresolved publishing account', async () => {
        vi.mocked(fetchThreadsStatus).mockResolvedValue({...status, publishEnabled:true, himUsername:null});
        await render();
        expect(host.querySelector('textarea')?.disabled).toBe(true);
    });
});
