import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    cfTokenRejectedMessage,
    describeAmsgSelfUpdate,
    explainCfTokenRejection,
    type AmsgSelfUpdateState,
} from './amsgSelfUpdateState';
import { youtubeIframeErrorMessage } from './youtubeMusic';

// 繁中介面第二批。只釘使用者看得到（含無障礙）的字串；
// 資料 key、埋點名稱、模型提示、法律原文、預設存檔內容不在此列。
// 每組是 [目前的片段, 預期的台灣繁中片段]，片段帶引號或標籤，避免撞到註解與內部字串。
type Pair = [before: string, after: string];

const check = (path: string, pairs: Pair[]) => {
    const source = readFileSync(path, 'utf8');
    for (const [before, after] of pairs) {
        expect.soft(source.includes(after), `${path} 缺少：${after}`).toBe(true);
        expect.soft(source.includes(before), `${path} 仍有：${before}`).toBe(false);
    }
};

describe('zh-TW UI labels, batch 2', () => {
    it('appearance app', () => {
        check('apps/Appearance.tsx', [
            ["name: '默認風格'", "name: '預設風格'"],
            ['`已切换到「${skin.name}」`', '`已切換到「${skin.name}」`'],
            ["err.message || '导入失败'", "err.message || '匯入失敗'"],
            ["picking.mode === 'apply' ? '应用' : '导出'}「", "picking.mode === 'apply' ? '套用' : '匯出'}「"],
            ["confirm={picking.mode === 'apply' ? '应用' : '导出'}", "confirm={picking.mode === 'apply' ? '套用' : '匯出'}"],
            ["addToast('壁纸已应用'", "addToast('桌布已套用'"],
            ["addToast('锁屏壁纸已应用'", "addToast('鎖定畫面桌布已套用'"],
            ["addToast('应用图标已更新'", "addToast('應用圖示已更新'"],
            ["addToast('当前已是默认壁纸'", "addToast('目前已是預設桌布'"],
            ["addToast('已恢复默认壁纸'", "addToast('已恢復預設桌布'"],
        ]);
        // 開啟上面對話框的按鈕，用詞要一致（用正則避開縮排與 CRLF 差異）
        const source = readFileSync('apps/Appearance.tsx', 'utf8');
        expect.soft(source, '預設清單按鈕應為「套用」').toMatch(/>\s*套用\s*<\/button>/);
        expect.soft(source, '預設清單按鈕仍是「應用」').not.toMatch(/>\s*應用\s*<\/button>/);
    });

    it('life record app: visible and accessible 手帳', () => {
        check('apps/LifeRecordApp.tsx', [
            ['aria-label="切換手賬配色"', 'aria-label="切換手帳配色"'],
            ['`手賬配色：${activeSwatch.label}`', '`手帳配色：${activeSwatch.label}`'],
            ['aria-label="手賬配色選擇"', 'aria-label="手帳配色選擇"'],
            ['手賬底色', '手帳底色'],
        ]);
    });

    it('friend feed accounts', () => {
        check('apps/FriendFeedApp.tsx', [
            ["'这个发言账号已停用，请重新选择'", "'這個發言帳號已停用，請重新選擇'"],
            ["|| '已停用账号'", "|| '已停用帳號'"],
        ]);
        check('apps/FriendFeedFollowing.tsx', [
            ['<h2>账号 <small>', '<h2>帳號 <small>'],
            ['searchLabel="搜索关注账号"', 'searchLabel="搜尋關注帳號"'],
        ]);
    });

    it('share dialog and support entry aria labels', () => {
        check('components/share/ShareCardDialog.tsx', [
            ['分享卡预览：${title}', '分享卡預覽：${title}'],
            ["，作者 ${author || '未署名'}，使用限制 ${restrictions || '未注明'}", "，作者 ${author || '未署名'}，使用限制 ${restrictions || '未註明'}"],
            ['aria-label="关闭分享编辑器"', 'aria-label="關閉分享編輯器"'],
        ]);
        check('components/settings/SullySupportEntry.tsx', [
            ['aria-label="打开打赏 Sully 页面"', 'aria-label="開啟打賞 Sully 頁面"'],
        ]);
    });

    it('call and companion video wording', () => {
        check('apps/CallApp.tsx', [
            // 走 catch 後以 toast 顯示；這裡指攝影機的影像軌
            ["new Error('没有可用的视频轨道')", "new Error('沒有可用的視訊軌道')"],
        ]);
        check('components/call/VRMVideoCallStage.tsx', [
            ['surfaceLabel="视频形象"', 'surfaceLabel="視訊形象"'],
        ]);
        check('apps/CompanionApp.tsx', [
            ["'视频摘要暂未保存，请检查本机存储后重试。'", "'影片摘要暫未儲存，請檢查本機儲存空間後重試。'"],
            ["'配置或测试期间暂停视频理解，实时镜头仍然开启。'", "'設定或測試期間暫停影片理解，即時鏡頭仍然開啟。'"],
            ["'视频理解失败'", "'影片理解失敗'"],
            ["'；将尝试下一段视频。'", "'；將嘗試下一段影片。'"],
        ]);
        check('components/companion/CompanionArchiveView.tsx', [
            ["? '视频摘要' :", "? '影片摘要' :"],
        ]);
    });

    it('workout video extraction progress and errors', () => {
        check('utils/videoRoutineExtractor.ts', [
            ["'未能从内容中整理出有效的跟练动作，请换一段更清晰的视频或补充文字说明'", "'未能從內容中整理出有效的跟練動作，請換一段更清晰的影片或補充文字說明'"],
            ["'视频抽帧解码失败，请确认浏览器支持该视频格式（推荐 MP4）'", "'影片抽幀解碼失敗，請確認瀏覽器支援該影片格式（建議 MP4）'"],
            ["'读取本地视频超时，请尝试较短或常见 MP4 格式的视频'", "'讀取本機影片逾時，請嘗試較短或常見 MP4 格式的影片'"],
            ["'无法读取该视频的画面或时长，请换用标准 MP4 视频或改用文字整理'", "'無法讀取該影片的畫面或時長，請換用標準 MP4 影片或改用文字整理'"],
            ["'浏览器无法解码此视频文件（如 HEVC 编码），可改用标准 MP4 或直接粘贴动作文字'", "'瀏覽器無法解碼此影片檔案（如 HEVC 編碼），可改用標準 MP4 或直接貼上動作文字'"],
            ["'正在本地读取视频时长与画面…'", "'正在本機讀取影片時長與畫面…'"],
            ['`正在本地抽样 ${timestamps.length} 个时间点拼图（原视频不上传、不存库）…`', '`正在本機抽樣 ${timestamps.length} 個時間點拼圖（原影片不上傳、不儲存）…`'],
        ]);
    });

    it('YouTube playback errors use 影片', () => {
        expect.soft(youtubeIframeErrorMessage(2)).toBe('影片參數無效（YouTube 錯誤 2）');
        expect.soft(youtubeIframeErrorMessage(5)).toBe('HTML5 播放器出錯（YouTube 錯誤 5），請重試');
        expect.soft(youtubeIframeErrorMessage(100)).toBe('該影片不存在或已被設為私人（YouTube 錯誤 100）');
        for (const code of [101, 150]) {
            expect.soft(youtubeIframeErrorMessage(code)).toBe(`影片擁有者禁止在其他網站播放（YouTube 錯誤 ${code}）`);
        }
        expect.soft(youtubeIframeErrorMessage(153)).toBe('該影片無法嵌入播放（YouTube 錯誤 153）');
        expect.soft(youtubeIframeErrorMessage(999)).toBe('YouTube 播放出錯（錯誤 999）');
        check('context/MusicContext.tsx', [['`播放失败：${message}`', '`播放失敗：${message}`']]);
    });
});

