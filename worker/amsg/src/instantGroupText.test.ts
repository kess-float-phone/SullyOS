import { describe, expect, it } from 'vitest';
import { prepareInstantGroupText } from './instantGroupText';

const member = { id: 'a', name: '甲' };
const director = { mode: 'director', members: [member, { id: 'b', name: '乙' }] } as const;
const robin = { mode: 'round_robin', speaker: member } as const;

describe('T-12 isolated Worker plaintext output boundary', () => {
  it('reuses native Director order and ignores unknown IDs', () => {
    const content = JSON.stringify([
      { charId: 'b', content: '先' }, { charId: 'unknown', content: '不送' }, { charId: 'a', content: '後' },
    ]);
    expect(prepareInstantGroupText(director, { role: 'assistant', content })).toEqual({
      code: 'text', actions: [{ charId: 'b', content: '先' }, { charId: 'a', content: '後' }],
    });
    expect(prepareInstantGroupText(director, { content: '甲：一\n乙：二' })).toEqual({
      code: 'text', actions: [{ charId: 'a', content: '一' }, { charId: 'b', content: '二' }],
    });
  });
  it('uses native Round Robin prefix and SKIP behavior', () => {
    expect(prepareInstantGroupText(robin, { content: '<think>[[PRIVATE: 草稿]]</think>甲：晚安 [[SKIP]]' })).toEqual({
      code: 'text', actions: [{ charId: 'a', content: '晚安' }],
    });
    expect(prepareInstantGroupText(robin, { content: '[[SKIP]]' })).toEqual({ code: 'skip' });
    expect(prepareInstantGroupText(director, { content: '[]' })).toEqual({ code: 'skip' });
    expect(prepareInstantGroupText(director, { content: '沒有署名' })).toEqual({ code: 'invalid' });
  });
  it.each([
    '[[PRIVATE: 私訊]]', '[[GRAB_PACKET]]', '[[SEND_EMOJI: 貼圖]]', '[html]<b>卡片</b>[/html]',
    '![圖片](https://example.invalid/img)', '<img src="x">', '[引用：上一句]', '［［CALL_TOOL: 測試］］',
  ])('rejects the whole result when mixed with %s', (marker) => {
    expect(prepareInstantGroupText(robin, { content: '甲：可公開\n' + marker })).toEqual({ code: 'unsupported' });
    const content = JSON.stringify([{ charId: 'a', content: '可公開' }, { charId: 'b', content: marker }]);
    expect(prepareInstantGroupText(director, { content })).toEqual({ code: 'unsupported' });
  });
  it('does not let the native parser lose extra fields or encoded markers', () => {
    expect(prepareInstantGroupText(director, { content: '[{"charId":"a","content":"文字","tool":"x"}]' })).toEqual({ code: 'unsupported' });
    expect(prepareInstantGroupText(director, { content: '[{"charId":"a","content":"\\u005b\\u005bPRIVATE: only"}]' })).toEqual({ code: 'unsupported' });
    expect(prepareInstantGroupText(director, { content: '[{"charId":"a","content":"文字"},' })).toEqual({ code: 'invalid' });
    expect(prepareInstantGroupText(director, { content: '前言 [{"charId":"a","content":"文字","tool":"x"}]' })).toEqual({ code: 'invalid' });
  });
  it('does not project tool, image, or untyped output into plaintext', () => {
    expect(prepareInstantGroupText(robin, { content: '可公開', tool_calls: [] })).toEqual({ code: 'unsupported' });
    expect(prepareInstantGroupText(robin, { content: null, function_call: {} })).toEqual({ code: 'unsupported' });
    expect(prepareInstantGroupText(robin, { content: [{ type: 'image_url' }] })).toEqual({ code: 'invalid' });
    expect(prepareInstantGroupText(robin, { content: ' {"type":"tool"}' })).toEqual({ code: 'unsupported' });
  });
});
