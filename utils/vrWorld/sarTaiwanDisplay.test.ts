// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AivenFishSaleReceipt } from '../../apps/vrWorld/AivenFishSaleReceipt';
import { VRActivityPicker } from '../../apps/vrWorld/VRActivityPicker';
import type { CharacterProfile } from '../../types';
vi.mock('../../context/OSContext', () => ({ useOS: () => ({ registerBackHandler: () => () => {} }) }));

it('shows the Taiwan Traditional receipt currency without translating the seller name or saved amount', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('vr_sar_club_state_v1', '{"npcPreference":"hide"}');
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(AivenFishSaleReceipt, {
            sale: { amount: 37, at: 1, replyIndex: 0 }, sellerName: '这是旧角色名',
        })));
        expect(host.querySelector('section')?.getAttribute('aria-label')).toBe('魚獲回收收據');
        expect(host.querySelector('strong')?.textContent).toBe('37');
        expect(host.textContent).toContain('这是旧角色名獲得 37 鱗幣');
    } finally {
        await act(async () => root.unmount());
        localStorage.removeItem('vr_sar_club_state_v1');
    }
});

it('keeps stable fishing and garden destination IDs behind Taiwan Traditional labels', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    const root = createRoot(host), onGo = vi.fn();
    const click = async (text: string) => await act(async () => [...host.querySelectorAll('button')]
        .find(button => button.textContent?.includes(text))!.click());
    try {
        await act(async () => root.render(createElement(VRActivityPicker, { char: { id: 'f', name: '角色' } as CharacterProfile, libraryAvailable: true, onGo, onClose: vi.fn() })));
        await click('SAR 活動室');
        await click('水域釣魚');
        await click('恐龍箱庭');
        expect(onGo.mock.calls).toEqual([['sar', 'fishing'], ['sar', 'garden']]);
    } finally { await act(async () => root.unmount()); }
});
