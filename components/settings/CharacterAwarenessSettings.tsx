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
    return <div className="character-awareness" aria-label="可檢視定位的角色">
        <div className="ca-intro"><span className="ca-symbol"><MapPin size={23}/></span><h3>把位置分享給誰</h3><p>只向你允許的角色提供本次位置。<br/>隱藏地點規則對所有角色生效。</p></div>
        <div className="ca-segments" aria-label="定位分享範圍"><button type="button" aria-pressed={all} onClick={()=>onChange(undefined)}>所有角色</button><button type="button" aria-pressed={!all} onClick={()=>{if(all)onChange([]);}}>只分享給選取的角色</button></div>
        {all?<p className="ca-note">目前及之後新增的角色都可見。想單獨授權，請選擇「只分享給選取的角色」。</p>:<>
            <div className="ca-list-heading"><strong>已選 {count} / {characters.length}</strong><div><button type="button" onClick={()=>onChange(characters.map(c=>c.id))}>全選</button><button type="button" onClick={()=>onChange([])}>清空</button></div></div>
            {!count&&<p className="ca-note">尚未選取任何角色。儲存後，聊天不會取得或傳送你的位置。</p>}
            <CharacterList characters={characters}>{c=><label className="ca-row" data-selected={selected.has(c.id)}><Avatar character={c}/><span className="ca-name">{c.name}</span><input type="checkbox" aria-label={`向${c.name}分享定位`} checked={selected.has(c.id)} onChange={e=>onChange(e.target.checked?[...(value||[]),c.id]:(value||[]).filter(id=>id!==c.id))}/><span className="ca-check" aria-hidden="true">{selected.has(c.id)&&<Check size={15} weight="bold"/>}</span></label>}</CharacterList>
        </>}
    </div>;
}

/** 每個角色一張卡：TA 在哪、TA 眼中的你在哪，各有實際城市與可選虛擬地名。 */
export function CharacterWeatherPlaces({characters, own, onOwn, cities, onCities, names, onNames, defaultCity, defaultName}: {
    characters:Character[]; own:Record<string,OwnWeather>; onOwn:(value:Record<string,OwnWeather>)=>void;
    cities:Record<string,string>; onCities:(value:Record<string,string>)=>void;
    names:Record<string,string>; onNames:(value:Record<string,string>)=>void; defaultCity:string; defaultName?:string;
}) {
    const [editing,setEditing] = useState('');
    const count=characters.filter(c=>own[c.id]?.city.trim()||cities[c.id]?.trim()||names[c.id]?.trim()).length;
    const setOwn=(id:string,patch:Partial<OwnWeather>)=>onOwn({...own,[id]:{...(own[id]||{city:''}),...patch}});
    const put=(map:Record<string,string>,id:string,text:string)=>{const next={...map};if(text)next[id]=text;else delete next[id];return next;};
    const place=(city?:string,name?:string)=>name?.trim()?`${name.trim()}${city?.trim()?` · 實際查${city.trim()}`:''}`:city?.trim()||'';
    const hers=(id:string)=>cities[id]?.trim()||names[id]?.trim()
        ? place(cities[id]?.trim()||defaultCity,names[id]) : `預設 · ${place(defaultCity,defaultName)||'尚未設定'}`;
    return <details className="character-awareness ca-weather"><summary><span><strong>每個角色的地區</strong><small>{count?`${count} 位角色有自己的設定`:'分別設定 TA 的地區和你的地區'}</small></span><span aria-hidden="true">＋</span></summary>
        <p className="ca-note">填了虛擬地名，角色只會用那個名字稱呼。沒填的沿用上面的預設，不影響角色時區。</p>
        <CharacterList characters={characters}>{c=><div className="ca-weather-person"><button type="button" className="ca-row" aria-label={`設定 ${c.name} 的地區`} aria-expanded={editing===c.id} onClick={()=>setEditing(editing===c.id?'':c.id)}><Avatar character={c}/><span className="ca-name">{c.name}<small>TA：{place(own[c.id]?.city,own[c.id]?.city.trim()?own[c.id]?.name:'')||'未設定'}</small><small>你：{hers(c.id)}</small></span><PencilSimple size={17}/></button>
            {editing===c.id&&<div className="ca-city-editor">
                <strong>TA 的地區</strong>
                <label>實際城市<input aria-label={`${c.name}所在地的實際城市`} value={own[c.id]?.city||''} maxLength={100} placeholder="例如：東京" onChange={e=>setOwn(c.id,{city:e.target.value})}/></label>
                <label>虛擬地名（可選）<input aria-label={`${c.name}所在地的虛擬地名`} value={own[c.id]?.name||''} maxLength={40} placeholder="例如：天行" onChange={e=>setOwn(c.id,{name:e.target.value})}/></label>
                <strong>你的地區</strong>
                <label>實際城市<input aria-label={`${c.name}看到的你的城市`} value={cities[c.id]||''} maxLength={100} placeholder={defaultCity.trim()?`預設：${defaultCity.trim()}`:'例如：台北'} onChange={e=>onCities(put(cities,c.id,e.target.value))}/></label>
                <label>虛擬地名（可選）<input aria-label={`${c.name}看到的你的虛擬地名`} value={names[c.id]||''} maxLength={40} placeholder={defaultName?.trim()&&!cities[c.id]?.trim()?`預設：${defaultName.trim()}`:'例如：臨空'} onChange={e=>onNames(put(names,c.id,e.target.value))}/></label>
                <div><button type="button" onClick={()=>{setOwn(c.id,{city:'',name:''});onCities(put(cities,c.id,''));onNames(put(names,c.id,''));}}>清除</button><button type="button" onClick={()=>setEditing('')}>完成</button></div></div>}</div>}</CharacterList>
    </details>;
}
