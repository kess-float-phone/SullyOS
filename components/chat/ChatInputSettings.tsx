import React, { useState } from 'react';
import { Question } from '@phosphor-icons/react';
import type { ChatInputPreferences } from '../../utils/chatInputPreferences';
import { packageHas } from '../../utils/iosPackage';
import Switch from '../os/Switch';

interface ChatInputSettingsProps {
    value: ChatInputPreferences;
    onChange: (value: ChatInputPreferences) => void;
    scope?: 'private' | 'group';
}

const ChatInputSettings: React.FC<ChatInputSettingsProps> = ({ value, onChange, scope = 'private' }) => {
    const [openHelp, setOpenHelp] = useState<keyof ChatInputPreferences | null>(null);
    return (
        <div className="space-y-1">
            <p className="mb-2 text-[10px] text-slate-400">{scope === 'group' ? '這些輸入習慣和私聊共用' : '傳送方式和貼圖建議與群聊共用；語音鍵和連結設定只用於私聊。'}</p>
            {([
                {
                    key: 'sendButtonGenerates',
                    label: '用傳送鍵生成回覆',
                    help: '輸入框有游標時，右下角會傳送文字。點聊天空白處，右下角會變成閃電，請角色回覆已傳送的訊息。草稿會保留。',
                },
                {
                    key: 'enterToSend',
                    label: '按 Enter 傳送文字',
                    help: '開啟時，Enter 傳送，Shift + Enter 換行。關閉時，Enter 只會換行。輸入法選字時不會誤傳。',
                },
                {
                    key: 'autoReply',
                    label: '傳送後自動生成回覆',
                    help: '傳送文字、圖片或貼圖後，清空草稿、移開游標並收起面板，角色會在 2 秒後開始回覆。繼續輸入、打開面板或傳新訊息會重新計時。你可以取消倒數。' + (scope === 'group' ? '群聊沿用目前的導演或輪流回覆模式。離開群聊會取消倒數。' : ''),
                },
                {
                    key: 'emojiSuggestions',
                    label: '輸入時建議貼圖',
                    help: '例如只輸入「抱」，就會建議名稱含「抱」的貼圖。點一下就傳送並清空輸入框。私聊只找角色能看到的貼圖；群聊則用群聊貼圖。兩邊共用此開關，預設關閉。',
                },
                {
                    key: 'voiceInMenuOnly', label: '語音鍵只放在＋裡',
                    help: '開啟後，輸入框旁不顯示麥克風。要傳語音，點「＋」翻到最後一頁。',
                },
                {
                    key: 'linkCards', label: '私聊連結自動轉成卡片',
                    help: '支援的分享連結會顯示為卡片，保留連結與附帶文字。關閉後直接傳送原文。小紅書用下一個開關。',
                },
                {
                    key: 'xhsCards', label: '私聊的小紅書連結轉成卡片',
                    help: packageHas('xiaohongshu') ? '支援小紅書官網及 xhslink.com／xhslink.cn。關閉後直接傳送原文，不影響角色主動瀏覽小紅書。' : '支援小紅書官網及 xhslink.com／xhslink.cn。關閉後直接傳送原文。',
                },
            ] as const).filter(item => scope === 'private' || !['voiceInMenuOnly', 'linkCards', 'xhsCards'].includes(item.key)).map(({ key, label, help }) => (
                <div key={key}>
                    <div className="flex items-center gap-1">
                        <div className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 text-xs font-bold text-slate-600">
                            <span>{label}</span>
                            <Switch
                                size="sm"
                                aria-label={label}
                                checked={key === 'linkCards' || key === 'xhsCards' ? value[key] !== false : value[key] === true}
                                onChange={next => onChange({ ...value, [key]: next })}
                            />
                        </div>
                        <button
                            type="button"
                            aria-label={`${label}說明`}
                            aria-expanded={openHelp === key}
                            aria-controls={`chat-input-help-${key}`}
                            onClick={() => setOpenHelp(openHelp === key ? null : key)}
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-slate-100 ${openHelp === key ? 'text-primary' : 'text-slate-400'}`}
                        >
                            <Question size={18} weight="bold" />
                        </button>
                    </div>
                    <p id={`chat-input-help-${key}`} hidden={openHelp !== key} className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">{help}</p>
                </div>
            ))}
        </div>
    );
};

export default ChatInputSettings;
