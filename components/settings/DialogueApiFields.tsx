import { ApiInput, ApiSecretInput } from './ApiInput';
import React, { useEffect, useRef, useState } from 'react';
import SettingsSelect from './SettingsSelect';
import ModelPicker from './ModelPicker';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './dialogueApiFields.css';
import type { DialogueApiConfig } from '../../types';
import { llmApiType } from '../../utils/llmEndpoint';

export default function DialogueApiFields({
  value,
  onChange,
  fetchModels,
  isLoadingModels,
  models = [],
  onSelectModel,
  onUrlBlur,
  onFieldBlur,
}: {
  value: DialogueApiConfig;
  onChange: (patch: Partial<DialogueApiConfig>) => void;
  fetchModels: () => Promise<boolean | undefined>;
  isLoadingModels: boolean;
  models?: string[];
  onSelectModel: (model: string) => void;
  onUrlBlur?: () => void;
  onFieldBlur?: () => void;
}) {
  const {
    baseUrl: localUrl,
    apiKey: localKey,
    model: localModel,
    stream: localStream = false,
    temperature: localTemperature = 0.85,
  } = value;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const pickerVersion = useRef(0);
  const openPicker = () => {
    pickerVersion.current++;
    setModelDraft(localModel);
    setPickerOpen(true);
  };
  const closePicker = () => setPickerOpen(false);
  useLocalBackHandler(() => { closePicker(); return true; }, 110, pickerOpen);
  useEffect(() => {
    if (!pickerOpen) return;
    const element = dialog.current!;
    // React 18 的 autoFocus 不会写成 DOM 属性，showModal() 就会把焦点交给第一个输入框，
    // 手机上一点开就弹输入法、弹窗被挤到只剩一行。焦点先落在弹窗本身，要手输模型名时再点输入框。
    element.setAttribute('autofocus', '');
    element.showModal();
    element.focus({ preventScroll: true });
    return () => {
      element.close();
      modelButton.current?.focus({ preventScroll: true });
    };
  }, [pickerOpen]);
  const [showApiAdvanced, setShowApiAdvanced] = useState(false);
  const setLocalUrl = (baseUrl: string) => onChange({ baseUrl });
  const setLocalKey = (apiKey: string) => onChange({ apiKey });
  const setLocalTemperature = (temperature: number) => onChange({ temperature });
  const currentApiType = llmApiType(value);
  const modelLabel = Array.from(localModel || '選擇模型…');
  const midpoint = Math.ceil(modelLabel.length / 2);

  return (
    <div className="dialogue-api-fields text-slate-800">
      <div className="api-field-row"><span>API 類型</span>
        <SettingsSelect label="API 類型" value={currentApiType} onChange={next => {
          const nextType = next as 'openai' | 'anthropic';
          const patch: Partial<DialogueApiConfig> = { apiType: nextType };
          if (nextType === 'anthropic' && typeof value.temperature === 'number' && value.temperature > 1) patch.temperature = 1;
          onChange(patch);
        }} options={[{ value: 'openai', label: 'OpenAI 相容', description: '適用於支援 OpenAI 格式的 API' }, { value: 'anthropic', label: 'Anthropic 原生 Messages', description: '適用於原生 Messages API' }]} />
      </div>
      {currentApiType === 'anthropic' && (
        <p className="text-[10px] text-slate-400 leading-relaxed">
          直接連線到服務商，啟用 5 分鐘的提示詞快取。首次寫入也會計費，能否重複使用取決於模型、長度和開頭是否相同。可填服務網址、/v1 或完整的 /v1/messages。Worker 自動更新後，主動消息 2.0 不必手動重新連線。
        </p>
      )}
      <div className="api-field-row" data-api-field="base-url">
        <label>URL</label>
        <ApiInput
          type="text"
          value={localUrl}
          onChange={(e) => setLocalUrl(e.target.value)}
          onBlur={() => {
            onUrlBlur?.();
            onFieldBlur?.();
          }}
          placeholder="https://..."
          className="w-full bg-white/80 text-slate-800 border border-slate-200/80 rounded-xl px-3 py-2 text-sm font-mono placeholder:text-slate-400 focus:bg-white transition-all"
        />
      </div>

      <div className="api-field-row">
        <label>Key</label>
        <ApiSecretInput
          value={localKey}
          onApply={next => setLocalKey(next)}
          placeholder="sk-...（不需金鑰的本機模型可留空）"
          className="w-full bg-white/80 text-slate-800 border border-slate-200/80 rounded-xl px-3 py-2 text-sm font-mono placeholder:text-slate-400 focus:bg-white transition-all"
        />
      </div>

      <div className="pt-1">
        <button
          type="button"
          onClick={() => setShowApiAdvanced((v) => !v)}
          className="text-[10px] text-slate-400 hover:text-slate-600 transition-colors flex items-center gap-1 pl-1 active:scale-95"
        >
          <span>進階設定</span>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 20 20"
            fill="currentColor"
            className={`w-2.5 h-2.5 transition-transform ${showApiAdvanced ? 'rotate-180' : ''}`}
          >
            <path
              fillRule="evenodd"
              d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
              clipRule="evenodd"
            />
          </svg>
        </button>
        {showApiAdvanced && (
          <div className="mt-2 pl-2 border-l-2 border-slate-100 space-y-3 py-2">
            <p className="text-[10px] text-slate-400 leading-relaxed">
              通常不必調整。若 API 有輸出或串流限制，請依服務商的說明設定。
            </p>
            <label className="block text-[10px] text-slate-500">
              私聊每次回覆的 Token 上限（max_tokens）
              <input
                type="number"
                min={1}
                step={1}
                value={value.maxTokens ?? ''}
                placeholder="沿用全域設定，預設 8000"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    onChange({ maxTokens: undefined });
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isSafeInteger(n) && n > 0) onChange({ maxTokens: n });
                }}
                onBlur={() => onFieldBlur?.()}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white text-slate-800 px-3 py-2 text-sm"
              />
              <span className="block mt-1 text-[9px] text-slate-400 leading-relaxed">
                限制單次回覆的長度，不影響讀取的聊天記錄則數。設太小可能截斷回覆。若輸入太長，請縮小讀取範圍或先整理記憶。
              </span>
            </label>
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[10px] text-slate-500">串流輸出 (Stream)</span>
                <p className="text-[9px] text-slate-400 mt-0.5">只有 API 要求時才開啟</p>
              </div>
              <button
                type="button"
                onClick={() => onChange({ stream: !localStream })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${localStream ? 'bg-primary' : 'bg-slate-200'}`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${localStream ? 'translate-x-4' : 'translate-x-0.5'}`}
                />
              </button>
            </div>
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-500">溫度 (Temperature)</span>
                <span className="text-[10px] font-mono text-slate-500">{localTemperature.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max={currentApiType === 'anthropic' ? '1' : '2'}
                step="0.05"
                value={localTemperature}
                onChange={(e) => setLocalTemperature(parseFloat(e.target.value))}
                onBlur={() => onFieldBlur?.()}
                onMouseUp={() => onFieldBlur?.()}
                onTouchEnd={() => onFieldBlur?.()}
                className="w-full accent-slate-500 mt-1"
              />
              <p className="text-[9px] text-slate-400 mt-0.5">預設 0.85。只對支援此設定的模型有效。</p>
            </div>
          </div>
        )}
      </div>

      <div className="api-field-row">
        <span>模型</span>
        <div className="min-w-0">
          <button ref={modelButton} type="button" aria-label="模型" aria-haspopup="dialog" aria-expanded={pickerOpen}
            title={localModel || '選擇模型…'} onClick={openPicker}
            className="w-full min-h-10 bg-white/80 border border-slate-200/80 rounded-xl px-3 py-2 text-sm text-slate-700 flex justify-between items-center gap-2 active:bg-white transition-all">
            <span className="flex min-w-0 flex-1 whitespace-nowrap font-mono text-left" dir="ltr">
              <span className="min-w-0 truncate">{modelLabel.slice(0, midpoint).join('')}</span>
              <span className="min-w-0 overflow-hidden" dir="rtl"><bdi dir="ltr">{modelLabel.slice(midpoint).join('')}</bdi></span>
            </span>
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 text-slate-400 shrink-0"><path d="m5 7 5 5 5-5-1-1-4 4-4-4z" /></svg>
          </button>
          <button
            type="button"
            onClick={async () => {
              const version = pickerVersion.current;
              if (await fetchModels() && version === pickerVersion.current) openPicker();
            }}
            disabled={isLoadingModels}
            className="mt-1 block ml-auto text-[10px] text-primary font-bold disabled:opacity-50"
          >
            {isLoadingModels ? '正在讀取…' : '重新整理模型清單'}
          </button>
        </div>
        {pickerOpen && (
          <dialog ref={dialog} aria-label="選擇模型" tabIndex={-1} autoFocus className="api-model-dialog"
            onCancel={event => { event.preventDefault(); closePicker(); }}
            onClick={event => { if (event.target === event.currentTarget) closePicker(); }}>
            <div className="api-model-sheet text-slate-800 px-6 py-6">
              <h3 className="text-lg font-bold text-center mb-4">選擇模型</h3>
              <ModelPicker availableModels={models} localModel={modelDraft} setLocalModel={setModelDraft}
                confirmModelPicker={model => { onSelectModel(model.trim()); closePicker(); }} />
              <button type="button" onClick={closePicker} className="mt-4 w-full py-3 bg-slate-100 text-slate-500 font-bold rounded-2xl">關閉</button>
            </div>
          </dialog>
        )}
      </div>
    </div>
  );
}
