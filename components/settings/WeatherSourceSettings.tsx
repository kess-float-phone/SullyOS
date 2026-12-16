import React, { useEffect, useId, useRef, useState } from 'react';
import { fetchWeatherFromSource, fetchWeatherOrThrow, WEATHER_SOURCE_LABELS, type FreeWeatherSource, type WeatherSource } from '../../utils/realtimeWorldCore';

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
        if (!city.trim()) { setStatus({ ok: false, text: '请先填写城市' }); return; }
        const atStart = generation.current;
        busy.current.add(target);
        setStatus({ busy: true, text: target === 'preview' ? '正在获取天气…' : '正在测试…' });
        try {
            const weather = target === 'preview'
                ? await fetchWeatherOrThrow(city, apiKey, value)
                : await fetchWeatherFromSource(city, target, apiKey);
            if (generation.current !== atStart) return;
            const source = WEATHER_SOURCE_LABELS[weather.source!];
            const switched = weather.fallbackFrom ? `已从${WEATHER_SOURCE_LABELS[weather.fallbackFrom]}自动切换。` : '';
            setStatus({ ok: true, text: `${switched}${source}：${weather.city}，${weather.description}，${weather.temp}°C（体感 ${weather.feelsLike}°C）` });
            onTestResult?.(true);
        } catch (error) {
            if (generation.current !== atStart) return;
            setStatus({ ok: false, text: `连接失败：${error instanceof Error ? error.message : '请稍后重试'}` });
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
            <legend className="text-xs font-bold text-slate-700 mb-2">首選免費天氣源</legend>
            {(['open-meteo', 'wttr'] as const).map((source, index) => <div key={source} className={`rounded-xl border bg-white/80 p-3 space-y-2 ${value === source ? 'border-primary' : 'border-slate-200'}`}>
                <div className="flex items-center justify-between gap-2">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input type="radio" name={group} value={source} checked={value === source} onChange={() => onChange(source)} className="peer sr-only" />
                        <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border peer-focus-visible:ring-2 peer-focus-visible:ring-primary/30 ${value === source ? 'border-primary' : 'border-slate-300'}`}>{value === source && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
                        <span><strong className="block">免費源 {index + 1}{source === 'wttr' ? '（預設）' : ''}</strong><span className="text-slate-500">{source === 'wttr' ? 'wttr.in' : 'Open-Meteo'}</span></span>
                    </label>
                    {button(source, `测试源 ${index + 1}`)}
                </div>
                {status(source)}
            </div>)}
            <p className="text-[11px] leading-5 text-slate-500">兩者均無需 Key。預覽和聊天先用所選源，失敗時自動嘗試另一個；單源測試只檢查對應服務。</p>
        </fieldset> : <div className="space-y-2">{button('owm', '测试 OpenWeatherMap', true)}{status('owm')}<p className="text-[11px] leading-5 text-slate-500">優先使用已填寫的 Key，失敗後自動嘗試免費天氣源。</p></div>}
        {button('preview', '预览天气（自动切换）', true)}
        {status('preview')}
    </div>;
}
