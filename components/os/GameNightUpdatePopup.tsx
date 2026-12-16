import React, { useEffect, useRef } from 'react';
import { NovemberNotice } from './NovemberUpdatePopups';
import { trackEvent } from '../../utils/analytics';

/** v3.18 (Game Night) 版本公告。前缀沿用 sullyos_update_，已读记号跨用户空间共用。 */
export const GAME_NIGHT_UPDATE_KEY = 'sullyos_update_20261204_game_night_seen';
const VERSION = { 版本: 'changelog-2026-12-04-game-night' };

export function GameNightUpdatePopup({ onDone, onVisit }: { onDone: () => void; onVisit: () => void }) {
    const shown = useRef(false);
    useEffect(() => {
        if (shown.current) return;
        shown.current = true;
        trackEvent('弹出版本更新提醒', VERSION);
    }, []);
    return <NovemberNotice noticeKey={GAME_NIGHT_UPDATE_KEY} eyebrow="v3.18 · Game Night"
        title="群聊小遊戲來了" visitLabel="去群聊玩"
        additionalPages={[{ title: '桌面可以自由摆了', body: <>
            <section>
                <h3>想放哪就放哪</h3>
                <p>長按圖示、元件或空白處進入整理，圖示和元件都能拖到任意一頁的任意空位，橫屏和豎屏各存一份。整理時直接劃是翻頁，按住一下再拖是挪動。</p>
            </section>
            <section>
                <h3>三十多種新元件</h3>
                <p>整理時點左上角的加號開啟元件庫，按 App 找：天氣、相識天數、未讀訊息、TA 在聽、今日預算、待辦清單、記憶便利貼……預覽裡就是你自己的資料。同一種可以加好幾個，各自選尺寸、指定角色。</p>
                <p>也可以匯入自制元件模板，或者在協同工作裡選「桌面元件」，讓角色幫你寫一個。</p>
            </section>
        </> }, { title: '同行与生活记录', body: <>
            <section>
                <h3>同行</h3>
                <p>開啟「同行」先選夥伴，就能邊走邊聊，可以選鏡頭佈局、語音輸入和影片理解。回覆會讀你們的聊天記錄，影片摘要也會記進聊天。</p>
            </section>
            <section>
                <h3>生活记录</h3>
                <p>桌面上的「生活記錄」可以拍餐食、掃條碼、照著動作圖跟練，選未來的日期能排待辦。生理期可以按日期更正或清除誤記。</p>
            </section>
            <section>
                <h3>時光契約</h3>
                <p>新增角色分冊、習慣打卡和可以拆封的時光膠囊。聊天裡的約定卡能回到分冊，確認赴約後才會加進角色日程。</p>
            </section>
        </> }, { title: 'TA 可以管你的糯米机了', body: <section>
            <p>角色可以幫你鎖住某個 App 或某個聯絡人的聊天視窗，到點自動解開。</p>
            <ul>
                <li>先在「設定 › 應用鎖」裡勾選哪些能鎖。</li>
                <li>再到角色資料頁的「應用鎖」裡開啟「允許 TA 上鎖」，<strong>預設關閉</strong>。</li>
                <li>然後跟 TA 說想讓 TA 幫你管一會兒。急用時可以在設定裡一鍵解除。</li>
            </ul>
        </section> }, { title: '还有这些', body: <>
            <section>
                <ul>
                    <li>離開後訊息可以按角色設勿擾時間（預設 23:00–07:00），落在這段時間的訊息會等勿擾結束再發。</li>
                    <li>開著主動訊息 2.0 發圖聊天時，原圖不再限制單張大小，同一張圖在雲端只存一份。</li>
                    <li>上傳過的字型可以在「外觀 › 全域字型 › 本地檔案」裡換回或刪掉；純文字備份不再帶字型檔案，小了很多。</li>
                    <li>應用外觀預設前可以勾選要用哪些部分，沒勾的保留本機現有的。</li>
                    <li>Spark 可以設定帖子保留多少條、儲存多久，收藏的和自己發的不會被清掉。</li>
                    <li>見面「劇情」裡收進事件盒的正文可以拆回來，也能從某一層起整段刪掉重推。</li>
                    <li>世界書首頁重排了書目和分組，匯入 TXT 或 DOCX 可以先看正文草稿再儲存。</li>
                </ul>
                <aside className="november-notice-worker"><strong>勿擾時間和聊天圖片需要新版 Worker</strong><p>開著自動更新的會自己跟上。</p></aside>
            </section>
        </> }]}
        onRead={() => { trackEvent('查看更新说明', VERSION); onDone(); }}
        onDone={() => { trackEvent('跳过本次更新说明', VERSION); onDone(); }}
        onVisit={() => { trackEvent('点立刻体验', VERSION); onVisit(); }}>
        <section>
            <h3>和群友玩一局</h3>
            <p>在群聊裡點「＋ → 小遊戲」，可以玩默契避雷、誰最懂 TA、你畫我猜。揭曉後能把戰報和手繪圖發回群裡。</p>
        </section>
        <section>
            <h3>私聊按住說話</h3>
            <p>私聊表情旁多了麥克風，按住說話、鬆開傳送。語音條跟著聊天裝扮走，可以回聽原聲，也能展開看轉寫。</p>
            <p className="november-notice-hint">安卓 App 要裝新版 APK 才能錄音。</p>
        </section>
    </NovemberNotice>;
}
