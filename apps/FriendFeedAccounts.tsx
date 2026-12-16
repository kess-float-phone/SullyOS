import React, {useState} from 'react';
import type {CharacterGroup, CharacterProfile} from '../types';
import FriendFeedCharacterPicker, {FriendFeedGroupedList} from './FriendFeedGroupedList';
import {createLocalId} from '../utils/localId.js';
import type {FriendFeedSettings, FriendIdentity} from '../utils/friendFeedSettings';
import FriendFeedUserAccounts from './FriendFeedUserAccounts';
import {packageHas} from '../utils/iosPackage';

const tags = (text: string) => text.split(/[,，、\n]/).map(t => t.trim()).filter(Boolean).slice(0, 8);
export default function FriendFeedAccounts({value, onChange, characters, groups = [], disabled, section}: {
    value: FriendFeedSettings; onChange: (next: FriendFeedSettings) => void; characters: CharacterProfile[]; groups?: CharacterGroup[]; disabled: boolean; section: 'profile' | 'weights' | 'accounts';
}) {
    const [selected, setSelected] = useState(characters[0]?.id || '');
    const [confirmingRemoveId, setConfirmingRemoveId] = useState<string | null>(null);
    const char = characters.find(c => c.id === selected) || characters[0];
    const identity = value.identities[char?.id] || {tags: [], accounts: []};
    const update = (patch: Partial<FriendIdentity>) => char && onChange({...value, identities: {...value.identities, [char.id]: {...identity, ...patch}}});
    return <>
        {section === 'profile' && <FriendFeedUserAccounts value={value} onChange={onChange} disabled={disabled}/>}
        {section === 'weights' && <section className="ff-preferences-section" tabIndex={-1} aria-label="重新整理與抽取">
            <p className="friend-feed-settings-hint">{packageHas('weibo')?'首頁先同步微博再生成動態，':''}留言區只重新整理目前貼文的討論。每次抽一位角色、抽一種內容，只呼叫這位角色的 API。數值越大越容易被抽中，0 表示不參與；角色權重也用於使用者留言後的接話。</p>
            <fieldset disabled={disabled} className="ff-weight-list"><legend>角色權重</legend>
                <FriendFeedGroupedList items={characters.map(c=>({...c,searchText:`${c.name} ${value.identities[c.id]?.nickname??''}`}))} groups={groups} label="角色權重" stateKey="角色权重" disabled={disabled} renderItem={c => <label key={c.id}><span>{c.name}</span><input aria-label={`${c.name}的抽取權重`} type="number" min={0} max={100}
                    value={value.characterWeights[c.id] ?? 10} onChange={e => onChange({...value, characterWeights: {...value.characterWeights, [c.id]: Math.max(0, Math.min(100, Number(e.target.value)))}})}/></label>}/>
                {!characters.length && <p>建立角色後即可設定。</p>}
            </fieldset>
            <fieldset disabled={disabled} className="ff-weight-list"><legend>內容權重</legend>
                {([['self', '角色本人'], ['related', '身邊的路人 / NPC'], ['stranger', '無關的陌生網友']] as const).map(([key, label]) => <label key={key}><span>{label}</span>
                    <input aria-label={`${label}的內容權重`} type="number" min={0} max={100} disabled={key !== 'self' && !value.npcEnabled}
                        value={value.contentWeights[key]} onChange={e => onChange({...value, contentWeights: {...value.contentWeights, [key]: Math.max(0, Math.min(100, Number(e.target.value)))}})}/></label>)}
            </fieldset>
            <p className="friend-feed-settings-hint">留言可有 3–6 位路人。關閉路人串場後，只抽角色本人{packageHas('weibo')?'；全部設為 0 時只同步微博':''}。</p>
        </section>}
        {section === 'accounts' && <section className="ff-preferences-section" data-setup-section="accounts" tabIndex={-1} aria-label="角色帳號">
            <p className="friend-feed-settings-hint">每位角色有一個主號、最多三個小號。填寫各帳號的用途，角色會自己選用；發文和留言都記到原角色的上下文。</p>
            {char && <><FriendFeedCharacterPicker characters={characters} groups={groups} label="編輯角色帳號" directoryStateKey="编辑角色账号列表" value={char.id} onChange={(id) => { setSelected(id); setConfirmingRemoveId(null); }} disabled={disabled}/>
                <label className="ff-setting-field">主號網名<input aria-label="角色主號網名" value={identity.nickname||''} maxLength={40} disabled={disabled} placeholder={char.name} onChange={e=>update({nickname:e.target.value})}/></label>
                <label className="ff-setting-field">主號公開簡介<textarea value={identity.bio||''} maxLength={1000} rows={2} disabled={disabled} placeholder="看到這個帳號的人都能讀到。" onChange={e=>update({bio:e.target.value})}/></label>
                <label className="ff-setting-field">主號用途與身分<textarea value={identity.purpose||''} maxLength={300} rows={2} disabled={disabled} placeholder="只有角色本人會看到，用來決定這個帳號怎麼發文。" onChange={e=>update({purpose:e.target.value})}/></label>
                <label className="ff-setting-field">主號話題 / 俱樂部<input key={`${char.id}:${identity.tags.join(',')}`} disabled={disabled} defaultValue={identity.tags.join('，')} maxLength={240}
                    placeholder="咖啡師，夜貓子，攝影" onBlur={e => update({tags: tags(e.target.value)})}/></label>
                {identity.accounts.map((account, index) => <fieldset className="ff-account-editor" key={account.id} disabled={disabled}>
                    <legend>小號 {index + 1}</legend>
                    <label className="ff-setting-field">帳號名<input value={account.name} maxLength={40} required onChange={e => update({accounts: identity.accounts.map(a => a.id === account.id ? {...a, name: e.target.value} : a)})}/></label>
                    <label className="ff-setting-field">用途與身分<textarea value={account.purpose} maxLength={300} rows={2} placeholder="例如：工作帳號，只發工作內容；匿名帳號，不透露主帳號身分。"
                        onChange={e => update({accounts: identity.accounts.map(a => a.id === account.id ? {...a, purpose: e.target.value} : a)})}/></label>
                    <label className="ff-setting-field">公開簡介<textarea value={account.bio||''} maxLength={1000} rows={2} placeholder="這段簡介會公開；上方的用途與身分只給角色本人看。" onChange={e=>update({accounts:identity.accounts.map(a=>a.id===account.id?{...a,bio:e.target.value}:a)})}/></label>
                    <label className="ff-setting-field">標籤<input key={account.tags.join(',')} defaultValue={account.tags.join('，')} maxLength={240} placeholder="用逗號分開"
                        onBlur={e => update({accounts: identity.accounts.map(a => a.id === account.id ? {...a, tags: tags(e.target.value)} : a)})}/></label>
                    {confirmingRemoveId === account.id ? (
                        <div className="ff-setting-actions">
                            <button className="ff-setting-button ff-setting-secondary" type="button" onClick={() => { setConfirmingRemoveId(null); update({accounts: identity.accounts.filter(a => a.id !== account.id)}); }}>確認移除小號</button>
                            <button className="ff-setting-link" type="button" onClick={() => setConfirmingRemoveId(null)}>取消</button>
                        </div>
                    ) : (
                        <button className="ff-setting-link" type="button" onClick={() => setConfirmingRemoveId(account.id)}>移除這個小號</button>
                    )}
                </fieldset>)}
                <button className="ff-setting-button ff-setting-secondary" type="button" disabled={disabled || identity.accounts.length >= 3}
                    onClick={() => update({accounts: [...identity.accounts, {id: createLocalId(), name: `未命名账号 ${identity.accounts.length + 1}`, purpose: '', tags: []}]})}>新增小號 · {identity.accounts.length}/3</button>
                <p className="friend-feed-settings-hint">小號是App 裡的社群身分，不會註冊真實微博帳號。移除小號保留已發布的內容和記憶。</p>
                <p className="friend-feed-settings-hint">相同標籤就是共同話題，例如攝影、咖啡、夜貓子。留言區優先抽聯絡人或同話題角色；同話題不代表已經認識，也不會隔離首頁。路人仍只從本次抽中角色的上下文衍生，或作為純陌生網友出現。</p>
            </>}
        </section>}
    </>;
}
