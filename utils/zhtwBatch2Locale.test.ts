import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');

// T-06 繁中掃蕩第二批：主聊天路徑 + 雲端 Worker 使用者可見文案。
// 只釘住使用者看得到的字串；埋點事件名、比對用字串（模型輸出/舊資料）刻意保留簡體，不在此列。

it('keeps chat tab keys and their comparisons in the same Traditional spelling', () => {
    const library = read('components/chat/StickerLibrary.tsx');
    expect(library).toContain("const tabs = ['表情庫', '角色分配', '本機空間'] as const;");
    expect(library).toContain("useState<Tab>('表情庫')");
    expect(library).toContain("tab === '表情庫'");
    expect(library).toContain("tab === '本機空間'");
    expect(library).not.toContain("'表情库'");
    expect(library).not.toContain("'本机空间'");

    const profile = read('components/chat/ChatCharacterProfile.tsx');
    expect(profile).toContain("const tabs = ['當前', '設定', '日程'] as const;");
    expect(profile).toContain("{ 當前: '目前', 設定: '設定', 日程: '日程' }");
    expect(profile).toContain("tab === '當前'");
    expect(profile).toContain("tab === '設定'");
    expect(profile).not.toContain("'当前'");
});

it('uses Traditional copy on the main chat path', () => {
    const chat = read('apps/Chat.tsx');
    expect(chat).toContain("content: `[轉發了 ${selectedMsgs.length} 條聊天記錄給 ${targetChar?.name || ''}]`");
    expect(chat).toContain("name: '新預設'");
    expect(chat).not.toContain('想要下单');
    expect(chat).not.toContain('小红书笔记');

    expect(read('components/chat/ChatConstants.ts')).toContain("name: '氛圍月記 (Atmosphere)'");
    expect(read('components/chat/TransferAmountInput.tsx')).toContain("label = '金額'");
    expect(read('components/chat/EmojiImage.tsx')).toContain("img.alt = '表情暫不可用'");
    expect(read('components/chat/DecorationUpdatePopup.tsx')).toContain("['白框','氣泡','頭像框','聊天背景','心象','提示音']");
    expect(read('components/chat/McdCard.tsx')).toContain("'麥當勞門店'");
    expect(read('components/chat/VoiceFavoritesPortal.tsx')).toContain("xhs_card: '小紅書卡片',");
});

it('uses Traditional copy for cloud Worker replies, errors and push text', () => {
    const worker = read('worker/amsg/src/index.ts');
    expect(worker).toContain("title: 'SullyOS 推播測試'");
    expect(worker).toContain('如果你在手機通知欄看到這條訊息，說明主動訊息推播通道已經接通！');
    expect(worker).toContain("message: '共享金鑰無效或缺失'");
    expect(worker).not.toContain('主动消息推送通道已经接通');

    const instant = read('worker/amsg/src/instantChat.ts');
    expect(instant).toContain("message: '任務沒建起來，這條沒發出去'");
    expect(instant).not.toContain("message: '任务没建起来，这条没发出去'");

    const rescue = read('worker/amsg/src/rescue.ts');
    expect(rescue).toContain('<html lang="zh-TW">');
    expect(rescue).toContain('<h1>主動訊息 · 資料救援</h1>');
    expect(rescue).toContain("b1.textContent = '查看並複製提示詞快照';");
    expect(rescue).not.toContain('数据救援</h1>');
});

it('uses Traditional copy for instant-chat terminal error push bodies (all four branches)', () => {
    const worker = read('worker/amsg/src/index.ts');
    expect(worker).toContain("if (reason === 'empty-generation') return '模型這一輪沒有生成內容，可以重新傳送一次。';");
    expect(worker).toContain("if (reason === 'side-effects-only') return '角色這一輪只做了動作，沒有文字回覆。';");
    expect(worker).toContain("if (reason === 'stale') return '這則訊息在雲端排隊太久，已作廢。可以重新傳送一次。';");
    expect(worker).toContain("return '這一輪雲端生成失敗了，點開查看原因，可以重新傳送一次。';");
    expect(worker).not.toContain('模型这一轮没有生成内容');
    expect(worker).not.toContain('没有文字回复');
    expect(worker).not.toContain('这条消息在云端排队太久');
    expect(worker).not.toContain('这一轮云端生成失败了');
});

it('uses Taiwan wording instead of 配置 in main chat theater and memory palace prompts', () => {
    const chat = read('apps/Chat.tsx');
    expect(chat).toContain("setTheaterError('小劇場生成失敗，請檢查 API 設定或稍後重試。');");
    expect(chat).toContain("addToast('請先在記憶宮殿設定頁設定向量 API，並設定對話 API 或記憶副 API', 'error');");
    expect(chat).not.toContain('請檢查 API 配置');
    expect(chat).not.toContain('記憶宮殿設定中配置向量 API');
});
