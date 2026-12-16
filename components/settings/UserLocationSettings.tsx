import { ApiSecretInput } from './ApiInput';
import AwarenessSwitch from './AwarenessSwitch';
import { LocationPinPreference } from '../chat/ChatLocationPin';
import {CharacterLocationAudience} from './CharacterAwarenessSettings';
import type {CharacterProfile} from '../../types';
import React, { useEffect, useState } from 'react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { describeDevicePositionError, getCurrentPositionSmart } from '../../utils/geo';
import { IS_IOS_PACKAGE } from '../../utils/iosPackage';
import { getUserLocationPreview } from '../../utils/userLocation';
import { MAX_PRIVACY_REGIONS, type UserLocationConfig, type UserPrivacyRegion } from '../../utils/userLocationPrivacy';

export const awarenessSections = {"holidays":"节假日","weather":"天气","news":"新闻与网页读取","notion":"Notion","feishu":"飞书","xhs":"小红书","orders":"点单服务"} as const;
export type UserLocationSettingsPage = keyof typeof awarenessSections | 'calls' | 'characters' | 'main' | 'location' | 'regions' | 'amap' | 'geoapify' | 'about';
export const USER_LOCATION_PAGE_TITLES: Record<UserLocationSettingsPage, string> = {
    ...awarenessSections, calls: '感知调用详细设定', characters: '定位可见角色', main: '实时感知配置', location: '真实定位', regions: '隐藏地点', amap: '高德 API', geoapify: '全球街道 · Geoapify', about: '定位说明',
};
export const getUserLocationParentPage = (page: UserLocationSettingsPage): UserLocationSettingsPage =>
    page in awarenessSections || page === 'location' || page === 'main' ? 'main' : 'location';

// 折叠说明保留 <details> 的语义，但藏掉浏览器默认三角，换成和设置页其他折叠行一样的箭头
const FOLD_SUMMARY = 'flex cursor-pointer list-none items-center gap-1.5 py-2 text-primary [&::-webkit-details-marker]:hidden';
const FOLD_ARROW = <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" aria-hidden="true" className="h-3 w-3 shrink-0 opacity-60 transition-transform group-open:rotate-180"><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>;

