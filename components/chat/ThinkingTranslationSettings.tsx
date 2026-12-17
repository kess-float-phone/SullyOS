import React from 'react';
import type { ApiPreset, DialogueApiConfig } from '../../types';
import { describeDialogueApi } from '../../utils/characterApi';
import ApiSlotEditor from '../settings/ApiSlotEditor';

export default function ThinkingTranslationSettings({ value, dialogueApi, presets, onChange }: {
    value?: DialogueApiConfig;
    dialogueApi: DialogueApiConfig;
    presets?: ApiPreset[];
    onChange: (api: DialogueApiConfig | undefined) => void;
    onAddPreset?: (name: string, api: DialogueApiConfig) => void;
}) {
    return (
        <section className="thinking-translation-settings">
            <div className="thinking-setting-heading mb-2">
                <h3>翻譯 API</h3>
            </div>
            <ApiSlotEditor
                slotName="心象翻譯"
                value={value}
                onCommit={(next) => onChange(next)}
                followButtonLabel="清空並回退主 API"
                followSummary={describeDialogueApi(dialogueApi, presets)}
                globalScopeNotice="全域共用 · 所有角色共用，譯文儲存後不重複呼叫"
                helperText="長按心象卡片選擇翻譯時呼叫。未單獨配置時預設回退使用主對話 API；也可繫結便宜模型預設。"
                meta={{ appId: 'chat', appName: '心象翻譯' }}
            />
        </section>
    );
}
