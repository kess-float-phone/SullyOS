import React, { useMemo, useState } from 'react';
import {
  CHANNEL_LABELS,
  SHARE_LIMIT_LABELS,
  WORLD_LABELS,
  buildWorldCognitionPreview,
  diffWorldCognition,
  normalizeWorldCognition,
  resolveWorldCognitionScope,
  type WorldCognitionChannel,
  type WorldCognitionRule,
  type WorldCognitionSettings,
  type WorldCognitionShareLimit,
  type WorldCognitionWorld,
} from '../../utils/worldCognition';

/**
 * 世界認知編輯器第一期 A：本地表單＋範圍解析＋唯讀差異預覽。
 * 不接提示組裝、不自動影響線上生成；儲存只寫角色設定欄位。
 */
export default function WorldCognitionEditor({ characterId, value, onChange }: {
  characterId: string;
  value?: WorldCognitionSettings;
  onChange: (next: WorldCognitionSettings | undefined) => void;
}) {
  const saved = useMemo(() => normalizeWorldCognition(value), [value]);
  const [draft, setDraft] = useState<WorldCognitionSettings>(saved);
  const [previewWorld, setPreviewWorld] = useState<WorldCognitionWorld>('original');
  const [previewChannel, setPreviewChannel] = useState<WorldCognitionChannel>('app-private');
  React.useEffect(() => { setDraft(saved); }, [characterId]); // 切角色時重置草稿，不跨角色帶入

  const scope = { characterId, world: previewWorld, channel: previewChannel };
  const resolved = resolveWorldCognitionScope(draft, scope);
  const preview = buildWorldCognitionPreview(draft, scope);
  const diff = diffWorldCognition(saved, draft);
  const dirty = diff.added.length + diff.changed.length + diff.removed.length > 0;

  const patchRule = (id: string, patch: Partial<WorldCognitionRule>) =>
    setDraft((d) => ({ ...d, rules: d.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
  const addRule = () =>
    setDraft((d) => ({
      ...d,
      rules: [...d.rules, {
        id: `wc-${Date.now().toString(36)}-${d.rules.length + 1}`,
        name: '', world: previewWorld, knownFacts: '', understanding: '',
        channels: [], shareLimit: 'private', sourceNote: '',
      }],
    }));
  const save = () => onChange(draft.rules.length ? normalizeWorldCognition(draft) : undefined);

  const inputCls = 'w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-sm text-slate-700 border border-slate-200 outline-none focus:ring-1 focus:ring-primary/30';
  const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';

  return (
    <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-4">
      <div>
        <p className="text-xs font-bold text-slate-700">世界認知</p>
        <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
          分清角色原作／架空世界、糯米小手機與現實事件。第一期只做本地編輯與預覽，
          尚未接入生成，不會自動影響聊天、群聊或公開發文；沒有規則時維持原本行為。
        </p>
      </div>

      {draft.rules.map((rule) => (
        <div key={rule.id} className="border-t border-slate-100 pt-3 space-y-3">
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <label className={labelCls}>名稱</label>
              <input className={inputCls} value={rule.name} placeholder="例如：原作世界的基本設定"
                onChange={(e) => patchRule(rule.id, { name: e.target.value })} />
            </div>
            <button type="button" className="px-3 py-2.5 rounded-2xl bg-slate-50 text-xs text-slate-500 shrink-0"
              onClick={() => setDraft((d) => ({ ...d, rules: d.rules.filter((r) => r.id !== rule.id) }))}>
              刪除
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>世界</label>
              <select className={inputCls} value={rule.world}
                onChange={(e) => patchRule(rule.id, { world: e.target.value as WorldCognitionWorld })}>
                {(Object.keys(WORLD_LABELS) as WorldCognitionWorld[]).map((w) => (
                  <option key={w} value={w}>{WORLD_LABELS[w]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>分享上限</label>
              <select className={inputCls} value={rule.shareLimit}
                onChange={(e) => patchRule(rule.id, { shareLimit: e.target.value as WorldCognitionShareLimit })}>
                {(Object.keys(SHARE_LIMIT_LABELS) as WorldCognitionShareLimit[]).map((s) => (
                  <option key={s} value={s}>{SHARE_LIMIT_LABELS[s]}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>已知事實</label>
            <textarea className={`${inputCls} resize-none`} rows={2} value={rule.knownFacts}
              placeholder="這個世界裡確定成立的事"
              onChange={(e) => patchRule(rule.id, { knownFacts: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>角色如何理解／不知道</label>
            <textarea className={`${inputCls} resize-none`} rows={2} value={rule.understanding}
              placeholder="角色對此的理解，以及不知道、不該假裝知道的部分"
              onChange={(e) => patchRule(rule.id, { understanding: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>可用場景（不勾＝全部場景，仍受分享上限限制）</label>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(CHANNEL_LABELS) as WorldCognitionChannel[]).map((c) => {
                const on = rule.channels.includes(c);
                return (
                  <button key={c} type="button" aria-pressed={on}
                    className={`px-2.5 py-1.5 rounded-full text-[11px] ${on ? 'bg-primary text-white' : 'bg-slate-50 text-slate-500 border border-slate-200'}`}
                    onClick={() => patchRule(rule.id, {
                      channels: on ? rule.channels.filter((x) => x !== c) : [...rule.channels, c],
                    })}>
                    {CHANNEL_LABELS[c]}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label className={labelCls}>來源標示</label>
            <input className={inputCls} value={rule.sourceNote}
              placeholder="留空＝使用者設定（未核對）；已核對來源請簡短註明"
              onChange={(e) => patchRule(rule.id, { sourceNote: e.target.value })} />
          </div>
        </div>
      ))}

      <button type="button" onClick={addRule}
        className="w-full py-2.5 rounded-2xl bg-slate-50 text-xs text-slate-600 border border-dashed border-slate-200">
        ＋ 新增規則
      </button>

      <div className="border-t border-slate-100 pt-3 space-y-2">
        <p className="text-xs font-bold text-slate-700">範圍預覽（唯讀）</p>
        <div className="grid grid-cols-2 gap-2">
          <select className={inputCls} aria-label="預覽世界" value={previewWorld}
            onChange={(e) => setPreviewWorld(e.target.value as WorldCognitionWorld)}>
            {(Object.keys(WORLD_LABELS) as WorldCognitionWorld[]).map((w) => (
              <option key={w} value={w}>{WORLD_LABELS[w]}</option>
            ))}
          </select>
          <select className={inputCls} aria-label="預覽場景" value={previewChannel}
            onChange={(e) => setPreviewChannel(e.target.value as WorldCognitionChannel)}>
            {(Object.keys(CHANNEL_LABELS) as WorldCognitionChannel[]).map((c) => (
              <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
            ))}
          </select>
        </div>
        {resolved.length === 0
          ? <p className="text-[11px] text-slate-400">尚無規則，此情境維持原本行為。</p>
          : resolved.map(({ rule, applicable, reason }) => (
            <p key={rule.id} className="text-[11px] leading-relaxed text-slate-500">
              {applicable ? '✓' : '—'} {rule.name.trim() || '未命名規則'}
              {!applicable && <span className="text-slate-400">（{reason}）</span>}
            </p>
          ))}
        {preview && (
          <pre className="whitespace-pre-wrap rounded-2xl bg-slate-50 border border-slate-100 p-3 text-[11px] leading-relaxed text-slate-600">{preview}</pre>
        )}
      </div>

      {dirty && (
        <p className="text-[11px] text-slate-500">
          未儲存差異：
          {diff.added.length > 0 && `新增 ${diff.added.join('、')}；`}
          {diff.changed.length > 0 && `修改 ${diff.changed.join('、')}；`}
          {diff.removed.length > 0 && `移除 ${diff.removed.join('、')}；`}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={!dirty}
          className="flex-1 py-2.5 rounded-2xl bg-primary text-white text-xs font-bold disabled:opacity-40">
          儲存世界認知
        </button>
        <button type="button" onClick={() => setDraft(saved)} disabled={!dirty}
          className="px-4 py-2.5 rounded-2xl bg-slate-50 text-xs text-slate-500 disabled:opacity-40">
          還原
        </button>
      </div>
    </div>
  );
}
