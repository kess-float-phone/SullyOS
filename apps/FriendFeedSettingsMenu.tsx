import React from 'react';
import {CaretRight} from '@phosphor-icons/react';
import {packageHas} from '../utils/iosPackage';

export const preferenceTitles = {
    appearance: '外觀與閱讀',
    interaction: '互動方式',
    content: '真實內容',
    profile: '我的帳號與分身帳號',
    accounts: '角色與分身帳號',
    weights: '角色與內容權重',
    advanced: '更多設定',
} as const;
export type PreferenceSection = keyof typeof preferenceTitles;

export default function FriendFeedSettingsMenu({onPreferences, onApi, onSources, onThreads, onRelations, onSetup, disabled}: {
    onPreferences: (section: PreferenceSection) => void; onApi: () => void; onSources: () => void; onThreads?: () => void;
    onRelations: () => void; onSetup: () => void; disabled: boolean;
}) {
    const row = (title: string, action: () => void, hint?: string) => <button key={title} type="button" disabled={disabled} onClick={action}>
        <span>{title}</span>{hint && <small>{hint}</small>}<CaretRight size={16}/>
    </button>;
    const preference = (section: PreferenceSection, hint?: string) => row(preferenceTitles[section], () => onPreferences(section), hint);
    return <nav className="ff-settings-directory" aria-label="設定目錄">
        <section><h2>閱讀與外觀</h2><div className="ff-settings-menu">
            {preference('appearance', '主題 · 字級 · 排版')}
        </div></section>
        <section><h2>帳號與互動</h2><div className="ff-settings-menu">
            {preference('profile')}
            {preference('accounts')}
            {row('追蹤與身分關係', onRelations)}
            {preference('interaction', '接話 · 提示詞')}
            {preference('weights', '誰來發 · 發什麼')}
        </div></section>
        <section><h2>內容與連線</h2><div className="ff-settings-menu">
            {row('嗶嗶 API 設定', onApi)}
            {/* iOS 安装包不带微博接入（docs/ios-package.md），不显示这一项 */}
            {packageHas('weibo')&&row('微博與真實內容', onSources, '連線 · 同步 · 主頁 · 閱讀權限')}
            {onThreads&&row('連線 Threads', onThreads, '連線 · 同步 · 閱讀權限')}
        </div></section>
        <section><h2>幫助與其他</h2><div className="ff-settings-menu">
            {row('重新查看入門引導', onSetup)}
            {preference('advanced')}
        </div></section>
    </nav>;
}
