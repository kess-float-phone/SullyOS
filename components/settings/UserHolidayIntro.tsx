import React from 'react';
import Modal from '../os/Modal';
import { useOS } from '../../context/OSContext';
import { AppID } from '../../types';
import { requestHolidaySettings } from '../../utils/userHolidays';
import { syncAmsgToolConfigAndPrompts } from '../../utils/amsgStateSync';

export default function UserHolidayIntro({ onDone, onExit }: { onDone: () => void; onExit: () => void }) {
    const { realtimeConfig, updateRealtimeConfig, openApp, characters, userProfile, groups } = useOS();
    const choose = (wantsSetup: boolean) => {
        const userHolidays = { ...realtimeConfig.userHolidays, countryCode: realtimeConfig.userHolidays?.countryCode || '', enabled: false,
            introChoice: wantsSetup ? 'configure' as const : 'declined' as const };
        updateRealtimeConfig({ userHolidays });
        syncAmsgToolConfigAndPrompts({ ...realtimeConfig, userHolidays }, { characters, userProfile, groups });
        if (wantsSetup) { requestHolidaySettings(); openApp(AppID.Settings); onExit(); }
        else onDone();
    };
    return <Modal isOpen title="讓 TA 知道你的假期" onClose={() => choose(false)} footer={<div className="mx-auto grid w-full max-w-xs grid-cols-2 gap-3">
        <button onClick={() => choose(false)} className="flex min-h-11 items-center justify-center rounded-2xl bg-slate-100 px-3 py-3 text-center text-xs text-slate-600">我不需要該功能</button>
        <button onClick={() => choose(true)} className="flex min-h-11 items-center justify-center rounded-2xl bg-primary px-3 py-3 text-center text-sm font-bold text-white">去填寫</button>
    </div>}>
        <div className="space-y-4 text-sm leading-relaxed text-slate-600">
            <p>選擇你生活的國家／地區，假期或調休補班當天，在你的使用者資訊裡添一句提醒。聊天、見面等共用這份資訊的場景都能感知。</p>
            <div className="rounded-2xl bg-slate-50 p-4 text-slate-700">例如：今天是{userProfile.name || '你'}所在地的中秋假期，實際休息以自己的日程為準。</div>
            <p>普通日期不額外提示，也不會預設你一定放假。不需要的話可以直接關閉，以後仍可在「設定 → 擴充套件連線 → 即時感知」開啟。</p>
        </div>
    </Modal>;
}