describe('zh-TW amsg self-update progress text', () => {
    const NOW = Date.parse('2026-09-25T08:00:00.000Z');
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const ago = (ms: number) => new Date(NOW - ms).toISOString();
    const describeState = (patch: Partial<AmsgSelfUpdateState> = {}) => describeAmsgSelfUpdate({
        supported: true,
        state: {
            lastCheckAt: ago(2 * HOUR),
            lastSource: 'cron',
            lastOutcome: 'up_to_date',
            bundleHash: 'abcdef012345',
            lastUpdatedAt: ago(3 * 24 * HOUR),
            lastError: null,
            ...patch,
        },
    }, NOW);

    it('never checked', () => {
        expect(describeAmsgSelfUpdate({ supported: true, state: null }, NOW))
            .toBe('自動更新已開啟：後端會自己定期檢查新程式，開啟 App 時也會順便看一下。還沒檢查過。');
    });

    it('up to date, updated, and relative time', () => {
        expect.soft(describeState()).toBe('自動更新已開啟。上次檢查 2 小時前，已經是最新版。上次更新程式是 3 天前。');
        expect.soft(describeState({ lastOutcome: 'updated', lastCheckAt: ago(30_000), lastUpdatedAt: ago(30_000) }))
            .toBe('自動更新已開啟。上次檢查 剛剛，換上了新程式（剛剛）。');
        expect.soft(describeState({ lastCheckAt: ago(5 * MINUTE), lastUpdatedAt: null }))
            .toBe('自動更新已開啟。上次檢查 5 分鐘前，已經是最新版。');
    });

    it('failure keeps the error code and the worker message verbatim', () => {
        expect(describeState({ lastOutcome: 'failed', lastError: { code: 'UPLOAD_FAILED', message: 'boom' } }))
            .toBe('自動更新已開啟。上次檢查 2 小時前，沒有成功（UPLOAD_FAILED：boom），時間到了會再試。');
    });

    // 兼容契約：Worker bundle 與舊 Worker 仍回簡體原話，前端靠這兩個片段辨認；本批不改。
    it('keeps the worker compatibility contract', () => {
        const current = cfTokenRejectedMessage('9109: Invalid access token', false);
        expect(current.startsWith('Cloudflare 不认')).toBe(true);
        expect(explainCfTokenRejection(current)).toBe(current);
        const legacy = explainCfTokenRejection('在 CF_ACCOUNT_ID 指定的账号里读不到这个 Worker 的配置（9109: Invalid access token）。');
        expect(legacy).toBe(cfTokenRejectedMessage('9109: Invalid access token', true));
    });
});
