import { migrateFreeWeatherPreference } from './weatherSources';
import {beforeEach,expect,it,vi} from 'vitest';
import {cleanCharacterWeatherCities,cleanOwnWeather,weatherForCharacter} from './characterWeather';
import {RealtimeContextManager,defaultRealtimeConfig} from './realtimeContext';
import {fetchWeatherWithFallback} from './realtimeWorldCore';
import {buildToolConfig,buildToolPack,parseToolConfig} from './amsgToolPack';
vi.mock('./realtimeWorldCore',async original=>({...await original<any>(),fetchWeatherWithFallback:vi.fn()}));
beforeEach(()=>{vi.clearAllMocks();RealtimeContextManager.clearCache();});
it('resolves by stable ID and preserves default city for new characters',()=>{
    const cfg={...defaultRealtimeConfig,weatherEnabled:true,weatherCity:'北京',weatherCities:{a:' 上海 ',b:'London'}};
    expect(weatherForCharacter(cfg,'a').weatherCity).toBe('上海');expect(weatherForCharacter(cfg,'b').weatherCity).toBe('London');
    expect(weatherForCharacter(cfg,'new').weatherCity).toBe('北京');expect(cfg.weatherCity).toBe('北京');
    expect(cleanCharacterWeatherCities({a:' 上海 ',b:' ',c:2})).toEqual({a:'上海'});
    expect(parseToolConfig(JSON.stringify(buildToolConfig(cfg)))?.weatherCities).toEqual({a:'上海',b:'London'});
});
it('carries display names to the cloud and drops them when the city is replaced or blank',()=>{
    const cfg={...defaultRealtimeConfig,weatherEnabled:true,weatherCity:'台北',weatherPlaceName:' 臨空 ',weatherCities:{a:'高雄'}} as any;
    expect(buildToolConfig(cfg).weatherPlaceName).toBe('臨空');expect('weatherPlaceName' in buildToolConfig({...cfg,weatherPlaceName:''})).toBe(false);
    expect(weatherForCharacter(cfg,'a').weatherPlaceName).toBeUndefined();expect(weatherForCharacter(cfg,'b')).toBe(cfg);
    expect(cleanOwnWeather({city:' ',name:'天行'})).toBeUndefined();
    expect(buildToolPack({id:'a',name:'A',ownWeather:{city:'東京',name:'天行'}} as any).ownWeather).toEqual({city:'東京',name:'天行'});
    expect('ownWeather' in buildToolPack({id:'a',name:'A'} as any)).toBe(false);
});
it('lets each character have a separate display name for her place, with or without its own city',()=>{
    const cfg={...defaultRealtimeConfig,weatherEnabled:true,weatherCity:'台北',weatherPlaceName:'臨空',weatherCities:{a:'高雄'},weatherPlaceNames:{a:' 港區 ',b:'花浦',c:' '}} as any;
    expect(weatherForCharacter(cfg,'a')).toMatchObject({weatherCity:'高雄',weatherPlaceName:'港區'});
    expect(weatherForCharacter(cfg,'b')).toMatchObject({weatherCity:'台北',weatherPlaceName:'花浦'});expect(weatherForCharacter(cfg,'c')).toBe(cfg);
    expect(parseToolConfig(JSON.stringify(buildToolConfig(cfg)))?.weatherPlaceNames).toEqual({a:'港區',b:'花浦'});
});
it('isolates cached weather by city and key, including failed city switches',async()=>{
    vi.mocked(fetchWeatherWithFallback).mockImplementation(async city=>({city,temp:20}) as any);
    const cfg={...defaultRealtimeConfig,weatherEnabled:true,weatherCity:'上海'};
    expect((await RealtimeContextManager.fetchWeather(cfg))?.city).toBe('上海');
    expect((await RealtimeContextManager.fetchWeather({...cfg,weatherCity:'London'}))?.city).toBe('London');
    expect((await RealtimeContextManager.fetchWeather(cfg))?.city).toBe('上海');
    expect(fetchWeatherWithFallback).toHaveBeenCalledTimes(2);
    expect((await RealtimeContextManager.fetchWeather({...cfg,weatherFreeSource:'open-meteo'}))?.city).toBe('上海');
    expect(fetchWeatherWithFallback).toHaveBeenLastCalledWith('上海', '', 'open-meteo');
    expect(fetchWeatherWithFallback).toHaveBeenCalledTimes(3);
    vi.mocked(fetchWeatherWithFallback).mockResolvedValue(null);
    expect(await RealtimeContextManager.fetchWeather({...cfg,weatherCity:'Paris'})).toBeNull();
    expect(await RealtimeContextManager.fetchWeather({...cfg,weatherApiKey:'new-key'})).toBeNull();
});

it('migrates legacy free preferences once and preserves later choices and paid configurations', () => {
    const {weatherFreeSourceMigration, ...legacy} = defaultRealtimeConfig;
    const previous = {...legacy, weatherFreeSource: 'open-meteo' as const};
    expect(migrateFreeWeatherPreference(previous).weatherFreeSource).toBe('wttr');
    expect(migrateFreeWeatherPreference({...previous, weatherFreeSource: undefined}).weatherFreeSource).toBe('wttr');
    const chosen = {...migrateFreeWeatherPreference(previous), weatherFreeSource: 'open-meteo' as const};
    expect(migrateFreeWeatherPreference(chosen)).toBe(chosen);
    expect(migrateFreeWeatherPreference({...previous, weatherApiKey: 'test-key'}).weatherFreeSource).toBe('open-meteo');
});
