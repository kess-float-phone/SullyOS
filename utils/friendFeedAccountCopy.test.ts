// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import FriendFeedAccounts from '../apps/FriendFeedAccounts';
import type { CharacterProfile } from '../types';
import { defaultFriendFeedSettings, type FriendFeedSettings } from './friendFeedSettings';

it('shows Taiwanese account fields without rewriting saved Simplified persona text or account IDs', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    const initial = {
        ...defaultFriendFeedSettings(),
        userAccounts: [{ id: 'my-alt', name: '账号旧名', bio: '简体个人简介', purpose: '', tags: ['话题'] }],
        identities: { 'char-1': { nickname: '角色旧名', tags: [], accounts: [{ id: 'char-alt', name: '角色账号', purpose: '原用途', tags: [] }] } },
    };
    const characters = [{ id: 'char-1', name: '风声' }] as CharacterProfile[];
    let current: FriendFeedSettings = initial;
    function App({ section }: { section: 'profile' | 'accounts' }) {
        const [value, setValue] = useState<FriendFeedSettings>(initial);
        return React.createElement(FriendFeedAccounts, {
            value, onChange: next => { current = next; setValue(next); }, disabled: false, section, characters,
        });
    }
    try {
        await act(async () => root.render(React.createElement(App, { section: 'profile' })));
        const mainBio = host.querySelector<HTMLTextAreaElement>('[aria-label="我的主號公開簡介"]');
        const altBio = host.querySelector<HTMLTextAreaElement>('[aria-label="我的小號 1 公開簡介"]')!;
        expect(mainBio?.placeholder).toContain('只填你願意公開的內容');
        expect(altBio.value).toBe('简体个人简介');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(altBio, '保留 mixed 字形');
            altBio.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(current.userAccounts[0]).toEqual({ ...initial.userAccounts[0], bio: '保留 mixed 字形' });
        await act(async () => root.render(React.createElement(App, { section: 'accounts' })));
        expect(host.querySelector('[aria-label="編輯角色帳號"]')?.textContent).toContain('风声');
        const characterAlt = host.querySelector<HTMLInputElement>('.ff-account-editor input')!;
        expect(characterAlt.value).toBe('角色账号');
        expect(current.identities).toEqual(initial.identities);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
