/**
 * T-34：角色請她挑歌（music_offer_pick）時留在聊天裡的卡片。
 * 點一下打開音樂 App（沒在放歌時就是搜尋頁）；她 10 分鐘內選好歌，角色自己加入一起聽。
 */
import React from 'react';
import { useOS } from '../../context/OSContext';
import { AppID } from '../../types';

const ListenPickCard: React.FC<{ charName: string }> = ({ charName }) => {
    const { openApp } = useOS();
    return (
        <button
            type="button"
            onClick={(e) => { e.stopPropagation(); openApp(AppID.Music); }}
            className="sully-chat-card-face w-64 rounded-2xl overflow-hidden shadow-sm border text-left active:opacity-90 transition-opacity"
            style={{ borderColor: '#f3d9e6', background: 'linear-gradient(135deg, #fff2f7 0%, #f5edff 55%, #eaf1ff 100%)' }}
        >
            <div className="px-3 pt-3 pb-2">
                <div className="text-[9px] tracking-[0.3em] uppercase font-semibold" style={{ color: '#9c6fc2', opacity: 0.8 }}>
                    Listening Together
                </div>
                <div className="mt-1 text-sm font-bold leading-snug" style={{ color: '#2a1f4d', fontFamily: `'Noto Serif','Georgia',serif` }}>
                    {charName || 'Ta'} 想聽你挑的歌
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: '#6b5b8f' }}>
                    選好一首，{charName || 'Ta'} 就會一起聽
                </div>
            </div>
            <div className="mx-3 mb-3 flex items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-semibold text-white"
                style={{ background: 'linear-gradient(135deg, #ff8fb8, #a98bff)' }}>
                <span aria-hidden>♪</span> 去挑一首
            </div>
        </button>
    );
};

export default ListenPickCard;
