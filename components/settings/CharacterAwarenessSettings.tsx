import React, {useState} from 'react';
import {Check, MagnifyingGlass, MapPin, PencilSimple} from '@phosphor-icons/react';
import type {CharacterProfile} from '../../types';
import type {OwnWeather} from '../../utils/characterWeather';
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

export function CharacterOwnWeatherList({characters, value, onChange}: {characters:Character[];value:Record<string,OwnWeather>;onChange:(value:Record<string,OwnWeather>)=>void}) {
    const [editing,setEditing] = useState('');
    const count=characters.filter(c=>value[c.id]?.city.trim()).length;
    const update=(id:string,patch:Partial<OwnWeather>)=>onChange({...value,[id]:{...(value[id]||{city:''}),...patch}});
    const summary=(own?:OwnWeather)=>own?.city.trim()?(own.name?.trim()?`${own.name.trim()} · 實際查${own.city.trim()}`:own.city.trim()):'未設定';
    return <details className="character-awareness ca-weather"><summary><span><strong>角色天氣</strong><small>{count?`${count} 位角色有自己的所在地`:'替角色設定自己的所在地'}</small></span><span aria-hidden="true">＋</span></summary>
        <p className="ca-note">角色會同時知道自己這邊和你那邊的天氣。填了虛擬地名，他只會用那個名字稱呼；沒設定的角色維持原樣。</p>
        <CharacterList characters={characters}>{c=><div className="ca-weather-person"><button type="button" className="ca-row" aria-label={`設定 ${c.name} 自己的天氣`} aria-expanded={editing===c.id} onClick={()=>setEditing(editing===c.id?'':c.id)}><Avatar character={c}/><span className="ca-name">{c.name}<small>{summary(value[c.id])}</small></span><PencilSimple size={17}/></button>
            {editing===c.id&&<div className="ca-city-editor"><label>實際城市<input aria-label={`${c.name}所在地的實際城市`} value={value[c.id]?.city||''} maxLength={100} placeholder="例如：東京" onChange={e=>update(c.id,{city:e.target.value})}/></label><label>虛擬地名（可選）<input aria-label={`${c.name}所在地的虛擬地名`} value={value[c.id]?.name||''} maxLength={40} placeholder="例如：天行" onChange={e=>update(c.id,{name:e.target.value})}/></label><div><button type="button" onClick={()=>update(c.id,{city:'',name:''})}>清除</button><button type="button" onClick={()=>setEditing('')}>完成</button></div></div>}</div>}</CharacterList>
    </details>;
}

export function CharacterWeatherCities({characters, value, defaultCity, onChange}: {characters:Character[];value:Record<string,string>;defaultCity:string;onChange:(cities:Record<string,string>)=>void}) {
    const [editing,setEditing] = useState('');
    const setCity = (id:string, city:string) => {const next={...value};if(city)next[id]=city;else delete next[id];onChange(next);};
    const count=characters.filter(c=>value[c.id]?.trim()).length;
    return <details className="character-awareness ca-weather"><summary><span><strong>個別角色改看別的城市</strong><small>{count?`${count} 位角色使用專屬城市`:'所有角色沿用預設城市'}</small></span><span aria-hidden="true">＋</span></summary>
        <p className="ca-note">預設：{defaultCity.trim()||'尚未設定'}。填了之後，這位角色看到的「你的天氣」會換成這座城市；不改變角色時區。</p>
        <CharacterList characters={characters}>{c=><div className="ca-weather-person"><button type="button" className="ca-row" aria-label={`設定 ${c.name} 的天氣城市`} aria-expanded={editing===c.id} onClick={()=>setEditing(editing===c.id?'':c.id)}><Avatar character={c}/><span className="ca-name">{c.name}<small>{value[c.id]?.trim()||`預設 · ${defaultCity.trim()||'尚未設定'}`}</small></span><PencilSimple size={17}/></button>
            {editing===c.id&&<div className="ca-city-editor"><label>天氣城市<input aria-label={`${c.name}的天氣城市`} value={value[c.id]||''} maxLength={100} placeholder={defaultCity||'例如：臺北、London'} onChange={e=>setCity(c.id,e.target.value)}/></label><div><button type="button" onClick={()=>setCity(c.id,'')}>改用預設城市</button><button type="button" onClick={()=>setEditing('')}>完成</button></div></div>}</div>}</CharacterList>
    </details>;
}
