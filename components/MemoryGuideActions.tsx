import React from 'react';
import { useOS } from '../context/OSContext';
import {
    hasGuideApi,
    hasGuideSecondaryApi,
    setGuideStep,
    setGuideUseMainApi,
    setVectorGuideSkipped,
    useFirstUseGuideStep,
    useGuideUseMainApi,
} from '../utils/firstUseGuide';

export function MainApiMemoryChoice() {
    const step = useFirstUseGuideStep();
    const useMainApi = useGuideUseMainApi();
    const { apiConfig, memoryPalaceConfig, updateMemoryPalaceConfig } = useOS();
    if (step !== 1) return null;
    const followingMain = useMainApi && !hasGuideApi(memoryPalaceConfig.lightLLM) && hasGuideApi(apiConfig);
    return <div className="mb-3 rounded-xl bg-white/80 p-3 text-xs leading-relaxed text-emerald-800">
        <button data-guide="use-main-api" type="button" disabled={!hasGuideApi(apiConfig)} className="font-bold underline disabled:opacity-40" onClick={() => {
            updateMemoryPalaceConfig({
                lightLLM: { baseUrl: '', apiKey: '', model: '' },
            });
            setGuideUseMainApi(true);
        }}>我想暫時只用主 API</button>
        {followingMain && <span className="ml-2 text-[11px] font-semibold text-emerald-700">已確認跟隨主 API</span>}
        <p className="mt-1">保持副 API 留空，自動跟隨設定中的主 API 整理記憶（後續主 API 換 Key 或換模型也會自動同步，消耗主 API 額度；之後也可隨時換成便宜模型）。</p>
    </div>;
}

export function SkipVectorMemoryChoice() {
    const step = useFirstUseGuideStep();
    const useMainApi = useGuideUseMainApi();
    const { apiConfig, memoryPalaceConfig } = useOS();
    if (step !== 1) return null;
    const canSkip = hasGuideSecondaryApi(memoryPalaceConfig.lightLLM, apiConfig, useMainApi);
    return <div className="mt-3 border-t border-violet-200 pt-3 text-xs leading-relaxed text-slate-600">
        <button type="button" disabled={!canSkip} className="font-bold text-violet-700 underline disabled:opacity-40" onClick={() => {
            setVectorGuideSkipped(true);
            setGuideStep(3);
        }}>暫時跳過向量記憶</button>
        <p className="mt-1">先完成上方副 API 的選擇即可跳過。跳過後繼續學習聊天，不開啟向量記憶和全自動記憶；之後可在「記憶宮殿」補配。</p>
    </div>;
}
