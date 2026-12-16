import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { APIConfig } from '../types';
import { generatePromptViaLLM } from './aceStepApi';
import { normalizeMessageContent } from './messageFormat';
import { TAIWAN_TRADITIONAL_CHINESE_OUTPUT } from './modelOutputLanguage';
import { buildThinkingChainPrompt } from './thinkingChainPrompt';
import { extractWorkoutRoutineFromText } from './videoRoutineExtractor';

const api = {baseUrl:'https://fixture.invalid/v1',apiKey:'offline-fixture',model:'fixture-model'} as APIConfig;
const completion = (content: string) => Response.json({choices:[{message:{content}}]});
afterEach(() => vi.unstubAllGlobals());

it('sends zh-TW in the actual workout request and preserves the Chinese source and JSON keys', async () => {
  const source = '左脚抬起30秒，原句是简体。';
  const fetcher = vi.fn(async (_input: string, _init: RequestInit) => completion(JSON.stringify({
    title:'伸展', moves:[{ name:'提腿', durationSec:30, cue:'膝蓋朝前',isRest:false,tag:'腿部' }],
  })));
  vi.stubGlobal('fetch',fetcher);
  const result = await extractWorkoutRoutineFromText({rawText:source,apiConfig:api});
  expect(result.title).toBe('伸展');
  expect(result.moves[0]).toMatchObject({name:'提腿',durationSec:30,cue:'膝蓋朝前'});
  const sent = JSON.parse(String(fetcher.mock.calls[0][1].body)).messages[0].content;
  expect(sent).toContain(source);
  expect(sent).toContain(TAIWAN_TRADITIONAL_CHINESE_OUTPUT);
  expect(sent).toContain('"isRest"');
  // Headless jsdom has no video decoder/canvas; the video branch's text placement is checked directly.
  const both = readFileSync('utils/videoRoutineExtractor.ts','utf8');
  expect(both.match(/\$\{TAIWAN_TRADITIONAL_CHINESE_OUTPUT\}/g)).toHaveLength(2);
  expect(both).toContain('imageUrls: sheets');
});

it.each(['zh','en'] as const)('preserves user-supplied hints and the selected arrangement language: %s', async language => {
  const hint = '钢琴, 60bpm';
  const fetcher = vi.fn(async (_input: string, _init: RequestInit) => completion(language==='zh'?'鋼琴, 60bpm':'piano, 60bpm'));
  vi.stubGlobal('fetch',fetcher);
  const output = await generatePromptViaLLM(hint, {title:'fixture song',genre:'pop',mood:'warm'} as never, api,null,undefined,language);
  const {messages} = JSON.parse(String(fetcher.mock.calls[0][1].body));
  expect(messages[1].content).toContain(hint);
  if(language==='zh') expect(messages[0].content).toContain(TAIWAN_TRADITIONAL_CHINESE_OUTPUT);
  else expect(messages[0].content).not.toContain(TAIWAN_TRADITIONAL_CHINESE_OUTPUT);
  expect(output.split(',')).toHaveLength(2);
});

it('uses zh-TW for newly written Chinese thinking but never adds to user replace prompts', () => {
  expect(buildThinkingChainPrompt('樣本角色','樣本使用者',{enabled:true})).toContain('中文預設使用台灣通用繁體中文');
  expect(buildThinkingChainPrompt('樣本角色','樣本使用者',{enabled:true, mode:'replace',customPrompt:'用简体中文。'})).toBe('用简体中文。');
});

it('uses the Traditional image label in model input without converting plain user messages', () => {
  const image = {type:'image',content:'data:image/png;base64,AA=='} as never;
  expect(normalizeMessageContent(image,'角色','甲')).toBe('[圖片]');
  expect(normalizeMessageContent({type:'text',content:'我原文打了[图片]'} as never,'角色','甲')).toBe('我原文打了[图片]');
});
