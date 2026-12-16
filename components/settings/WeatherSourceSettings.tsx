import React, { useEffect, useId, useRef, useState } from 'react';
import { fetchWeatherFromSource, fetchWeatherOrThrow, type FreeWeatherSource, type WeatherSource } from '../../utils/realtimeWorldCore';

// Display copy only. Provider IDs and the weather text passed into chat stay unchanged.
const SOURCE_LABELS: Record<WeatherSource, string> = {
    'open-meteo': '免費來源 1 · Open-Meteo', wttr: '免費來源 2 · wttr.in', owm: 'OpenWeatherMap',
};
const WEATHER_TERMS = new Map(Object.entries({
    '局部多云': '局部多雲', '多云': '多雲', '阴': '陰', '阴天': '陰天',
    '雾': '霧', '薄雾': '薄霧', '雾凇': '霧淞', '轻微毛毛雨': '微量毛毛雨',
    '浓密毛毛雨': '密集毛毛雨', '冻毛毛雨': '凍毛毛雨', '强冻毛毛雨': '強凍毛毛雨',
    '冻雨': '凍雨', '强冻雨': '強凍雨', '小阵雨': '小陣雨', '阵雨': '陣雨',
    '强阵雨': '強陣雨', '小阵雪': '小陣雪', '强阵雪': '強陣雪',
    '雷阵雨': '雷陣雨', '雷阵雨伴小冰雹': '雷陣雨伴小冰雹', '雷阵雨伴大冰雹': '雷陣雨伴大冰雹',
}));

type TestTarget = WeatherSource | 'preview';
type TestStatus = { busy?: boolean; ok?: boolean; text: string };
interface Props {
    city: string;
    apiKey: string;
    value: FreeWeatherSource;
    onChange: (source: FreeWeatherSource) => void;
    onTestResult?: (ok: boolean) => void;
}

export default function WeatherSourceSettings({ city, apiKey, value, onChange, onTestResult }: Props) {
    const group = useId();
    const [statuses, setStatuses] = useState<Partial<Record<TestTarget, TestStatus>>>({});
    const generation = useRef(0);
    const busy = useRef(new Set<TestTarget>());
    useEffect(() => {
        generation.current++;
        busy.current.clear();
        setStatuses({});
        return () => { generation.current++; };
    }, [city, apiKey, value]);

    const test = async (target: TestTarget) => {
        if (busy.current.has(target)) return;
        const setStatus = (status: TestStatus) => setStatuses(previous => ({ ...previous, [target]: status }));
        if (!city.trim()) { setStatus({ ok: false, text: '請先輸入城市' }); return; }
        const atStart = generation.current;
        busy.current.add(target);
        setStatus({ busy: true, text: target === 'preview' ? '正在查詢天氣…' : '正在測試…' });
        try {
            const weather = target === 'preview'
                ? await fetchWeatherOrThrow(city, apiKey, value)
                : await fetchWeatherFromSource(city, target, apiKey);
            if (generation.current !== atStart) return;
            const source = SOURCE_LABELS[weather.source!];
            const switched = weather.fallbackFrom ? `已從 ${SOURCE_LABELS[weather.fallbackFrom]} 自動切換。` : '';
            setStatus({ ok: true, text: `${switched}${source}：${weather.city}，${WEATHER_TERMS.get(weather.description) ?? weather.description}，${weather.temp}°C（體感 ${weather.feelsLike}°C）` });
            onTestResult?.(true);
        } catch (error) {
            if (generation.current !== atStart) return;
            setStatus({ ok: false, text: `連線失敗：${error instanceof Error ? error.message : '請稍後再試'}` });
            onTestResult?.(false);
        } finally {
            if (generation.current === atStart) busy.current.delete(target);
        }
    };
    const status = (target: TestTarget) => statuses[target] && <p role="status" data-weather-status={target} className={`text-xs leading-5 break-words ${statuses[target]?.ok === false ? 'text-rose-600' : 'text-emerald-700'}`}>{statuses[target]?.text}</p>;
    const button = (target: TestTarget, label: string, full = false) => <button type="button" disabled={statuses[target]?.busy} onClick={() => void test(target)} className={`${full ? 'w-full' : 'shrink-0'} min-h-9 px-3 py-2 bg-slate-100 text-slate-600 text-xs font-bold rounded-xl disabled:opacity-50`}>{statuses[target]?.busy ? '查詢中…' : label}</button>;

    return <div className="space-y-3">
        {/* 原生单选框只留给读屏和键盘（sr-only），看得见的是自己画的圆点，选中态跟随主题色 */}
        {!apiKey.trim() ? <fieldset className="space-y-2">
            <legend className="text-xs font-bold text-slate-700 mb-2">優先使用的免費天氣來源</legend>
            {(['open-meteo', 'wttr'] as const).map((source, index) => <div key={source} className={`rounded-xl border bg-white/80 p-3 space-y-2 ${value === source ? 'border-primary' : 'border-slate-200'}`}>
                <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input type="radio" name={group} value={source} checked={value === source} onChange={() => onChange(source)} className="peer sr-only" />
                        <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border peer-focus-visible:ring-2 peer-focus-visible:ring-primary/30 ${value === source ? 'border-primary' : 'border-slate-300'}`}>{value === source && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
                        <span><strong className="block">免費來源 {index + 1}{source === 'wttr' ? '（預設）' : ''}</strong><span className="text-slate-500">{source === 'wttr' ? 'wttr.in' : 'Open-Meteo'}</span></span>
                    </label>
                    {button(source, `測試來源 ${index + 1}`)}
                </div>
                {status(source)}
            </div>)}
            <p className="text-[11px] leading-5 text-slate-500">兩個來源都不用填 Key。預覽和聊天會先用你選的來源，連不上時自動換另一個。測試只會查選定的來源。</p>
        </fieldset> : <div className="space-y-2">{button('owm', '測試 OpenWeatherMap', true)}{status('owm')}<p className="text-[11px] leading-5 text-slate-500">有填 Key 時優先使用 OpenWeatherMap，連不上時自動改用免費來源。</p></div>}
        {button('preview', '預覽天氣（自動切換）', true)}
        {status('preview')}
    </div>;
}
