// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { APIConfig, CharacterProfile, UserProfile } from '../types';
import { FAKE_LLM_API_KEY } from './fakeLlmSwitch';
import { buildAvatarTouchReactionPackPrompt, parseAvatarTouchReactionPack, requestAvatarTouchReactionPack } from './avatarTouch';
import { buildChatOutputStylePrompt } from './chatOutputStylePrompt';
import { extractHtmlBlocks } from './htmlPrompt';

describe('Taiwan Traditional Chinese defaults for model output', () => {
    it('uses Taiwan Traditional Chinese in the shared HTML chat prompt without changing the card format', () => {
        const { prompt, htmlActive } = buildChatOutputStylePrompt({
            charName: 'Fixture',
            htmlMode: { enabled: true },
        });
        expect(htmlActive).toBe(true);
        expect(prompt).toContain('未指定時，卡片可見文字用台灣繁體中文與台灣慣用詞');
        expect(prompt).toContain('使用者、角色或場景有指定語言或字形時，沿用指定設定');
        expect(prompt).toContain('想和你一起去看電影');
        expect(extractHtmlBlocks('[html]<div>本周六晚 19:30</div>[/html]').blocks).toHaveLength(1);
        expect(extractHtmlBlocks('[html]<div>本週六晚 19:30</div>[/html]').blocks).toHaveLength(1);
    });

    it.each(['請使用简体中文。', 'Please use Japanese.'])('preserves explicit HTML card language instructions: %s', customPrompt => {
        const { prompt } = buildChatOutputStylePrompt({
            charName: 'Fixture',
            htmlMode: { enabled: true, customPrompt },
        });
        expect(prompt).toContain('有指定語言或字形時，沿用指定設定');
        expect(prompt.trim().endsWith(customPrompt)).toBe(true);
    });

    it('uses the Taiwan Traditional Chinese default in both touch feedback text fields', () => {
        const prompt = buildAvatarTouchReactionPackPrompt('', 'Fixture', 'User', ['head'], [], 3);
        expect(prompt).toContain('text 是畫面顯示的原文。凡需生成中文');
        expect(prompt).toContain('translation 是送去合成語音的版本，使用與顯示原文相同的語言與字形');
        expect(prompt).not.toContain('必须使用简体中文');
        expect(prompt).toContain('"head":');
        expect(prompt).toContain('"text":');
        expect(prompt).toContain('"translation":');
        expect(prompt).toContain('"performance":');
        expect(parseAvatarTouchReactionPack({ head: [{ text: '手先借我一下。', translation: '手先借我一下。' }] }, ['head'])
            ?.head?.[0]).toMatchObject({ text: '手先借我一下。', translation: '手先借我一下。' });
    });

    it.each([
        ['简体中文', '简体中文', '别闹。'],
        ['ja', '日本語', '落ち着いて。'],
    ])('keeps explicitly selected voice language while defaulting new display text separately for %s', (voice, label, translation) => {
        const prompt = buildAvatarTouchReactionPackPrompt('', 'Fixture', 'User', ['head'], [], 3, voice);
        expect(prompt).toContain('text 是畫面顯示的原文。');
        expect(prompt).toContain('臺灣通用繁體中文');
        expect(prompt).toContain(`translation 是送去合成語音的版本，使用${label}`);
        const pack = parseAvatarTouchReactionPack({ head: [{ text: '别闹。', translation }] }, ['head'], [], voice);
        expect(pack?.head?.[0]).toMatchObject({ text: '别闹。', translation });
    });

    it.each([
        ['', '與顯示原文相同的語言與字形', '手先借我一下。', '手先借我一下。'],
        ['ja', '日本語', '别闹。', '落ち着いて。'],
    ])('sends touch feedback instructions via the existing model endpoint (%s)', async (voiceLanguage, label, text, translation) => {
        const baseUrl = 'http://127.0.0.1:8791/v1';
        const reply = JSON.stringify({
            head: [1, 2, 3].map(() => ({ text, translation })),
        });
        const fetchModel = vi.fn(async (url: string, init: RequestInit) => {
            if (url !== baseUrl + '/chat/completions'
                || new Headers(init.headers).get('authorization') !== 'Bearer ' + FAKE_LLM_API_KEY) {
                throw new Error('Unexpected request in the offline touch feedback test');
            }
            const body = JSON.parse(String(init.body));
            const system = body.messages.filter((message: { role: string }) => message.role === 'system')
                .map((message: { content: string }) => message.content).join('\n');
            expect(system).toContain(`translation 是送去合成語音的版本，使用${label}`);
            expect(system).toContain('臺灣通用繁體中文');
            return Response.json({ choices: [{ message: { content: reply } }] });
        });
        vi.stubGlobal('fetch', fetchModel);
        try {
            const pack = await requestAvatarTouchReactionPack({
                character: { id: 'touch-language-fixture', name: 'Fixture', memories: [], timeAwarenessEnabled: false } as CharacterProfile,
                user: { name: 'User' } as UserProfile,
                apiConfig: { baseUrl, apiKey: FAKE_LLM_API_KEY, model: 'fake/basic' } as APIConfig,
                zones: ['head'],
                voiceLanguage,
                reactionsPerZone: 3,
                outputMode: 'text',
            });
            expect(fetchModel).toHaveBeenCalledTimes(1);
            expect(pack.head?.[0]).toMatchObject({ text, translation });
        } finally {
            vi.unstubAllGlobals();
        }
    });

});
