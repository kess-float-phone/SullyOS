import { afterEach, expect, it, vi } from 'vitest';
import type { Message } from '../../types';
import { buildPlateJobMessages, type PlateJobInput } from '../amsgPlateJob';
import { detectPersonalityStyle } from './digestion';
import { extractGroupMemoriesFromBuffer } from './groupExtraction';
import { buildPlateConsolidationPrompt, parsePlateLlmReply } from './roomPlateCore';

const llm = {baseUrl:'https://memory-fixture.example/v1', apiKey:'synthetic', model:'fixture'};
afterEach(() => vi.unstubAllGlobals());

it('keeps group input untouched while guiding actual generated prose locale and keeping protocol prefix', async () => {
    const raw = '群友说「这份资料别改字」';
    const generated = '在【绿色小组】里，群友提到要保留原本的用字。';
    const fakeFetch = vi.fn(async (_url, init) => Response.json({choices:[{
        message:{content:JSON.stringify([{content:generated,room:'study',importance:6,mood:'neutral',valence:0,arousal:0,tags:['資料']}])},
    }]}));
    vi.stubGlobal('fetch',fakeFetch);
    const input: Message = {id:1,charId:'group-fixture',role:'user',type:'text',content:raw,timestamp:Date.now()};
    const result = await extractGroupMemoriesFromBuffer([input], '绿色小组', ['群友'], '小宁', () => '群友', llm);
    const {messages} = JSON.parse(fakeFetch.mock.calls[0][1].body);
    expect(messages[0].content).toContain('臺灣通用繁體中文');
    expect(messages[0].content).toContain('在【绿色小组】里，...');
    expect(messages[0].content).toContain('"room": "living_room"');
    expect(messages[1].content).toContain(raw);
    expect(result.drafts[0]).toMatchObject({content:generated,room:'study',tags:['資料']});
});

it('uses the shared locale rule in personality reasons; preserves authored identity text and result enum', async () => {
    const raw = '这个角色从小喜欢唱歌，她的名字是小满。';
    const fakeFetch = vi.fn(async (_url, init) => Response.json({choices:[{message:{content:JSON.stringify({
        style:'narrative',ruminationTendency:0.4,reasoning:'經常以故事串連往事。',
    })}}]}));
    vi.stubGlobal('fetch',fakeFetch);
    const result = await detectPersonalityStyle('test-char-locale','小满',raw,llm);
    const {messages} = JSON.parse(fakeFetch.mock.calls[0][1].body);
    expect(messages[0].content).toContain(raw);
    expect(messages[0].content).toContain('臺灣通用繁體中文');
    expect(result).toEqual({style:'narrative',ruminationTendency:0.4,reasoning:'經常以故事串連往事。'});
});

it('builds the same localized room-plate rule for local and cloud while preserving room IDs, anchors and input', () => {
    const args: Parameters<typeof buildPlateConsolidationPrompt>[0] = {
        charName:'小满',userName:'小宁',identityContext:'我叫小满。',
        plates:[{room:'user_room',entries:['我在工作。']}],
        materials:[{room:'user_room',lines:['这条原文保留。']}],
    };
    const local = buildPlateConsolidationPrompt(args);
    const cloudJob: PlateJobInput = { v:1, charId:'synthetic-room', charName:args.charName,
        userName:args.userName, identityContext:args.identityContext, materials:args.materials,
        rooms:[{room:'user_room',entries:['我在工作。'],entryIds:['fixture']}],
    };
    const cloud = buildPlateJobMessages(cloudJob);
    expect(cloud[0].content).toBe(local);
    expect(local).toContain('臺灣通用繁體中文');
    expect(local).toContain('[U0] 我在工作。');
    expect(local).toContain('这条原文保留。');
    expect(parsePlateLlmReply('[{"room":"user_room","text":"在工作。","basedOn":"U0","tag":"職業"}]'))
        .toEqual([{room:'user_room',text:'在工作。',basedOn:'U0',tag:'職業'}]);
});
