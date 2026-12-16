import React,{useState} from 'react';
import type {HomeEditor} from './editor.js';
import {hasRomanticPair} from './homeRomance';

export function HomeRomanceSettings({editor,members}:{editor:HomeEditor;members:Array<{id:string;label:string}>}){
 const [,refresh]=useState(0),[error,setError]=useState('');
 const pairs=members.flatMap((a,i)=>members.slice(i+1).map(b=>({a,b})));
 return <fieldset><legend>浪漫關係</legend><p>你與角色的親密互動預設開啟，可取消勾選。角色之間的浪漫關係需要自行勾選。此設定用於目前家園和拍照，控制擁抱、牽手、公主抱等動作。</p>
 {pairs.map(({a,b})=><label key={JSON.stringify([a.id,b.id])}><input type="checkbox" checked={hasRomanticPair(editor.getState(),a.id,b.id)} onChange={e=>{try{editor.setRomanticRelation(a.id,b.id,e.target.checked);setError('');refresh(n=>n+1);}catch(error){setError(error instanceof Error?error.message:'关系保存失败');}}}/>{a.label} ↔ {b.label}</label>)}
 {!pairs.length&&<p>邀請另一位成員後，可以設定兩人的關係。</p>}{error&&<p role="alert">{error}</p>}</fieldset>;
}
