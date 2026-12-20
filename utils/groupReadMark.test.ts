// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useGroupReadMark } from '../hooks/useGroupReadMark';
import type { Message } from '../types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const message = (id: number, groupId = 'g') => ({ id, groupId, charId: 'a', role: 'assistant', type: 'text', content: '', timestamp: id }) as Message;
const marks = () => JSON.parse(localStorage.getItem('sullyos_group_read_v1') || '{}');

let root: Root;
let openForSettings: (value: boolean) => void;
const Probe = ({ groupId, messages, settings }: { groupId?: string; messages: Message[]; settings: boolean }) => {
    openForSettings = useGroupReadMark(groupId, messages, settings);
    return null;
};
const render = (groupId: string | undefined, messages: Message[], settings: boolean, direct = false) => act(async () => {
    // 與 GroupChat 的捷徑處理相同：直達標記和打開設定在同一批更新。
    if (direct) openForSettings(true);
    root.render(React.createElement(Probe, { groupId, messages, settings }));
});

beforeEach(async () => {
    localStorage.clear();
    root = createRoot(document.createElement('div'));
    await render(undefined, [], false);
});
afterEach(() => act(async () => root.unmount()));

it('從列表直達設定不算已讀，關閉設定看到聊天室後才算', async () => {
    await render('g', [], true, true);
    await render('g', [message(5)], true);
    await render('g', [message(5), message(6)], true);
    expect(marks()).toEqual({});

    await render('g', [message(5), message(6)], false);
    expect(marks()).toEqual({ g: 6 });

    // 之後在房內自己打開設定，新訊息照常算已讀。
    await render('g', [message(6), message(7)], true);
    expect(marks()).toEqual({ g: 7 });
});

it('直達設定後沒看聊天室就離開，未讀保留', async () => {
    await render('g', [], true, true);
    await render('g', [message(5)], true);
    await render(undefined, [message(5)], false);
    expect(marks()).toEqual({});
});

it('一般進房立即算已讀，房內開設定不受影響，且只認本群訊息', async () => {
    await render('g', [message(9, 'other'), message(5)], false);
    expect(marks()).toEqual({ g: 5 });
    await render('g', [message(5), message(8)], true);
    expect(marks()).toEqual({ g: 8 });
});
