import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildHtmlPrompt, extractHtmlBlocks } from './htmlPrompt';
import { callVoiceTranslationPrompt, extractVoiceTag } from './callVoiceTranslation';
import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from './modelOutputLanguage';

describe('language defaults do not change established card or call protocols', () => {
  it('retains custom HTML directions and exact card markup, including explicit language overrides', () => {
    const custom = '用日本語。保留引用：“简体原文”。';
    const prompt = buildHtmlPrompt(custom);
    expect(prompt).toContain('卡片可見文字用台灣繁體中文與台灣慣用詞');
    expect(prompt).toContain('有指定語言或字形時，沿用指定設定');
    expect(prompt).toContain(custom);
    expect(prompt).toContain('[html]<div>…</div>[/html]');
    expect(prompt).toContain('（系统记录：…发送过一张 HTML 卡片…）');
    const html = '<div lang="ja" style="width:270px">日本語 · 原文引用：简体原文</div>';
    const parsed = extractHtmlBlocks('好了\n[html]' + html + '[/html]\n你看看');
    expect(parsed.blocks[0].html).toBe(html);
    expect(parsed.cleanedContent).toBe('好了\n\n你看看');
  });

  it('honors explicit spoken Japanese while visible dialogue uses the conditional default', () => {
    expect(callVoiceTranslationPrompt()).toBe('');
    for (const compact of [true, false]) {
      const format = callVoiceTranslationPrompt('ja', compact);
      expect(format).toContain('未指定就用台灣繁體中文');
      expect(format).toContain('日本語');
      expect(format).toContain('<语音>');
    }
    expect(extractVoiceTag('你回來了。\n<语音 emotion="happy">おかえり。</语音>')).toMatchObject({
      display: '你回來了。', voiceText: 'おかえり。', emotion: 'happy',
    });
  });

  it('keeps the default on ordinary group and phone generation request boundaries', () => {
    const group = readFileSync(new URL('../apps/GroupChat.tsx', import.meta.url), 'utf8');
    expect(group).toContain("slots.before + prompt + slots.after + '\\n\\n' + TAIWAN_TRADITIONAL_CHINESE_OUTPUT");
    expect(group.match(/messages: buildGroupRequestMessages\(/g)).toHaveLength(2);
    const calls = readFileSync(new URL('../apps/CallApp.tsx', import.meta.url), 'utf8');
    expect(calls).toContain("nextSystemPrompt + '\\n\\n' + TAIWAN_TRADITIONAL_CHINESE_OUTPUT");
    expect(calls.match(/content: prompt \+ '\\n\\n' \+ TAIWAN_TRADITIONAL_CHINESE_OUTPUT/g)).toHaveLength(2);
    expect(TAIWAN_TRADITIONAL_CHINESE_OUTPUT).toContain('若另有指定語言或字體，請依指定');
  });
});
