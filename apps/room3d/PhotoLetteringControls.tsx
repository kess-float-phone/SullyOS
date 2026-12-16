import React from 'react';
import {photoFonts,type PhotoLettering} from './photoLettering';

export default function PhotoLetteringControls({value,onChange,onReset}:{value:PhotoLettering;onChange:(value:PhotoLettering)=>void;onReset:()=>void}){
 return <details className="photo-lettering">
  <summary>相紙文字與字型</summary>
  <label>主文案<input aria-label="相紙主文案" value={value.title} maxLength={40} placeholder="留空隱藏文字" onChange={e=>onChange({...value,title:e.target.value})}/></label>
  <label>底部小字<input aria-label="相紙底部小字" value={value.footer} maxLength={64} placeholder="留空隱藏文字" onChange={e=>onChange({...value,footer:e.target.value})}/></label>
  <label>字型<select aria-label="相紙字型" value={value.font} onChange={e=>onChange({...value,font:e.target.value as PhotoLettering['font']})}>{Object.entries(photoFonts).map(([id,font])=><option key={id} value={id}>{font.label}</option>)}</select></label>
  <p>跟隨系統可使用已匯入的字型；其他字型以裝置支援為準。留空可隱藏文字。</p>
  <button onClick={onReset}>恢復這款相紙的文字</button>
 </details>;
}
