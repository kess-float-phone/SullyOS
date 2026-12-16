import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ApiPreset, DialogueApiConfig, UserProfile } from '../../types';
import { getThinkingChainSettings, type ThinkingPromptCharacter } from '../../utils/thinkingChainPrompt';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import ThinkingTranslationSettings from './ThinkingTranslationSettings';
import './thinkingSettings.css';

interface Props {
    isOpen: boolean; onClose: () => void;
    character: ThinkingPromptCharacter;
    sharedPrompt?: UserProfile['thinkingChainPrompt'];
    onChangeCharacter: (patch: Partial<ThinkingPromptCharacter>) => void;
    onChangeSharedPrompt: (patch: NonNullable<UserProfile['thinkingChainPrompt']>) => void;
    translationApi?: DialogueApiConfig; dialogueApi?: DialogueApiConfig; apiPresets?: ApiPreset[];
    onChangeTranslationApi?: (api: DialogueApiConfig | undefined) => void;
    onAddApiPreset?: (name: string, api: DialogueApiConfig) => void;
}
const HELP_SEEN_KEY = 'os_thinking_help_seen_v1';

const ThinkingChainSettingsModal: React.FC<Props> = ({ isOpen, onClose, character, sharedPrompt, onChangeCharacter, onChangeSharedPrompt,
    translationApi, dialogueApi, apiPresets, onChangeTranslationApi, onAddApiPreset }) => {
    const value = getThinkingChainSettings(character, { thinkingChainPrompt: sharedPrompt });
    const [draftPrompt, setDraftPrompt] = useState(value.customPrompt);
    const changeScope = (scope: 'character' | 'space') => {
        if (scope === value.scope) return;
        // A native picker can change before the text field blurs. Save the draft to its original scope.
        if (scope === 'space') {
            onChangeCharacter({ thinkingChainPromptScope: scope, thinkingChainPromptMode: value.mode, thinkingChainCustomPrompt: draftPrompt });
            return;
        }
        if (draftPrompt !== value.customPrompt) onChangeSharedPrompt({ customPrompt: draftPrompt });
        const hasPersonalCopy = character.thinkingChainPromptMode !== undefined || !!character.thinkingChainCustomPrompt?.trim();
        onChangeCharacter(hasPersonalCopy ? { thinkingChainPromptScope: scope } : {
            thinkingChainPromptScope: scope, thinkingChainPromptMode: value.mode, thinkingChainCustomPrompt: draftPrompt,
        });
    };
    const editPrompt = (patch: NonNullable<UserProfile['thinkingChainPrompt']>) => {
        if (value.scope === 'space') onChangeSharedPrompt(patch);
        else onChangeCharacter({
            thinkingChainPromptScope: 'character',
            thinkingChainPromptMode: patch.mode ?? value.mode,
            ...(patch.customPrompt !== undefined ? { thinkingChainCustomPrompt: patch.customPrompt } : {}),
        });
    };
    const [helpOpen, setHelpOpen] = useState(false);
    const done = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    useEffect(() => { if (isOpen) setDraftPrompt(value.customPrompt || ''); }, [isOpen, value.scope, value.customPrompt]);
    useLayoutEffect(() => {
        if (!isOpen) return;
        try {
            setHelpOpen(localStorage.getItem(HELP_SEEN_KEY) !== '1');
            localStorage.setItem(HELP_SEEN_KEY, '1');
        } catch { setHelpOpen(true); }
    }, [isOpen]);
    const commitPrompt = () => { if (draftPrompt !== value.customPrompt) editPrompt({ customPrompt: draftPrompt }); };
    const close = () => { commitPrompt(); onClose(); };
    useLocalBackHandler(() => { close(); return true; }, 50, isOpen);
    useLayoutEffect(() => {
        if (!isOpen) return;
        const previous = document.activeElement as HTMLElement | null;
        done.current?.focus({ preventScroll: true });
        return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
    }, [isOpen]);
    if (!isOpen) return null;
    return <div className="thinking-settings-overlay" onClick={close}>
        <div ref={panel} role="dialog" aria-modal="true" aria-label="心象設定" className="thinking-settings-panel"
            onClick={event => event.stopPropagation()} onKeyDown={event => {
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
                if (event.key !== 'Tab') return;
                const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, summary') || []).filter(el => el.getClientRects().length);
                if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
                if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
            }}>
            <header className="thinking-settings-header"><h2>心象設定</h2><button ref={done} type="button" onClick={close}>完成</button></header>
            <div className="thinking-settings-content">
                <section>
                    <div className="thinking-setting-heading"><h3>显示心象</h3>
                        <button type="button" role="switch" aria-label="显示心象" aria-checked={value.enabled} className="thinking-switch" onClick={() => onChangeCharacter({ showThinkingChain: !value.enabled })}><span /></button>
                    </div>
                    <p className="thinking-setting-hint">關閉後不顯示新回覆的心象，舊記錄保留。</p>
                </section>
                {onChangeTranslationApi && dialogueApi && <ThinkingTranslationSettings value={translationApi} dialogueApi={dialogueApi}
                    presets={apiPresets} onChange={onChangeTranslationApi} onAddPreset={onAddApiPreset} />}
                <section>
                    <div className="thinking-setting-heading">
                        <h3><label htmlFor="thinking-prompt-scope">提示詞作用範圍</label></h3>
                        <select id="thinking-prompt-scope" value={value.scope}
                            onChange={event => changeScope(event.target.value === 'character' ? 'character' : 'space')}>
                            <option value="space">所有角色（共用）</option>
                            <option value="character">仅当前角色</option>
                        </select>
                    </div>
                    <p className="thinking-setting-hint">{value.scope === 'character'
                        ? '只編輯這個角色的提示詞。切回「所有角色」即可跟隨共用設定。'
                        : '修改會用於目前使用者空間中所有跟隨共用設定的角色。'}</p>
                </section>
                <section>
                    <div className="thinking-setting-heading">
                        <h3><label htmlFor="thinking-prompt-mode">心象提示詞</label></h3>
                        <select id="thinking-prompt-mode" value={value.mode === 'replace' ? 'replace' : 'append'}
                            onChange={event => editPrompt({ mode: event.target.value === 'replace' ? 'replace' : 'append' })}>
                            <option value="append">追加</option>
                            <option value="replace">替换默认提示词</option>
                        </select>
                    </div>
                    <p className="thinking-setting-hint">{value.mode === 'replace'
                        ? '只使用你填寫的心象提示詞。留空時不傳送心象提示詞。'
                        : '把下方內容加在預設心象提示詞之後。留空沿用預設。'}</p>
                    <textarea aria-label="自定义心象提示词" value={draftPrompt} onChange={event => setDraftPrompt(event.target.value)} onBlur={commitPrompt}
                        placeholder="比如：请用中文概括思考，多写一些感官细节…" />
                </section>
                <details className="thinking-help" open={helpOpen} onToggle={event => setHelpOpen(event.currentTarget.open)}>
                    <summary>關於心象與常見問題</summary>
                    <p>「心象」展示模型或渠道返回的思考文字。有些模型只提供摘要，不代表完整的內部思考，也不保證每輪都有。</p>
                    <p>這些文字可能是分析、規劃或自言自語，語氣不一定像角色臺詞。被識別為心象的文字與聊天正文分開儲存，不作為普通聊天記錄傳給下一輪。</p>
                    <p>關閉顯示不等於關閉模型推理，也不保證減少思考用量。卡片風格在「個性裝扮 → 心象」調整。</p>
                    <h4>開了卻沒有卡片？</h4>
                    <p>模型或渠道可能沒有返回可顯示的文字，摘要也可能比實際推理短。同一模型在別處有、這裡沒有時，可向渠道確認是否分別返回思考和正文。</p>
                    <h4>思考一直是英文？</h4>
                    <p>語言由模型和渠道決定，自訂提示詞不保證有效。長按心象可選擇「複製全文」或「翻譯成中文」；翻譯只處理這一條心象，保留原文，不改聊天正文。</p>
                    <h4>思考出現在聊天氣泡裡？</h4>
                    <p>先更新頁面，再試一次新回覆。如仍出現，請回饋完整模型名、是否串流，以及渠道是否將思考混入正文。無需清空歷史；關閉心象無法可靠隱藏沒有標記的正文。</p>
                </details>
            </div>
        </div>
    </div>;
};
export default ThinkingChainSettingsModal;
