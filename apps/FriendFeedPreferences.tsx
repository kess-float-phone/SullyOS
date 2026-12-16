import React, {useEffect, useState} from 'react';
import {CaretDown} from '@phosphor-icons/react';
import type {CharacterGroup, CharacterProfile} from '../types';
import FriendFeedAccounts from './FriendFeedAccounts';
import {FriendFeedTikHubSettings} from './FriendFeedTikHub';
import {defaultFriendFeedSettings, DEFAULT_FRIEND_FEED_PROMPT, DEFAULT_FRIEND_NPC_PROMPT, type FriendFeedSettings} from '../utils/friendFeedSettings';
import type {PreferenceSection} from './FriendFeedSettingsMenu';
import {IS_IOS_PACKAGE} from '../utils/iosPackage';

export default function FriendFeedPreferences({value, onChange, disabled, embedded = false, characters = [], groups = [], section}: {
    value: FriendFeedSettings; onChange: (next: FriendFeedSettings) => void; disabled: boolean; embedded?: boolean; characters?: CharacterProfile[]; groups?: CharacterGroup[]; section: PreferenceSection;
}) {
    const [confirmingAction, setConfirmingAction] = useState<null | 'npcPrompt' | 'all'>(null);
    useEffect(() => { setConfirmingAction(null); }, [section]);
    const change = (patch: Partial<FriendFeedSettings>) => onChange({...value, ...patch});
    return <div className="ff-preferences">
        {section === 'appearance' && <section className="ff-preferences-section" aria-label="外观与阅读">
        {embedded ? <p className="friend-feed-home-theme">小屋手機使用森間手記。其他主題可在桌面嗶嗶中切換。</p> : <fieldset className="friend-feed-theme-options" disabled={disabled}><legend>介面主題</legend>
            <div>{([
                ['island', '森间手记', '奶油纸与薄荷绿'],
                ['moments', IS_IOS_PACKAGE ? '白底留言' : '微信朋友圈', '熟悉的头像与留言'],
                ['insta', IS_IOS_PACKAGE ? '黑白特写' : 'Ins 风格', '黑白界面，日常特写'],
                ['journal', '蓝墨杂志', '钴蓝刊头与黑字短讯'],
                ['weibo', IS_IOS_PACKAGE ? '暖橙新鲜事' : '微博风格', '暖橙导航，熟悉的新鲜事'],
                ['twitter', IS_IOS_PACKAGE ? '蓝白时间线' : '推特风格', '蓝白时间线，轻快短动态'],
            ] as const).map(([theme, label, hint]) => <label key={theme} data-sample={theme}>
                <input type="radio" name="feed-theme" value={theme} checked={value.theme === theme} onChange={() => change({theme})}/>
                <span className="friend-feed-theme-sample" aria-hidden="true"><i className="sample-cover"/><i className="sample-face"/><i className="sample-copy"/><i className="sample-note"/></span>
                <strong>{label}</strong><small>{hint}</small>
            </label>)}</div>
        </fieldset>}
        <fieldset className="friend-feed-layout-options" disabled={disabled}><legend>動態排版</legend>
            <div>{([
                ['paper', '舒展', '保留主题原有排版'],
                ['timeline', '时间线', '顺着时间往下看'],
                ['compact', '紧凑', '一屏多看几条'],
            ] as const).map(([layout, label, hint]) => <label key={layout}>
                <input type="radio" name="feed-layout" value={layout} checked={value.layout === layout} onChange={() => change({layout})}/>
                <span className={`friend-feed-layout-sample sample-${layout}`} aria-hidden="true"><i/><i/><i/></span>
                <strong>{label}</strong><small>{hint}</small>
            </label>)}</div>
        </fieldset>
        <fieldset className="friend-feed-font-options" disabled={disabled}><legend>正文字號</legend>
            <div>{([14, 16, 18] as const).map((fontSize, i) => <label key={fontSize}>
                <input type="radio" name="feed-font-size" checked={value.fontSize === fontSize} onChange={() => change({fontSize})}/>
                <span>{['标准', '舒展', '大字'][i]}</span>
            </label>)}</div>
        </fieldset>
        <label className="ff-toggle-row"><span>顯示首頁封面<small>收起後直接閱讀動態</small></span><input type="checkbox" checked={value.showCover} disabled={disabled}
            onChange={e => change({showCover: e.target.checked})}/></label>
        <div className="friend-feed-layout-preview" aria-label="排版預覽"><small>排版預覽</small>
            <article className="friend-feed-post"><div className="friend-feed-post-heading"><span className="friend-feed-avatar">友</span><div><strong>一位朋友</strong><time>刚刚</time></div></div>
                <p className="friend-feed-post-body">今天的咖啡，終於沒有煮糊。<br/>誰要來嘗第一口？</p>
                <div className="friend-feed-comments"><p><strong>另一個朋友</strong>：杯子已經準備好了。</p></div>
            </article>
        </div>
        </section>}
        {section === 'interaction' && <section className="ff-preferences-section" data-setup-section="interaction" tabIndex={-1} aria-label="互動與提示詞">
        <p className="friend-feed-settings-hint">使用者評論儲存後立即呼叫一次對話 API，由角色或路人接話；帖主私聊會收到評論記錄。失敗直接顯示錯誤，不後臺重試、不等主 API。每次評論會產生模型用量。</p>
        <label className="ff-toggle-row"><span>讓路人也來串場<small>世界書 NPC 或陌生網友；首頁重新整理目標 2～5 條新動態，評論可有 3～6 位路人接話</small></span><input type="checkbox" checked={value.npcEnabled} disabled={disabled}
            onChange={e => change({npcEnabled: e.target.checked})}/></label>
        <label className="ff-setting-field">嗶嗶提示詞<textarea value={value.interactionPrompt} disabled={disabled} rows={5} maxLength={3000}
            placeholder={DEFAULT_FRIEND_FEED_PROMPT} onChange={e => change({interactionPrompt: e.target.value})}/></label>
        <p className="friend-feed-settings-hint">控制發動態和評論的語氣、互動偏好。所有角色共用這份風格提示詞，也可規定首頁的話題與內容偏好。留空使用預設風格。儲存後從下一次生成起生效。</p>
        <details className="ff-disclosure ff-npc-prompt"><summary><span>路人提示詞</span><CaretDown size={16} aria-hidden="true"/></summary>
            <div className="ff-disclosure-body">
            <p className="friend-feed-settings-hint">專門控制網友的口吻、長短和參與方式。可以只發個表情，也可以認真聊幾句。留空使用預設提示詞。</p>
            <label className="ff-setting-field">路人怎麼說話<textarea value={value.npcPrompt} disabled={disabled} rows={9} maxLength={3000} placeholder={DEFAULT_FRIEND_NPC_PROMPT} onChange={e=>change({npcPrompt:e.target.value})}/></label>
            {confirmingAction === 'npcPrompt' ? (
                <div className="ff-setting-actions">
                    <button type="button" className="ff-setting-button ff-setting-secondary" disabled={disabled} onClick={()=>{setConfirmingAction(null);change({npcPrompt:DEFAULT_FRIEND_NPC_PROMPT});}}>確認恢復預設口吻</button>
                    <button type="button" className="ff-setting-link" disabled={disabled} onClick={()=>setConfirmingAction(null)}>取消</button>
                </div>
            ) : (
                <button type="button" className="ff-setting-link" disabled={disabled} onClick={()=>setConfirmingAction('npcPrompt')}>恢復預設路人口吻</button>
            )}
            </div>
        </details>
        </section>}
        {section === 'content' && <section className="ff-preferences-section" aria-label="真實內容許可權">
            <label className="ff-toggle-row"><span>允許角色閱讀真實微博<small>選中的正文、最多 10 條真實評論（樓中樓也計一條）與全部本地評論會發給你配置的 AI。隱藏僅影響介面，不會關閉此許可權；所有接話只留在本地。</small></span><input type="checkbox" disabled={disabled} checked={value.realContentEnabled} onChange={e => change({realContentEnabled: e.target.checked})}/></label>
            <label className="ff-toggle-row"><span>分享時讓角色看配圖<small>將配圖交給對話模型或已配置的識圖 API，需要支援圖片。僅影響之後分享的帖子；關閉時卡片仍可展示圖片。</small></span><input type="checkbox" disabled={disabled} checked={value.shareImagesEnabled} onChange={e=>change({shareImagesEnabled:e.target.checked})}/></label>
            <label className="ff-toggle-row"><span>隱藏真實微博帖子<small>僅隱藏同步 / 匯入的原帖；保留角色轉發與本地動態。</small></span><input type="checkbox" disabled={disabled} checked={value.hideRealPosts} onChange={e => change({hideRealPosts: e.target.checked})}/></label>
        </section>}
        {(section === 'profile' || section === 'weights' || section === 'accounts') && <FriendFeedAccounts section={section} value={value} onChange={onChange} characters={characters} groups={groups} disabled={disabled}/>}
        {section === 'advanced' && <><FriendFeedTikHubSettings/>
        {confirmingAction === 'all' ? (
            <div className="ff-setting-actions">
                <button type="button" className="ff-setting-button ff-setting-secondary" disabled={disabled} onClick={() => { setConfirmingAction(null); onChange({...defaultFriendFeedSettings(),userNickname:value.userNickname,userBio:value.userBio,userAccounts:value.userAccounts,weiboProfile:value.weiboProfile,identities:value.identities,coverImages:value.coverImages, ...(embedded ? {theme: value.theme} : {})}); }}>確認恢復預設設定</button>
                <button type="button" className="ff-setting-link" disabled={disabled} onClick={() => setConfirmingAction(null)}>取消</button>
            </div>
        ) : (
            <button type="button" className="friend-feed-reset" disabled={disabled} onClick={() => setConfirmingAction('all')}>恢復預設設定</button>
        )}
        <p className="friend-feed-settings-hint">恢復外觀與互動預設值，保留網名和小號。點選儲存後生效。</p></>}
    </div>;
}