export default function UserLocationSettings({ value, onChange, onSave, page, onNavigate, onBusyChange, userName, hideBack = false, characters = [] }: {
    value: UserLocationConfig; onChange: (config: UserLocationConfig) => void; onSave: () => boolean;
    page: UserLocationSettingsPage; onNavigate: (page: UserLocationSettingsPage) => void;
    onBusyChange?: (busy: boolean) => void;
    hideBack?: boolean; userName?: string; characters?: Pick<CharacterProfile, 'id'|'name'|'avatar'>[];
}) {
    const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
    const [previewText, setPreviewText] = useState('');
    const [previewSource, setPreviewSource] = useState<'geoapify'>();
    const [failureHint, setFailureHint] = useState(''), [showKey, setShowKey] = useState(false);
    useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
    useEffect(() => { setMessage(''); setShowKey(false); }, [page]);
    useEffect(() => { setPreviewText(''); setFailureHint(''); setPreviewSource(undefined); }, [value, userName]);
    useLocalBackHandler(() => {
        if (busy) return true;
        if (page === 'main' || (hideBack && page === 'location')) return false;
        onNavigate(getUserLocationParentPage(page)); return true;
    }, 40);
    const updateRegion = (id: string, patch: Partial<UserPrivacyRegion>) => onChange({ ...value, regions: value.regions.map(region => region.id === id ? { ...region, ...patch } : region) });
    const addCurrentRegion = async () => {
        if (busy || value.regions.length >= MAX_PRIVACY_REGIONS) return;
        setBusy(true); setMessage('正在记录这里的位置，不会发给地图或角色。');
        try {
            const fix = await getCurrentPositionSmart({ quiet: true, retry: true });
            if (!Number.isFinite(fix.accuracy) || fix.accuracy > 1000) {
                setMessage('当前位置精度不足，先不记录隐藏地点，以免把家或公司记到错误位置。请到窗边重试，或在下方手动填写。');
                return;
            }
            onChange({ ...value, regions: [...value.regions, { id: crypto.randomUUID(), name: value.regions.length ? '隐藏地点' : '家', latitude: fix.latitude, longitude: fix.longitude, radiusKm: 3 }] });
            setMessage('已记住这里。给它起个名字，选好隐藏几公里，再保存。');
        } catch (error) { setMessage(describeDevicePositionError(error)); }
        finally { setBusy(false); }
    };
    const preview = async () => {
        if (busy || !onSave()) return;
        setBusy(true); setPreviewText(''); setFailureHint(''); setPreviewSource(undefined); setMessage('正在定位…');
        try {
            const result = await getUserLocationPreview(userName);
            setPreviewText(result.context); setFailureHint(result.failureHint || '');
            setPreviewSource(result.attribution);
            setMessage(result.context ? '' : '真实定位已关闭，或页面已进入后台。');
        } catch { setMessage('本次未取得位置，请稍后重试。'); }
        finally { setBusy(false); }
    };
    const addManual = () => onChange({ ...value, regions: [...value.regions, { id: crypto.randomUUID(), name: '隐藏地点', latitude: NaN, longitude: NaN, radiusKm: 3 }] });
    const pageLink = (target: UserLocationSettingsPage, title: string, detail: string) => <button type="button" disabled={busy} onClick={() => onNavigate(target)} className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-slate-200 py-3 text-left disabled:opacity-40"><span><span className="block text-xs font-bold text-slate-700">{title}</span><span className="mt-1 block text-[11px] text-slate-500">{detail}</span></span><span aria-hidden="true" className="text-xl text-sky-600">›</span></button>;
    return <section className="space-y-3">
        {!hideBack && page !== 'main' && <button type="button" disabled={busy} onClick={() => onNavigate(getUserLocationParentPage(page))} className="min-h-11 text-xs text-primary disabled:opacity-40">{getUserLocationParentPage(page) === 'main' ? '‹ 返回實時感知' : '‹ 返回真實定位'}</button>}
        {(page === 'main' || page === 'location') && <label className="flex items-center justify-between gap-3"><span className="text-sm font-bold text-slate-700">真實定位</span><AwarenessSwitch aria-label="開啟真實定位" checked={value.enabled} disabled={busy} onChange={event => onChange({ ...value, enabled: event.target.checked })} /></label>}
        {page === 'main' && value.enabled && <button type="button" disabled={busy} onClick={() => onNavigate('location')} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-xs text-primary disabled:opacity-40"><span>設定與預覽</span><span aria-hidden="true" className="text-xl">›</span></button>}
        {page === 'location' && value.enabled && <>
        <label className="block text-xs font-bold text-slate-700">定位方式<select aria-label="定位方式" value={value.provider || 'basic'} disabled={busy} onChange={event => { const provider = event.target.value as NonNullable<UserLocationConfig['provider']>; setMessage(''); onChange({ ...value, provider }); setShowKey(false); }} className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-3 text-xs"><option value="basic">免费 · 全球大概地区，不用填 Key</option><option value="amap">高德 · 街道和附近地点，需要填 Key</option><option value="geoapify">全球 · 街道地址，Geoapify 免费 Key</option></select></label>
        {value.provider === 'amap' && <div className="space-y-3">
            <label className="block text-xs font-bold text-slate-700">高德 Web服務 Key</label>
            <div className="flex items-center gap-2">
                <ApiSecretInput aria-label="高德 Key" revealed={showKey} value={value.amapKey || ''} disabled={busy} onApply={next => { setMessage(''); onChange({ ...value, provider: 'amap', amapKey: next }); }} placeholder="貼上高德 Web服務 Key" className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white p-3 text-sm" />
                <button type="button" aria-label={showKey ? '隱藏高德 Key' : '顯示高德 Key'} aria-pressed={showKey} disabled={busy} onClick={() => setShowKey(current => !current)} className="min-h-11 shrink-0 px-2 text-xs text-primary">{showKey ? '隱藏' : '顯示'}</button>
            </div>
            <details className="group"><summary className={`${FOLD_SUMMARY} text-xs`}>高德 Key 申請與說明{FOLD_ARROW}</summary>
            <p className="text-xs leading-6 text-slate-600">還沒有 Key？去高德申請時選「Web服務」。</p>
            <a href="https://console.amap.com/" target="_blank" rel="noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-primary">去高德申請 Key ↗</a>
            <details className="group"><summary className={`${FOLD_SUMMARY} text-xs`}>怎麼申請？{FOLD_ARROW}</summary><ol className="space-y-2 text-xs leading-6 text-slate-600"><li>1. 登入或註冊高德控制檯。</li><li>2. 建立應用，新增 Key 時選「Web服務」，不是「Web端 JS API」。</li><li>3. 複製 Key，回到這裡貼上。</li></ol></details>
            <a href="https://lbs.amap.com/api/webservice/create-project-and-key" target="_blank" rel="noreferrer" className="inline-block py-2 text-xs text-primary underline">不會申請？看高德圖文步驟 ↗</a>
            <p className="text-[11px] leading-5 text-slate-500">查到的店鋪只是附近地點，不代表你一定在店裡，也不能知道樓層。隱藏地點附近仍然不查高德。</p></details>
        </div>}
        {value.provider === 'geoapify' && <div className="space-y-3">
            <label className="block text-xs font-bold text-slate-700">Geoapify API Key</label>
            <div className="flex items-center gap-2">
                <ApiSecretInput aria-label="Geoapify Key" revealed={showKey} value={value.geoapifyKey || ''} disabled={busy} onApply={next => {setMessage(''); onChange({...value, provider:'geoapify', geoapifyKey:next});}} placeholder="貼上 Geoapify Key" className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white p-3 text-sm" />
                <button type="button" aria-label={showKey ? '隱藏 Geoapify Key' : '顯示 Geoapify Key'} aria-pressed={showKey} disabled={busy} onClick={() => setShowKey(current => !current)} className="min-h-11 shrink-0 px-2 text-xs text-primary">{showKey ? '隱藏' : '顯示'}</button>
            </div>
            <details className="group"><summary className={`${FOLD_SUMMARY} text-xs`}>Geoapify Key 申請與說明{FOLD_ARROW}</summary><p className="text-xs">註冊免費賬戶，不用綁信用卡。</p>
            <a href="https://myprojects.geoapify.com/" target="_blank" rel="noreferrer" className="flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-primary">註冊並獲取免費 Key ↗</a>
            <ol className="space-y-2 text-xs leading-6 text-slate-600"><li>1. 註冊或登入 Geoapify MyProjects。</li><li>2. 建立專案，在 API Keys 中複製自動生成的 Key。</li><li>3. 回到這裡貼上，再儲存並預覽。</li></ol>
            <details className="group"><summary className={`${FOLD_SUMMARY} text-xs`}>保護 Key 與免費額度{FOLD_ARROW}</summary><p className="text-xs leading-6 text-slate-600">可在 Key 設定中新增允許的網站 Origin，填寫你開啟糯米機的網址。每個賬戶有免費額度，最新限額以官方頁面為準；用自己的 Key，不與所有使用者共用一份額度。</p><a href="https://myprojects.geoapify.com/help/api-keys/" target="_blank" rel="noreferrer" className="text-xs text-primary underline">Key 設定說明 ↗</a></details>
            <a href="https://www.geoapify.com/pricing/" target="_blank" rel="noreferrer" className="inline-block py-2 text-xs text-primary underline">檢視免費額度與價格 ↗</a>
            <p className="text-[11px] leading-5 text-slate-500">地址來自地圖資料，部分地方可能只有街道或地區；不能判斷你是否進了店或在哪一層。隱藏地點附近不查詢任何地圖。</p></details>
        </div>}

        <div className="space-y-3 text-xs">
            <label className="block">地址快取時間<select className="ml-3 rounded-lg p-2" value={value.cacheMinutes ?? 10} onChange={e => onChange({...value, cacheMinutes: Number(e.target.value)})}>
                {[[0,'关闭'],[10,'10 分钟'],[30,'30 分钟'],[180,'3 小时'],[360,'6 小时'],[720,'12 小时']].map(([minutes,label]) => <option key={minutes} value={minutes}>{label}</option>)}
            </select></label>
            <p>預設十分鐘內，如果手機位置移動不到 50 米，會複用地址，省去一次地圖 API 呼叫。每輪仍先確認目前位置和隱藏地點。</p>
            <LocationPinPreference />
        </div>
        <nav aria-label="真實定位設定">
            {pageLink('characters', '可见角色', value.characterIds === undefined ? '所有角色可见 · 点击单独授权' : `仅选中的 ${characters.filter(c=>value.characterIds?.includes(c.id)).length} 位角色可见`)}
            {pageLink('regions', '隐藏地点', value.regions.length ? `已设置 ${value.regions.length} 个地点 · 点击修改` : '把家、公司等不想发送的地点隐藏')}
            {pageLink('about', '定位说明', '位置怎么查，角色能知道什么')}
        </nav>
        <div className="space-y-3 rounded-xl bg-white/80 p-3">
            <h3 className="text-xs font-bold text-slate-700">角色能看到什麼</h3>
            {failureHint && <p role="alert" className="text-xs leading-6 text-rose-700">{failureHint}</p>}
            {previewText ? <>
                <p role="status" className="text-xs leading-6 text-slate-700">{previewText.trim().split('\n')[1]}</p>
                {previewSource === 'geoapify' && <p className="text-[11px] text-slate-500">Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noreferrer" className="underline">Geoapify</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap contributors</a></p>}
                <details className="group"><summary className={`${FOLD_SUMMARY} text-[11px]`}>檢視完整位置提示詞{FOLD_ARROW}</summary><pre className="whitespace-pre-wrap break-words text-xs leading-6 text-slate-600">{previewText.trim()}</pre></details>
            </> : <p className="text-xs leading-6 text-slate-500">{value.enabled ? '點選預覽，檢視這次會發給角色的位置。' : '開啟真實定位後，可以檢視位置預覽。'}</p>}
            <button disabled={busy || !value.enabled} onClick={() => void preview()} className="min-h-11 w-full rounded-xl bg-primary px-3 text-xs font-bold text-white disabled:opacity-40">{busy ? '正在定位…' : '定位並預覽'}</button>
            <details className="group"><summary className={`${FOLD_SUMMARY} text-xs`}>一直定位逾時，或找不到許可權開關？{FOLD_ARROW}</summary><div className="space-y-2 text-xs leading-6 text-slate-600">
                {IS_IOS_PACKAGE ? <>
                <p>到 iPhone「設定 → 隱私與安全性 → 定位服務」確認定位服務已開啟，再在同一頁找到糯米機，選擇「使用 App 期間」。需要街道級地址時，開啟「精確位置」。</p>
                <p>室內定位可能不準，開啟 Wi-Fi 可以輔助定位；也可以到窗邊或室外重試。</p>
                </> : <>
                <p>先檢查系統給瀏覽器的定位許可權，再檢查瀏覽器「設定 → 網站設定 → 位置資訊」中糯米機的許可權。安裝到桌面的版本（PWA）也使用瀏覽器定位，不一定有單獨的 App 許可權開關。</p>
                <p>手機的「定位精度」服務可能影響室內定位。Wi-Fi／藍芽掃描可以輔助定位，但不要求必須開藍芽；也可以到窗邊或室外重試。</p>
                </>}
                <p>首次取得位置可能需要約 25 秒。如果提示「裝置定位逾時」，說明還沒拿到座標，更換地圖方式或 Key 無法解決這一步；如果提示「地點查詢失敗」，再檢查地圖服務和網路。</p>
                {!IS_IOS_PACKAGE && <a href="https://support.google.com/chrome/answer/142065?hl=zh-Hans&co=GENIE.Platform%3DAndroid" target="_blank" rel="noreferrer" className="inline-block text-primary underline">Chrome 定位許可權說明 ↗</a>}
            </div></details>
            <p className="text-[11px] text-slate-500">預覽會先儲存目前設定。</p>
        </div>
        </>}
        {page === 'characters' && <CharacterLocationAudience characters={characters} value={value.characterIds} onChange={characterIds=>onChange({...value,characterIds})}/>}
        {page === 'about' && <div className="space-y-3 text-xs leading-6 text-slate-600">
            <p>{IS_IOS_PACKAGE ? '讓角色知道你在哪。首次使用要允許糯米機使用定位。' : '讓角色知道你在哪。首次使用要允許手機或瀏覽器定位。'}</p>
            <p>任何形式的 API 中轉站，理論上都能看到你發給角色的聊天內容。地址涉及隱私，不想把家、公司等具體地址發出去，就把這些地點隱藏。</p>
            <div className="rounded-xl bg-white/80 p-3 text-xs leading-6 text-slate-700"><div className="font-bold">舉個例子，發給角色的內容：</div><div className="mt-1"><span className="text-slate-500">隱藏前：</span>你現在在 XX市XX區XX路123號附近。</div><div><span className="text-primary">隱藏後：</span>你現在在家附近。</div></div>
            <p>{IS_IOS_PACKAGE ? '先從手機' : '先從手機或瀏覽器'}拿到你現在的位置，再在這臺裝置上判斷是不是在隱藏地點附近。比如設定了「家周圍 3 公里」，範圍裡就只告訴角色「在家附近」，不會拿這個位置去查地圖。</p>
            <p>其他地方由你的裝置直接查詢所選地圖服務，不走糯米機後臺。免 Key 方式可以查全球大概地區；高德可以查街道和附近地點；Geoapify 適合海外街道地址。地圖服務會收到這次定位；免費地區服務 BigDataCloud 還會用定位和 IP 改進自己的資料。</p>
            <p>選了高德或 Geoapify，就使用所選 API 返回的地址。查詢失敗會在位置預覽中說明是哪項服務失敗及原因，不會自動換成免費地區查詢或另一家地圖。裝置取座標的重試也不會更換你選的地圖服務。</p>
            <p>地址會跟天氣一起發給角色。API 中轉站理論上能看到這段聊天內容，所以家、公司等不想傳送的地點建議先隱藏。</p>
            <p>定位失敗時只告訴角色「位置未知」，不會拿上次的位置代替。關著頁面時不會繼續定位。</p>
            <a href="https://www.bigdatacloud.com/docs/article/why-is-reverse-geocoding-api-free" target="_blank" rel="noreferrer" className="inline-block py-2 text-primary underline">免費服務的說明 ↗</a>
        </div>}
        {page === 'regions' && <div className="space-y-3"><h3 className="text-xs font-bold text-slate-700">不想傳送的地點 · {value.regions.length}/{MAX_PRIVACY_REGIONS}</h3>
            <p className="text-[11px] leading-5 text-slate-500">比如把家周圍 3 公里設為隱藏，這個範圍裡都只會傳送「在家附近」。名字寫「家」「公司」就行，別寫真實地址。這裡的位置只存你的裝置，不進備份；換手機後重新設定。修改後請儲存。</p>
            {value.regions.map((region, index) => <div key={region.id} className="rounded-xl border border-slate-200 bg-white/80 p-3 space-y-2">
                <div className="flex gap-2"><label className="flex-1 min-w-0 text-xs text-slate-600">叫它什麼<input aria-label={`隐私区域 ${index + 1} 名称`} maxLength={30} value={region.name} disabled={busy} onChange={event => updateRegion(region.id, { name: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 p-2 text-sm" /></label><label className="w-24 text-xs text-slate-600">隱藏幾公里<input aria-label={`隐私区域 ${index + 1} 半径`} type="number" min="0.1" max="100" step="0.1" value={Number.isFinite(region.radiusKm) ? region.radiusKm : ''} disabled={busy} onChange={event => updateRegion(region.id, { radiusKm: event.target.valueAsNumber })} className="mt-1 w-full rounded-lg border border-slate-200 p-2 text-sm" /></label></div>
                <details className="group"><summary className={`${FOLD_SUMMARY} text-[11px]`}>手動填寫經緯度（可不管）{FOLD_ARROW}</summary><p className="mb-2 text-[11px] text-slate-500">這裡用手機定位的 WGS84 座標，不要直接複製高德座標。</p><div className="grid grid-cols-2 gap-2">{(['latitude', 'longitude'] as const).map(field => <label key={field} className="text-xs text-slate-600">{field === 'latitude' ? '緯度' : '經度'}<input aria-label={`隐私区域 ${index + 1} ${field === 'latitude' ? '纬度' : '经度'}`} type="number" step="any" value={Number.isFinite(region[field]) ? region[field] : ''} disabled={busy} onChange={event => updateRegion(region.id, { [field]: event.target.valueAsNumber })} className="mt-1 w-full rounded-lg border border-slate-200 p-2 text-sm" /></label>)}</div></details>
                <button disabled={busy} onClick={() => onChange({ ...value, regions: value.regions.filter(item => item.id !== region.id) })} className="min-h-10 text-xs text-rose-600 disabled:opacity-40">不再隱藏這裡</button>
            </div>)}
            <div className="flex flex-wrap gap-2"><button disabled={busy || value.regions.length >= MAX_PRIVACY_REGIONS} onClick={() => void addCurrentRegion()} className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-700 disabled:opacity-40">把目前位置設為隱藏地點</button><button disabled={busy || value.regions.length >= MAX_PRIVACY_REGIONS} onClick={addManual} className="min-h-11 px-2 text-xs text-primary disabled:opacity-40">手動填寫位置</button></div>
        </div>}
        {message && <p role="status" className="rounded-xl bg-white/70 p-3 text-xs leading-6 text-slate-700">{message}</p>}
    </section>;
}
