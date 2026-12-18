import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DATE_STYLE_PRESETS, dateStyleDisplayCopy } from '../../utils/dateStylePresets';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import './dateWriting.css';

const DESCRIPTIONS: Record<string, string> = {
    cinematic: '像電影鏡頭一樣，用動作、光影和現場聲響帶出情緒。',
    plain: '乾淨克制、少修飾，把沒說出口的心意留在日常小事裡。',
    lyrical: '細寫流動的心緒，溫柔有餘韻，酸澀時也不過分煽情。',
    playful: '吐槽、互懟和意外笑點接連出現，輕快中帶著護短。',
    intense: '情緒濃烈、心理貼近，讓欲言又止和失態更有分量。',
    syrup: '從熟稔的日常、笨拙的鄭重和不自覺的偏愛裡透出甜意。',
    dark_comedy: '用一本正經的語氣寫荒誕事，黑暗與好笑並存。',
    suspense: '陰冷氣氛、細節疑點和懸念慢慢積累，平靜裡藏著不安。',
    drama: '對白裡有試探和較量，選擇有代價，關係與局勢一起變化。',
    slice_of_life: '想到哪兒聊到哪兒，有碎碎念、有接話，像熟人在身邊閒聊。',
};

export default function DateStylePicker({ value, onChange, compact = false, dark = false }: {
    value?: string; onChange: (id: string) => void; compact?: boolean; dark?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const selected = DATE_STYLE_PRESETS.find(style => style.id === value) || DATE_STYLE_PRESETS[0];
    const display = dateStyleDisplayCopy(selected);
    const trigger = useRef<HTMLButtonElement>(null);
    return <>
        <button ref={trigger} type="button" aria-label={compact ? '選擇陪伴文風' : '本次寫作風格'} aria-haspopup="dialog" aria-expanded={open}
            data-style-value={selected.id} className={compact ? 'date-entry__style-trigger' : 'date-writing__style-trigger'} onClick={() => setOpen(true)}>
            {compact ? display.label : <span><strong>{display.label}</strong><small>{display.subtitle}</small></span>}
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m8 5 5 5-5 5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {open && <StyleDialog selectedId={selected.id} dark={dark} onSelect={id => { onChange(id); setOpen(false); }} onClose={() => setOpen(false)} restoreFocus={() => trigger.current?.focus({ preventScroll: true })} />}
    </>;
}

function StyleDialog({ selectedId, dark, onSelect, onClose, restoreFocus }: {
    selectedId: string; dark: boolean; onSelect: (id: string) => void; onClose: () => void; restoreFocus: () => void;
}) {
    const panel = useRef<HTMLDivElement>(null);
    const restore = useRef(restoreFocus);
    const [query, setQuery] = useState('');
    const searchable = (text: string) => text.toLowerCase().replace(/日式/g, '日系').replace(/文学|文风|风格/g, '').trim();
    const styles = DATE_STYLE_PRESETS.filter(style => searchable(`${dateStyleDisplayCopy(style).title} ${style.title} ${style.hint}`).includes(searchable(query)));
    useLocalBackHandler(() => { onClose(); return true; }, 70);
    useEffect(() => {
        panel.current?.focus({ preventScroll: true });
        const selected = panel.current?.querySelector<HTMLElement>('[aria-selected="true"]');
        selected?.scrollIntoView?.({ block: 'nearest' });
        return () => restore.current();
    }, []);
    return createPortal(<div className={`date-style-overlay${dark ? ' date-style-overlay--dark' : ''}`} onClick={event => { event.stopPropagation(); onClose(); }}>
        <div ref={panel} role="dialog" aria-modal="true" aria-label="選擇寫作風格" tabIndex={-1} className="date-style-panel" onClick={event => event.stopPropagation()} onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
            if (event.key !== 'Tab') return;
            const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, input'));
            const index = fields.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && index <= 0) { event.preventDefault(); fields.at(-1)?.focus(); }
            else if (!event.shiftKey && (index < 0 || index === fields.length - 1)) { event.preventDefault(); fields[0]?.focus(); }
        }}>
            <header className="date-style-header"><div><h3>寫作風格</h3><p>十套文風，按文學偏好選擇</p></div><button type="button" aria-label="關閉文風選擇" onClick={onClose}><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg></button></header>
            <input aria-label="搜尋文風" className="date-style-search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜尋日式、哥特、日常……" />
            <div role="listbox" aria-label="文風列表" className="date-style-list" onKeyDown={event => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
                const index = options.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
                options[next]?.focus();
            }}>
                {styles.map(style => <button key={style.id} type="button" role="option" aria-selected={style.id === selectedId} aria-label={dateStyleDisplayCopy(style).title} data-style-id={style.id} className="date-style-option" onClick={() => onSelect(style.id)}>
                    <span className="date-style-option__title"><strong>{dateStyleDisplayCopy(style).label}</strong><span aria-hidden="true">{style.id === selectedId ? '✓' : ''}</span></span>
                    <span className="date-style-option__literature">{dateStyleDisplayCopy(style).subtitle}</span>
                    <span className="date-style-option__description">{DESCRIPTIONS[style.id]}</span>
                </button>)}
                {styles.length === 0 && <p role="status" className="date-style-empty">沒有匹配的文風，試試其他關鍵詞。</p>}
            </div>
            <p className="date-style-footer">選擇即應用，角色設定與人稱保持不變。</p>
        </div>
    </div>, document.body);
}
