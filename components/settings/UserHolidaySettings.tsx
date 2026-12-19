import AwarenessSwitch from './AwarenessSwitch';
import React, { useEffect, useState } from 'react';
import { browserHolidayCache, deviceTimeZone, HOLIDAY_COUNTRIES, holidayCountryName, loadHolidayCalendar, renderUserHoliday, type HolidayCalendar, type UserHolidayConfig } from '../../utils/userHolidays';
import { getLocalDateKey } from '../../utils/localDate';
import { MALAYSIA_HOLIDAY_REGIONS, malaysiaHolidayRegion } from '../../utils/malaysiaHolidayRegions';

const countryOptions = HOLIDAY_COUNTRIES.map(c => ({ code: c.countryCode, name: c.name, label: holidayCountryName(c.countryCode) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));

export default function UserHolidaySettings({ value, onChange }: { value: UserHolidayConfig; onChange: (value: UserHolidayConfig) => void }) {
    const [calendar, setCalendar] = useState<HolidayCalendar | null>(null);
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState('');
    useEffect(() => {
        let active = true;
        setCalendar(null);
        if (!value.enabled || !value.countryCode) { setLoading(false); return; }
        setLoading(true);
        loadHolidayCalendar(value.countryCode, new Date().getFullYear(), browserHolidayCache).then(data => {
            if (active) { setCalendar(data); setLoading(false); }
        }).catch(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [value.enabled, value.countryCode]);
    const regions = value.countryCode === 'MY' ? MALAYSIA_HOLIDAY_REGIONS.map(r => r.code)
        : [...new Set(calendar?.days.flatMap(d => d.regions || []) || [])].sort();
    const today = calendar ? renderUserHoliday(value, getLocalDateKey(new Date()), calendar.days) : '';
    const needle = search.trim().toLowerCase();
    return <section className="space-y-3">
        <label className="flex items-center justify-between gap-3 text-sm font-bold text-amber-800">
            <span>節假日感知</span>
            <AwarenessSwitch aria-label="開啟節假日感知" checked={value.enabled} onChange={e => onChange({ ...value, enabled: e.target.checked })} />
        </label>
        {value.enabled && <>
            <p className="text-xs text-amber-800/70 leading-relaxed">選擇你生活的國家／地區。假期或調休補班時，在使用者資訊中加一句提醒，聊天、見面等場景共用；普通日期不額外提示。</p>
            <input aria-label="搜尋國家或地區" placeholder="搜尋國家／地區" value={search} onChange={e => setSearch(e.target.value)} className="w-full bg-white border border-amber-100 rounded-xl px-3 py-2 text-sm" />
            <select aria-label="生活所在國家或地區" value={value.countryCode} onChange={e => onChange({ ...value, countryCode: e.target.value, subdivisionCode: undefined, timeZone: deviceTimeZone() })} className="w-full bg-white border border-amber-100 rounded-xl px-3 py-2 text-sm">
                <option value="">請選擇國家／地區</option>
                {countryOptions.filter(c => c.code === value.countryCode || c.label.toLowerCase().includes(needle) || c.name.toLowerCase().includes(needle) || c.code.toLowerCase().includes(needle)).map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
            {regions.length > 0 && <label className="block text-xs text-amber-900 space-y-1">
                <span>{value.countryCode === 'MY' ? '州屬／聯邦直轄區（可選）' : '地區範圍（可選，ISO 地區程式碼）'}</span>
                <select aria-label="節假日地區範圍" value={value.subdivisionCode || ''} onChange={e => onChange({ ...value, subdivisionCode: e.target.value || undefined })} className="w-full bg-white rounded-xl px-3 py-2 text-sm">
                    <option value="">只提醒全國公共假期</option>
                    {value.subdivisionCode && !regions.includes(value.subdivisionCode) && <option value={value.subdivisionCode}>{value.subdivisionCode}（已儲存）</option>}
                    {regions.map(code => {
                        const region = value.countryCode === 'MY' ? malaysiaHolidayRegion(code) : undefined;
                        return <option key={code} value={code}>{region ? `${region.name} · ${region.english}` : code}</option>;
                    })}
                </select>
            </label>}
            <p className="text-xs text-amber-800/70 leading-relaxed">日期跟隨你的裝置時區（{deviceTimeZone()}），與角色時區分開。實際休息以你的排班、日程為準；角色關閉時間感知時也不會收到這條提醒。</p>
            {value.countryCode && <div role="status" className="text-xs text-amber-900 leading-relaxed">
                {loading ? '正在讀取年度日曆…' : calendar ? <>
                    <div>已載入 {calendar.year} 年日曆{value.countryCode === 'CN' ? '（含調休補班）' : ''}</div>
                    <div className="mt-1">{today || '今天沒有符合條件的公共假期或調休補班記錄，不增加提醒。'}</div>
                </> : <div>暫時沒有可用的年度資料，不會推測放假安排。</div>}
            </div>}
            <p className="text-[10px] text-amber-800/60">{value.countryCode === 'MY'
                ? '馬來西亞使用 Malaysia Holiday API 整理的政府公告資料。建議選擇州屬以顯示當地假期；僅提醒資料來源已收錄的日期，不自行推算補假或臨時安排。'
                : value.countryCode === 'TW' ? '台灣使用行政院人事行政總處公布的辦公日曆表，含補假；教師節等只有部分人放假的日子也以此為準。'
                : '中國年度安排據國務院公告整理，其他國家／地區使用 Nager.Date；未選地區時不包含僅在部分地區適用的假期。'}</p>
        </>}
    </section>;
}
