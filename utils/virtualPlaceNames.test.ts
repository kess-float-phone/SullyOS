// @vitest-environment jsdom
// 使用者的驗收條件：虛擬名稱不填＝角色覺得他在東京、我在台南；填了＝他在花圃區、我在光啟。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentPositionSmart } from './geo';
import { saveUserLocationConfig } from './userLocation';
import { buildChatRequestPayload } from './chatRequestPayload';
import { RealtimeContextManager, defaultRealtimeConfig } from './realtimeContext';
import { buildRealtimeWorldBlock } from '../worker/amsg/src/realtimeWorld';
import { buildToolConfig } from './amsgToolPack';
import { buildLineWeather } from './lineWeather';

vi.mock('./geo', async original => ({ ...await original<typeof import('./geo')>(), getCurrentPositionSmart: vi.fn() }));
const asked = vi.hoisted(() => [] as string[]);
vi.mock('./realtimeWorldCore', async original => ({
    ...await original<typeof import('./realtimeWorldCore')>(),
    fetchWeatherWithFallback: vi.fn(async (city: string) => {
        asked.push(city);
        return { city, temp: city === '東京' ? 9 : 24, feelsLike: 20, humidity: 60, description: '晴朗', icon: '01d' };
    }),
}));

const REAL = /台南|臺南|東京|东京|安平/;
const user = { name: '小雨' } as any;
const charOf = (name?: string) => ({ id: 'c', name: '阿澤', scheduleFeatureEnabled: false, customTimezoneEnabled: true, timezone: 'Asia/Tokyo', ownWeather: { city: '東京', ...(name ? { name } : {}) } }) as any;
const configOf = (name?: string) => ({ ...defaultRealtimeConfig, weatherEnabled: true, newsEnabled: false, weatherFollowLocation: true, weatherCity: '台南市', ...(name ? { weatherPlaceName: name } : {}) }) as any;
const chat = async (hers?: string, his?: string, timelyByWorker = false) => {
    const realtimeConfig = configOf(hers);
    localStorage.setItem('os_realtime_config', JSON.stringify(realtimeConfig));
    const payload = await buildChatRequestPayload({ scene: 'chat.private', char: charOf(his), userProfile: user, groups: [], emojis: [], categories: [], realtimeConfig,
        recallEntryPoint: 'chat_app', contextLimit: 10, timelyByWorker, historyMsgs: [{ id: 1, charId: 'c', role: 'user', type: 'text', content: '在嗎', timestamp: 1 }] } as any);
    return JSON.stringify(payload.fullMessages);
};

beforeEach(() => {
    localStorage.clear(); asked.length = 0; RealtimeContextManager.clearCache();
    saveUserLocationConfig({ enabled: true, regions: [] });
    vi.mocked(getCurrentPositionSmart).mockResolvedValue({ latitude: 23.0, longitude: 120.2, accuracy: 10 } as any);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ lookupSource: 'coordinates', countryName: '臺灣', principalSubdivision: '臺南市', city: '臺南市', locality: '安平區' }))));
});

describe('虛擬地名', () => {
    it('不填：私聊知道他在東京、她在台南', async () => {
        const text = await chat();
        expect(text).toContain('【你自己所在地 · 東京实时天气】');
        expect(text).toContain('【对方所在地 · 台南市实时天气】');
        expect(text).toContain('安平');
        expect(text).not.toContain('【地名】');
    });
    it('填了：私聊只剩花圃區和光啟，天氣仍照真實城市查', async () => {
        const text = await chat('光啟', '花圃區');
        expect(text).toContain('你現在在「花圃區」，對方現在在「光啟」');
        expect(text).toContain('现在的定位在「光啟」');
        expect(text).not.toMatch(REAL);
        expect([...asked].sort()).toEqual(['台南市', '東京'].sort());
    });
    it('只填她的：他仍在東京，她的真實城市不出現', async () => {
        const text = await chat('光啟');
        expect(text).toContain('東京'); expect(text).toContain('對方現在在「光啟」');
        expect(text).not.toMatch(/台南|臺南|安平/);
    });
    it('即時對話由後台補天氣，前端這一份同樣不露真實地點', async () => {
        const text = await chat('光啟', '花圃區', true);
        expect(text).toContain('光啟'); expect(text).not.toMatch(REAL);
    });
    it.each([[undefined, undefined], ['光啟', '花圃區']])('主動訊息後台與 LINE 同一套（%s／%s）', async (hers, his) => {
        const config = configOf(hers), own = charOf(his).ownWeather;
        const world = await buildRealtimeWorldBlock({ toolConfig: buildToolConfig(config), ownWeather: own, timeAwarenessEnabled: false, tzId: 'Asia/Tokyo', nowMs: Date.now(), globalRows: [], globalNamespace: 'g', charId: 'c' } as any);
        const line = (await buildLineWeather('c', config, own))?.text ?? '';
        for (const text of [world, line]) {
            expect(text).toContain(`【你自己所在地 · ${his ?? '東京'}实时天气】`);
            expect(text).toContain(`【对方所在地 · ${hers ?? '台南市'}实时天气】`);
            if (hers) expect(text).not.toMatch(REAL);
        }
    });
});
