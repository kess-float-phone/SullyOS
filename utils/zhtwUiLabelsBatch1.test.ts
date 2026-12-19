import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 繁中介面第一批：群聊、角色／日程設定、見面與通話的確認框。
// 只釘住使用者看得到的字串；模型提示、埋點名稱、寫入資料的內容與比對用字串不在此列。
// 每組是 [目前的簡體片段, 預期的繁體片段]，片段帶引號或標點，避免撞到註解與內部字串。
type Pair = [before: string, after: string];

const check = (path: string, pairs: Pair[]) => {
    const source = readFileSync(path, 'utf8');
    // soft：一次列出整個檔案所有未修的項目
    for (const [before, after] of pairs) {
        expect.soft(source.includes(after), `${path} 缺少：${after}`).toBe(true);
        expect.soft(source.includes(before), `${path} 仍有：${before}`).toBe(false);
    }
};

describe('zh-TW UI labels, batch 1', () => {
    it('group chat', () => {
        check('apps/GroupChat.tsx', [
            ['`剩 ${m.shares - m.claims.length} 份可抢`', '`剩 ${m.shares - m.claims.length} 份可搶`'],
            ["status === 'done' ? '已领完' : '已过期'", "status === 'done' ? '已領完' : '已過期'"],
            ["`待 ${nameOf(m.targetId || '')} 领取`", "`待 ${nameOf(m.targetId || '')} 領取`"],
            ["'已退回' : '已过期'", "'已退回' : '已過期'"],
            ["addToast('已复制到剪贴板'", "addToast('已複製到剪貼簿'"],
            ['条消息`', '則訊息`'],
            ["addToast('回溯对话中...'", "addToast('回溯對話中...'"],
            ["addToast('群头像已修改'", "addToast('群組頭像已修改'"],
            ["addToast('消息太少，无需清理'", "addToast('訊息太少，無需清理'"],
            ["条记录${preserveContext ? ' (保留最近10条)' : ''}", "則記錄${preserveContext ? ' (保留最近10則)' : ''}"],
            ["'份数至少 1 份'", "'份數至少 1 份'"],
            ["'每份至少 0.01，份数太多啦'", "'每份至少 0.01，份數太多啦'"],
            ["'选一位成员作为专属红包对象'", "'選一位成員作為專屬紅包對象'"],
            ["expired: '红包已过期'", "expired: '紅包已過期'"],
            ["already_claimed: '你已经抢过这个红包了'", "already_claimed: '你已經搶過這個紅包了'"],
            ["sold_out: '手慢了，红包已被领完'", "sold_out: '手慢了，紅包已被領完'"],
            ["not_target: '这个红包不是发给你的'", "not_target: '這個紅包不是發給你的'"],
            ["not_pending: '红包已经被处理过了'", "not_pending: '紅包已經被處理過了'"],
            ["`你抢到了 ¥${outcome.amount}` : '已退回红包'", "`你搶到了 ¥${outcome.amount}` : '已退回紅包'"],
            ['条会保留原文；热区以前暂无可整理记录`', '則會保留原文；熱區以前暫無可整理記錄`'],
            ['条旧群聊整理成公共话题盒…`', '則舊群聊整理成公共話題盒…`'],
            ['条旧群聊…`', '則舊群聊…`'],
            ["'总结格式无法解析'", "'總結格式無法解析'"],
            ['已成盒，并送达 ${groupForArchive.members.length} 位成员私聊`', '已成盒，並送達 ${groupForArchive.members.length} 位成員私聊`'],
            ["label: '群聊记忆规则'", "label: '群聊記憶規則'"],
            ['placeholder="共同回忆总结"', 'placeholder="共同回憶總結"'],
            ["'總金額' : '金额'", "'總金額' : '金額'"],
            ['>发给 {nameOf', '>發給 {nameOf'],
            ["addToast('已还原本群白框'", "addToast('已還原本群白框'"],
            ['placeholder="例如：卡片统一用暖色系、圆角 16px；多用进度条和标签组……"', 'placeholder="例如：卡片統一用暖色系、圓角 16px；多用進度條和標籤組……"'],
        ]);
    });

    it('character settings page', () => {
        check('apps/Character.tsx', [
            ['`已拉取音色：系统 ', '`已拉取音色：系統 '],
            [' / 复刻 ${result.voice_cloning.length}', ' / 複刻 ${result.voice_cloning.length}'],
            ['`已应用音色：', '`已套用音色：'],
            ["'已有同名分组'", "'已有同名分組'"],
            ['`已关闭聊天时间感知。', '`已關閉聊天時間感知。'],
            ["'已挂载该世界书'", "'已掛載該世界書'"],
            ['`已挂载: ${book.title}`', '`已掛載: ${book.title}`'],
            ['`已挂载「${category}」共 ${addedCount} 条词条`', '`已掛載「${category}」共 ${addedCount} 條詞條`'],
            ["'该本世界书已全部挂载'", "'該本世界書已全部掛載'"],
            ['`已整组挂载「${groupName}」共 ${addedCount} 条词条`', '`已整組掛載「${groupName}」共 ${addedCount} 條詞條`'],
            ["'该分组内的世界书已全部挂载'", "'該分組內的世界書已全部掛載'"],
            ['，详情见控制台`', '，詳情見主控台`'],
            ['月记忆精炼完成`', '月記憶精煉完成`'],
            ["'后台任务完成：记忆已保存到原角色'", "'背景任務完成：記憶已儲存到原角色'"],
            ['`已刪除 ${ids.length} 条记忆`', '`已刪除 ${ids.length} 條記憶`'],
            ["'关联的宫殿记忆已不存在，档案文本仍保留；关闭宫殿后可按传统档案编辑'", "'關聯的宮殿記憶已不存在，檔案文字仍保留；關閉宮殿後可按傳統檔案編輯'"],
            ["addToast('记忆已更新'", "addToast('記憶已更新'"],
            ["new Error('空响应')", "new Error('空回應')"],
            ['`${dateStr} 已强制重新总结`', '`${dateStr} 已強制重新總結`'],
            ["addToast('核心记忆已更新'", "addToast('核心記憶已更新'"],
            ["shareTitle: '记忆档案'", "shareTitle: '記憶檔案'"],
            ["addToast('内容已自动复制到剪贴板'", "addToast('內容已自動複製到剪貼簿'"],
            ['，建议分 ${importLengthInfo.suggestedBatches} 批匯入`', '，建議分 ${importLengthInfo.suggestedBatches} 批匯入`'],
            ["'准备清洗：只整理时间和结构，不压缩内容…'", "'準備清洗：只整理時間和結構，不壓縮內容…'"],
            ["批未能无损清洗：${failedBatch.error || '完整性校验失败'}。本次没有写入任何记忆`", "批未能無損清洗：${failedBatch.error || '完整性校驗失敗'}。本次沒有寫入任何記憶`"],
            ["'没有整理出可导入的记忆'", "'沒有整理出可匯入的記憶'"],
            ['`成功匯入 ${newMems.length} 条记忆`', '`成功匯入 ${newMems.length} 條記憶`'],
            ['`后台任务完成：已保存 ', '`背景任務完成：已儲存 '],
            ["`错误: ${e.message || '未知错误'}`", "`錯誤: ${e.message || '未知錯誤'}`"],
            ['`批量总结失败：${totalDays} 天均未生成记忆（请检查 API/模型）`', '`批次總結失敗：${totalDays} 天均未生成記憶（請檢查 API/模型）`'],
            ['`批量总结完成：${okCount}/${totalDays} 天成功（部分失败）`', '`批次總結完成：${okCount}/${totalDays} 天成功（部分失敗）`'],
            ['`批量总结完成：已生成 ${okCount} 条记忆`', '`批次總結完成：已生成 ${okCount} 條記憶`'],
            ["'印象档案已更新'", "'印象檔案已更新'"],
            ["'后台任务完成：印象已更新到原角色'", "'背景任務完成：印象已更新到原角色'"],
            ["shareTitle: '导出角色卡'", "shareTitle: '匯出角色卡'"],
            ["'糯米机仅支持导入糯米机专用格式角色卡，无法导入酒馆角色卡。'", "'糯米機僅支援匯入糯米機專用格式角色卡，無法匯入酒館角色卡。'"],
            ["err.message || '导入失败'", "err.message || '匯入失敗'"],
            ["addToast('头像 URL 已移除'", "addToast('頭像 URL 已移除'"],
            ["['legacy', '经典参数']", "['legacy', '經典參數']"],
            ["['natural-v2', '新版自然参数']", "['natural-v2', '新版自然參數']"],
            ["['system', '系统音色']", "['system', '系統音色']"],
            ["['voice_cloning', '复刻音色']", "['voice_cloning', '複刻音色']"],
            ["aria-label={'取消挂载 ' + wb.title}", "aria-label={'取消掛載 ' + wb.title}"],
            ['placeholder="在此粘贴从别处带来的记忆文本…"', 'placeholder="在此貼上從別處帶來的記憶文字…"'],
            ['placeholder="输入提示词内容..."', 'placeholder="輸入提示詞內容..."'],
            ["addToast('已复制', 'success')", "addToast('已複製', 'success')"],
            // 按鈕本身已是「仍然刪除」，旁邊的說明卻還是簡體
            ['选「仍然删除」的话，残留的任务之后可能仍会到点推送', '選「仍然刪除」的話，殘留的任務之後可能仍會到點推送'],
        ]);
    });

    it('character settings components', () => {
        check('components/character/CharacterUserPersonaEditor.tsx', [
            ["label: '名字 / 称呼'", "label: '名字 / 稱呼'"],
            ["placeholder: '留空沿用档案里的名字'", "placeholder: '留空沿用檔案裡的名字'"],
            ["placeholder: '在 TA 面前的样子'", "placeholder: '在 TA 面前的樣子'"],
            ["label: '补充设定'", "label: '補充設定'"],
            ["placeholder: '只对这个角色补充的设定'", "placeholder: '只對這個角色補充的設定'"],
        ]);
        check('components/character/ProfileTextField.tsx', [
            ["'展开编辑' + label", "'展開編輯' + label"],
            ["'全屏编辑' + label", "'全螢幕編輯' + label"],
            ["aria-label={'编辑' + label}", "aria-label={'編輯' + label}"],
        ]);
        check('components/character/CharacterLinkActions.tsx', [
            ["name: '未分组'", "name: '未分組'"],
            ["'继承失败'", "'繼承失敗'"],
        ]);
    });

    it('schedule app and schedule cards', () => {
        check('apps/ScheduleApp.tsx', [
            ["'保存失败，请重试'", "'儲存失敗，請重試'"],
            ["'这位角色在同一时刻已有约定，请调整时间'", "'這位角色在同一時刻已有約定，請調整時間'"],
            ["const noun = entry.type === 'task' ? '约定' : '纪念日';", "const noun = entry.type === 'task' ? '約定' : '紀念日';"],
            ["'条目已变更，请重新打开'", "'項目已變更，請重新開啟'"],
            ["'正在读你的完成记录…' : '正在为你写纪念日留言…'", "'正在讀你的完成記錄…' : '正在為你寫紀念日留言…'"],
            ["'AI 未返回正文，请重试'", "'AI 未回傳內文，請重試'"],
            ["'生成失败，请重试'", "'生成失敗，請重試'"],
            ["aria-label={'为' + noun", "aria-label={'為' + displayNoun"],
            ["' 设置系统闹钟'", "' 設定系統鬧鐘'"],
            ["'请 TA 结合当下回信'", "'請 TA 結合當下回信'"],
            ["'听' + role.name + '再说一句' : '让' + role.name + '说点什么'", "'聽' + role.name + '再說一句' : '讓' + role.name + '說點什麼'"],
            ["'TA 写给我' : '我写给 TA'", "'TA 寫給我' : '我寫給 TA'"],
            ["'恢复约定 ' : '完成约定 '", "'恢復約定 ' : '完成約定 '"],
            ["['active','进行中'],['capsules','时光胶囊'],['history','履约册']", "['active','進行中'],['capsules','時光膠囊'],['history','履約冊']"],
        ]);
        check('components/schedule/ScheduleCard.tsx', [
            ["'头图保存失败，请重试'", "'頭圖儲存失敗，請重試'"],
        ]);
        check('components/schedule/ScheduleHomeWidget.tsx', [
            ["currentSlot ? '现在' : '休息'", "currentSlot ? '現在' : '休息'"],
        ]);
        check('components/schedule/ScheduleAppearanceButton.tsx', [
            ["'已还原原版日程卡片'", "'已還原原版日程卡片'"],
            ["['accentColor', '强调'", "['accentColor', '強調'"],
            ['confirm="还原"', 'confirm="還原"'],
        ]);
    });

    it('meeting and call confirm dialogs', () => {
        check('apps/DateApp.tsx', [
            ["title: '删除这条见面记录？'", "title: '刪除這則見面記錄？'"],
            ["message: '删除后无法恢复，对应对话片段也会从见面记录里移除。'", "message: '刪除後無法復原，對應對話片段也會從見面記錄裡移除。'"],
            ["confirmText: '确认删除'", "confirmText: '確認刪除'"],
        ]);
        check('apps/CallApp.tsx', [
            ["title: '移除虚拟摄像头图片？'", "title: '移除虛擬攝影機圖片？'"],
            ["message: '确定移除当前保存的虚拟摄像头静态图片吗？'", "message: '確定移除目前儲存的虛擬攝影機靜態圖片嗎？'"],
            ["title: '换个说法？'", "title: '換個說法？'"],
            ["message: '将重新生成这句回复，并覆盖当前的台词和语音。'", "message: '將重新生成這句回覆，並覆蓋目前的台詞和語音。'"],
        ]);
    });
});
