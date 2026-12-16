import React, {useState} from 'react';
import {Check, MagnifyingGlass, MapPin, PencilSimple} from '@phosphor-icons/react';
import type {CharacterProfile} from '../../types';
import {isImageValue, useBlobRefUrl} from '../../utils/blobRef';
import './characterAwarenessSettings.css';

type Character = Pick<CharacterProfile, 'id'|'name'|'avatar'>;
const searchable = (value: string) => value.normalize('NFKC').toLocaleLowerCase();
function Avatar({character}: {character: Character}) {
    const url = useBlobRefUrl(isImageValue(character.avatar) ? character.avatar : undefined);
    const [failed, setFailed] = useState<string>();
    return <span className="ca-avatar" aria-hidden="true">{url && failed !== url
        ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setFailed(url)}/>
        : !isImageValue(character.avatar) && character.avatar || Array.from(character.name || '友')[0]}</span>;
}
function CharacterList({characters, children}: {characters: Character[]; children: (char: Character)=>React.ReactNode}) {
    const [query, setQuery] = useState(''), [limit, setLimit] = useState(40);
    const words = searchable(query).trim().split(/\s+/).filter(Boolean);
    const filtered = characters.filter(c=>words.every(word=>searchable(c.name).includes(word)));
    return <><label className="ca-search"><MagnifyingGlass size={17}/><input type="search" aria-label="搜尋角色" placeholder="搜尋角色名字" value={query} onChange={e=>{setQuery(e.target.value);setLimit(40);}}/></label>
        <div className="ca-list">{filtered.slice(0,limit).map(c=><React.Fragment key={c.id}>{children(c)}</React.Fragment>)}</div>
        {!filtered.length&&<p className="ca-empty">{characters.length?'沒有找到這個名字，換個關鍵詞試試。':'新增角色後，就可以在這裡設定。'}</p>}
        {filtered.length>limit&&<button type="button" className="ca-more" onClick={()=>setLimit(v=>v+40)}>顯示更多角色（還有 {filtered.length-limit} 位）</button>}</>;
}

export function CharacterLocationAudience({characters, value, onChange}: {characters: Character[]; value?: string[]; onChange:(ids:string[]|undefined)=>void}) {
    const all = value === undefined;
    const selected = new Set(value || []);
    const count = characters.filter(c=>selected.has(c.id)).length;
    return <div className="character-awareness" aria-label="可查看定位的角色">
        <div className="ca-intro"><span className="ca-symbol"><MapPin size={23}/></span><h3>把位置分享給誰</h3><p>只向你允許的角色提供本次位置。<br/>隱藏地點規則對所有角色生效。</p></div>
        <div className="ca-segments" aria-label="定位分享範圍"><button type="button" aria-pressed={all} onClick={()=>onChange(undefined)}>所有角色</button><button type="button" aria-pressed={!all} onClick={()=>{if(all)onChange([]);}}>只分享給選取的角色</button></div>
        {all?<p className="ca-note">目前及之後新增的角色都可見。想單獨授權，請選擇「只分享給選取的角色」。</p>:<>
            <div className="ca-list-heading"><strong>已選 {count} / {characters.length}</strong><div><button type="button" onClick={()=>onChange(characters.map(c=>c.id))}>全選</button><button type="button" onClick={()=>onChange([])}>清空</button></div></div>
            {!count&&<p className="ca-note">尚未選取任何角色。儲存後，聊天不會取得或傳送你的位置。</p>}
            <CharacterList characters={characters}>{c=><label className="ca-row" data-selected={selected.has(c.id)}><Avatar character={c}/><span className="ca-name">{c.name}</span><input type="checkbox" aria-label={`向${c.name}分享定位`} checked={selected.has(c.id)} onChange={e=>onChange(e.target.checked?[...(value||[]),c.id]:(value||[]).filter(id=>id!==c.id))}/><span className="ca-check" aria-hidden="true">{selected.has(c.id)&&<Check size={15} weight="bold"/>}</span></label>}</CharacterList>
        </>}
    </div>;
}

export function CharacterWeatherCities({characters, value, defaultCity, onChange}: {characters:Character[];value:Record<string,string>;defaultCity:string;onChange:(cities:Record<string,string>)=>void}) {
    const [editing,setEditing] = useState('');
    const setCity = (id:string, city:string) => {const next={...value};if(city)next[id]=city;else delete next[id];onChange(next);};
    const count=characters.filter(c=>value[c.id]?.trim()).length;
    return <details className="character-awareness ca-weather"><summary><span><strong>為個別角色設定城市</strong><small>{count?`${count} 位角色使用專屬城市`:'所有角色沿用預設城市'}</small></span><span aria-hidden="true">＋</span></summary>
        <p className="ca-note">預設：{defaultCity.trim()||'尚未設定'}。城市用於天氣感知，不改變角色時區，也不使用你的真實定位。</p>
        <CharacterList characters={characters}>{c=><div className="ca-weather-person"><button type="button" className="ca-row" aria-label={`設定 ${c.name} 的天氣城市`} aria-expanded={editing===c.id} onClick={()=>setEditing(editing===c.id?'':c.id)}><Avatar character={c}/><span className="ca-name">{c.name}<small>{value[c.id]?.trim()||`預設 · ${defaultCity.trim()||'尚未設定'}`}</small></span><PencilSimple size={17}/></button>
            {editing===c.id&&<div className="ca-city-editor"><label>天氣城市<input aria-label={`${c.name}的天氣城市`} value={value[c.id]||''} maxLength={100} placeholder={defaultCity||'例如：臺北、London'} onChange={e=>setCity(c.id,e.target.value)}/></label><div><button type="button" onClick={()=>setCity(c.id,'')}>改用預設城市</button><button type="button" onClick={()=>setEditing('')}>完成</button></div></div>}</div>}</CharacterList>
    </details>;
}
