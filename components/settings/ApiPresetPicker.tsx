import { ApiInput } from './ApiInput';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiPreset } from '../../types';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './apiPresets.css';
import SettingsSelect from './SettingsSelect';

const groupOf = (preset: ApiPreset) => preset.group?.trim() || '未分组';

export default function ApiPresetPicker({ presets, activePresetId, children, onDismiss, label = '目前預設', emptyLabel = '自訂設定 · 選擇預設', helpText = '點一下套用，長按編輯。' }: {
  presets: ApiPreset[];
  activePresetId?: string | null;
  label?: string;
  emptyLabel?: string;
  helpText?: string;
  /** When mounted by a shortcut the caller supplies the trigger and owns dismissal. */
  onDismiss?: () => void;
  children: (preset: ApiPreset, close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(!!onDismiss);
  // Mount the input only after a search request so credential autofill cannot filter the initial list.
  const [query, setQuery] = useState<string | null>(null);
  const [group, setGroup] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { active, groups, sorted } = useMemo(() => {
    const collator = new Intl.Collator('zh-CN', { numeric: true });
    const groups = [...new Set(presets.map(groupOf))].sort((a, b) =>
      a === b ? 0 : a === '未分组' ? 1 : b === '未分组' ? -1 : collator.compare(a, b));
    const rank = new Map(groups.map((name, i) => [name, i]));
    const sorted = [...presets].sort((a, b) => rank.get(groupOf(a))! - rank.get(groupOf(b))! || collator.compare(a.name, b.name));
    return { active: presets.find(p => p.id === activePresetId), groups, sorted };
  }, [presets, activePresetId]);
  const filtered = useMemo(() => {
    if (!open) return [];
    const term = (query ?? '').trim().toLocaleLowerCase();
    return sorted.filter(p => (!group || groupOf(p) === group) && p.name.toLocaleLowerCase().includes(term));
  }, [open, sorted, group, query]);
  const close = () => { setOpen(false); onDismiss?.(); };
  const back = () => {
    if (document.activeElement === search.current) { search.current?.blur(); dialog.current?.focus(); }
    else close();
    return true;
  };
  useLocalBackHandler(back, 100, open);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    element.showModal();
    element.focus();
    return () => { element.close(); trigger.current?.focus({ preventScroll: true }); };
  }, [open]);
  return <>
    {!onDismiss && <button ref={trigger} type="button" className="api-preset-trigger" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setQuery(null); setGroup(''); setOpen(true); }}>
      <span className="api-preset-trigger-label">{label}</span>
      <span className="api-preset-trigger-value">{active ? `${active.group?.trim() || '未分組'} · ${active.name}` : emptyLabel}</span>
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none"><path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="1.5" /></svg>
    </button>}
    {open && <dialog ref={dialog} tabIndex={-1} autoFocus className="api-preset-dialog api-preset-library" aria-labelledby="api-preset-title"
      onKeyDownCapture={event => { if (event.key === 'Escape' && !(event.target as HTMLElement).closest('[data-settings-select-open]')) { event.preventDefault(); event.stopPropagation(); back(); } }}
      onCancel={event => { event.preventDefault(); back(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="api-preset-sheet" onPointerDown={event => {
        if (document.activeElement === search.current && event.target !== search.current) search.current?.blur();
      }}>
        <header><h3 id="api-preset-title">選擇預設 <span>{presets.length}</span></h3><button type="button" onClick={close}>關閉</button></header>
        <p id="api-preset-help" className="api-preset-help">{helpText}</p>
        <div className="api-preset-tools">
          <div className="api-preset-search">
            {query === null ? (
              <button type="button" onClick={() => setQuery('')}>搜尋預設名稱</button>
            ) : (
              <ApiInput ref={search} type="search" autoFocus name="preset-name-search"
                aria-label="搜尋所有預設" value={query} placeholder="搜尋預設名稱"
                onChange={event => { setQuery(event.target.value); setGroup(''); }}
                onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { search.current?.blur(); dialog.current?.focus(); } }} />
            )}
          </div>
          <div className="api-preset-filter">
            <SettingsSelect label="分組" value={group} onChange={next => { setQuery(null); setGroup(next); }} options={[{ value: '', label: '所有分組' }, ...groups.map(name => ({ value: name, label: name === '未分组' && !presets.some(preset => preset.group?.trim() === name) ? '未分組' : name }))]} />
          </div>
        </div>
        <div className="api-preset-results" key={`${query ?? ''}:${group}`}>
          {filtered.map(preset => <div key={preset.id} className="api-preset-row">{children(preset, close)}</div>)}
          {!filtered.length && <p className="api-preset-empty" role="status">沒有符合的預設</p>}
        </div>
      </div>
    </dialog>}
  </>;
}
