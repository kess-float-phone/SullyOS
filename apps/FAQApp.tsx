import { MEMORY_GUIDE_DISPLAY_SECTIONS, MEMORY_GUIDE_SECTIONS } from '../utils/memoryGuide';
import { SAR_CHANGELOG } from '../utils/sarUpdate';
import { HOME_CHANGELOG } from '../utils/homeUpdate';

import React, { useEffect, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID } from '../types';
import { useAppShortcut } from '../utils/appShortcutLaunch';
import { SULLY_HELP_DESK_ID } from '../utils/sullyIdentity';
import { buildHelpDeskKnowledge } from '../utils/sullyHelpDesk';
import { SullyHelpDesk } from '../components/SullyHelpDesk';
import { Sparkle } from '@phosphor-icons/react';
import {
    FAQ_TARGET_SECTION_KEY,
    CHANGELOG_2026_04,
    CHANGELOG_2026_05,
    CHANGELOG_2026_05_10,
    CHANGELOG_2026_05_17,
    CHANGELOG_2026_05_27,
    CHANGELOG_2026_06_05,
    CHANGELOG_2026_06_14,
    CHANGELOG_2026_06_21,
    CHANGELOG_2026_06_26,
    CHANGELOG_2026_07_10,
    CHANGELOG_2026_08_03,
    CHANGELOG_2026_08_10,
    CHANGELOG_2026_08_30,
} from '../components/UpdateNotificationEvent';
import { trackEvent } from '../utils/analytics';
import { IS_IOS_PACKAGE } from '../utils/iosPackage';

const FAQ_DATA = [
    {
        display: {"q": "記憶連結去哪了？私聊出現多餘標籤、排程提示或錯位的譯文怎麼辦？", "reason": "「記憶連結」現在叫「對話校準」，可修補記憶、修復格式或重寫這一輪。", "solution": "在私聊點「＋ → 對話校準」，也可以長按氣泡進入。選「修復格式」，填寫要修的地方，或直接檢查並修復。先對照原版，確認後再點「採用新版」。角色記錯事時，改用「記憶修補」。"},
        q: '记忆链接去哪了？私聊里露出了标签、排程提示或错位的译文怎么办？',
        reason: '原来的「记忆链接」已改名为「对话校准」。记忆修补、格式修复和本轮重写都在这里。',
        solution: '私聊点「＋ → 对话校准」，或长按任意气泡选「对话校准」。打开「修复格式」，写明哪句不对，也可以留空直接点「检查并修复本轮」。模型只校对最近一轮的待修回复。对照原版，满意后点「采用新版」。若是角色记错了事实，选「记忆修补」。',
        icon: 'https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4ac.png',
        color: 'bg-violet-50 text-violet-700',
    },
    {
        display: {"q": "重新生成這輪回覆後，角色還記得舊版嗎？", "reason": "在你確認前，聊天記錄仍保留原版。", "solution": "在私聊點「＋ → 重新生成」。想先預覽，請從「對話校準」進入；可選整輪或部分氣泡，也可補充重寫方向。點「採用新版」後才會替換氣泡，以後的聊天會參考確認後的內容。"},
        q: '重新生成本轮回复后，角色还会记得旧版吗？',
        reason: '生成的候选先留在预览里，聊天记录在确认前仍是原版。',
        solution: '私聊点「＋ → 重新生成」可直接重写整轮，确认时可勾选「不再提示」。要先看候选，请进「对话校准 → 重新生成」，选择整轮或其中一个或多个气泡，可填重写方向和原因，再点「生成候选回复」。展开「查看原版」进行对照。「保留原版」或退出会丢弃候选；点「采用新版」才替换气泡，以后的聊天上下文使用定稿。如果预览期间来了新消息、原文有改动或这一轮已归档，需要重新核对。',
        icon: 'https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4ac.png',
        color: 'bg-blue-50 text-blue-700',
    },
    {
        display: {"q": "iPhone 上怎麼離開見面的淺色閱讀和頭貼設定？", "reason": "淺色閱讀和頭貼選項都在見面模式的場景設定。", "solution": "點狀態列下方左上角的返回箭頭。"},
        q: 'iPhone 上怎么退出见面的浅色阅读和头像设置？',
        reason: '「当前美化」「浅色阅读模式」「阅读模式显示头像」都在见面的「场景布置」页。',
        solution: IS_IOS_PACKAGE ? '点状态栏下方左上角的返回箭头。' : '点状态栏下方左上角的返回箭头。若旧页面的箭头仍贴着系统状态栏，重新打开糯米机或刷新网页，载入更新后再进入场景布置。',
        icon: 'https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4f1.png',
        color: 'bg-teal-50 text-teal-700',
    },
    {
        display: {
            q: "角色的記憶會互通嗎？自動和手動整理怎麼選？",
            reason: "這裡整理了聊天、通話和見面等功能如何使用記憶。",
            solution: MEMORY_GUIDE_DISPLAY_SECTIONS.map(([title, text]) => title + '\n' + text).join('\n\n'),
        },
        q: '角色的记忆如何互通？自动与手动整理怎么选？',
        reason: '聊天、通话、见面与其他 App 的记忆说明。',
        solution: MEMORY_GUIDE_SECTIONS.map(([title, text]) => '**' + title + '**\n' + text).join('\n\n'),
        icon: 'https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f9e0.png',
        color: 'bg-violet-50 text-violet-700',
    },
    {
        display: {"q": "1. 網頁打不開、白畫面或按鈕沒反應", "reason": "先分辨是整個 App 打不開，還是只有特定頁面出錯。", "solution": "確認網路後重新開啟。如果還是不行，記下出問題的頁面、剛才做了什麼，以及錯誤訊息；截圖前先遮住私人資料。"},
        q: "1. 进不去网页 / 白屏 / 点了没反应",
        supportAnswer: "先问整台小手机还是单个页面白屏、在哪个操作后发生；只凭白屏无法确认是网络还是界面加载问题。",
        reason: "网络有点小脾气，不够通畅。",
        solution: "需要一点点“魔法”才能连上外网。\n如果你不知道什么是“梯子/魔法”，请自行搜索一下~ \n这不是软件坏啦，是网路不通。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1fa84.png",
        color: "bg-blue-50 text-blue-700"
    },
    {
        display: {"q": "2. 傳了訊息，角色怎麼沒回？", "reason": "如果沒開自動回覆，傳出去後可能還要手動請他回覆。", "solution": "先點聊天頁右上角的閃電按鈕。如果希望傳完就收到回覆，可在聊天設定開啟自動回覆。"},
        q: "2. 发了消息，角色不回我？",
        reason: "为了帮大家省额度，角色不会自动秒回，他在等你戳他。",
        solution: "发完消息后，请注意观察顶部标题栏右边的 **闪电按钮**。\n点一下它，戳戳他，他就会思考并回复啦！\n也可以在聊天设置里开启“发送按钮代替生成按钮”或“自动回复”，所有私聊统一生效。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4a4.png",
        color: "bg-yellow-50 text-yellow-700"
    },
    {
        display: {"q": "3. 為什麼載入不到模型清單？", "reason": "可能是 API 網址或類型不合，或供應商沒有提供清單。", "solution": "對照 API 供應商提供的網址及類型，確認沒有多餘空格。不是每個網址都要加 /v1；請依供應商的說明填寫。"},
        q: "3. 为什么拉取不到模型列表？",
        supportAnswer: "核对服务商给的接口地址、接口类型和模型列表支持情况。不同接口的路径约定不同，不能统一追加 /v1。",
        reason: "很多时候是填写的地址（URL）差了一点点。",
        solution: "请仔细检查你的链接：\n1. 后面是不是漏掉了 `/v1` 这个小尾巴？\n2. 复制时是否多带了空格？\n3. 地址不对是敲不开门的哦。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f50d.png",
        color: "bg-red-50 text-red-700"
    },
    {
        display: {"q": "4. 出現紅色的 API 錯誤", "reason": "原因要看錯誤訊息，可能是金鑰、額度、模型或請求內容。", "solution": "先看錯誤代碼和文字。只有明確顯示對話內容太長時，才需要縮短聊天原文範圍。回報錯誤時不要附 API 金鑰。"},
        q: "4. 出现红色弹窗 (API 报错)",
        supportAnswer: "看报错状态、调用用途和去掉隐私的错误短句，按接口排查手册判断；仅在提示上下文过长时检查原文范围。",
        reason: "情况A：如果你最近发了很多高清图，或者聊得太久了。\n情况B：没发图也报错？可能是提供接口的那边欠费或波动。",
        solution: "**情况A**：进【设置】，把“上下文条数”调低一点（例如 20-50）。\n**情况B**：请直接联系提供接口的那一方哦，模拟器本身是无辜哒。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/26a0.png",
        color: "bg-orange-50 text-orange-700"
    },
    {
        display: {"q": "5. 怎麼換氣泡或匯入角色？", "reason": "氣泡樣式在聊天室；角色匯入使用糯米支援的格式。", "solution": "換氣泡：點聊天室上方的角色名稱，找「氣泡樣式」。\n匯入角色：使用糯米匯出的原始檔或 PNG 分享卡原圖。不要用截圖或經過壓縮的圖片。"},
        q: "5. 气泡主题 / 导入角色",
        reason: "想要个性化？想换角色？",
        solution: "**换气泡**：\n点顶部的名字 → 下滑找“气泡样式”。\n\n**导角色**：\n支持本模拟器导出的原格式文件与 PNG 分享卡原图。PNG 请传原文件，截图或压缩图不能恢复其中的数据；不兼容其他小手机角色卡。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f3a8.png",
        color: "bg-purple-50 text-purple-700"
    },
    {
        display: {"q": "6. API 不穩定怎麼辦？", "reason": "不同供應商的可用狀況不一樣。", "solution": "先確認是哪個 API 和模型出錯，再查供應商的狀態或帳號額度。回報時只提供必要的錯誤資訊。"},
        q: "6. 碎碎念：关于 API（接口）",
        reason: "接口不稳定？总是报错？",
        solution: "公益的不稳定是常态。\n接口本身的问题请找提供接口的那一方。\n作者和群友也是为爱发电，但是大家并不是专业的。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4ac.png",
        color: "bg-slate-50 text-slate-700"
    },
    {
        display: {"q": "7. 遇到問題怎麼回報？", "reason": "知道問題發生在哪個畫面、做了哪些操作，才比較容易找出原因。", "solution": "記下操作步驟，附上遮住私人資料的截圖或錯誤文字。不要貼完整備份、聊天記錄或金鑰。"},
        q: "7. 遇到奇怪的 Bug 怎么办？",
        supportAnswer: "先记录所在页面、复现步骤和去掉私密信息的错误原文。客服窗口只能协助排查，无法接收备份或代为报修。",
        reason: "可以在群里问，但严肃报修需要“病历本”。",
        solution: "请去桌面【设置】→【数据备份】导出 JSON 文件发给我。\n只有复现了问题，才能修好它。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f691.png",
        color: "bg-rose-50 text-rose-700"
    },
    {
        display: {"q": "8. 怎麼提問比較好？", "reason": "先說你在哪個畫面、做了什麼、原本預期看到什麼。", "solution": "有截圖會更好；先遮住帳號、金鑰和私聊內容。"},
        q: "8. 关于提问礼仪",
        reason: "拒绝低气压。",
        solution: "遇到问题深呼吸，直接发截图 + 描述发生了什么。\n欢迎大家积极讨论，但是避免通篇抱怨，散发负面情绪解决不了问题，还会劝退想帮你的人。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/2764.png",
        color: "bg-pink-50 text-pink-700"
    },
    {
        display: {"q": "9. 怎麼換小屋裡的角色圖？", "reason": "小屋的 Q 版角色圖和聊天頭貼是分開的。", "solution": "在小屋進入裝潢模式，點畫面中央的角色，選一張透明背景的圖片上傳。"},
        q: "9. 小屋里角色立绘怎么更换？",
        reason: "想给角色换个造型/衣服。",
        solution: "1. 进入小屋，点击顶部的「装修」按钮进入编辑模式。\n2. **直接点击**画面中央的角色小人。\n3. 选择一张透明背景的图片上传即可。\n(注意：这里更换的是小屋专属的 Q 版/Chibi 立绘，不是聊天头像哦)",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f3e0.png",
        color: "bg-indigo-50 text-indigo-700"
    },
    {
        display: {"q": "10. 匯入表情貼圖後沒顯示？", "reason": "先確認圖片連結能直接開啟。", "solution": "在私聊點笑臉，選分類，再點圖片格的「＋」。每行填一個「名稱--圖片直連」。已匯入但顯示破圖時，點分類欄的鉛筆，用重新整理排查功能查看失效連結。"},
        q: "10. 导入的表情包不显示 / 导入没反应？",
        reason: "通常是格式不对，或者链接无效。",
        solution: "在私聊点笑脸，选分类 → 图片格的「＋」，每行填一个 `名字--图片直链`，点「添加至当前分类」。直链打开应直接显示图片，也可以没有文件后缀。\n已经导入却出现破图时，点分类栏最右的铅笔 →「刷新排查」。可以查看失效名单，确认后清除。显示「待重试」的表情会保留。",
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f5bc.png",
        color: "bg-cyan-50 text-cyan-700"
    },
    {
        display: {"q": "11. 點聊天輸入欄沒反應，或鍵盤沒跳出來？", "reason": "先確認是否在更換氣泡或匯入聊天裝扮後才發生。", "solution": "先試預設氣泡並關閉這個角色的聊天背景。「設定 → 外觀急救 → 一鍵還原全部聊天白框美化（救援）」會清掉全域與所有角色的白框 CSS，確定不需要現有搭配再用。若還是沒好，請照第 7 題回報，不必附備份。"},
        q: "11. 点聊天输入框没反应 / 键盘唤不起来？",
        supportAnswer: "询问是否在导入美化后发生。先试默认气泡和关闭该角色聊天背景。若考虑「設定 → 外觀急救 → 一鍵還原全部聊天白框美化（救援）」，先说明它会重置全局和所有角色的白框 CSS，让用户决定是否保留自己的搭配。",
        reason: "多半是随备份一起导入的美化在捣乱：白框自定义 CSS、气泡主题或聊天背景把输入框盖住/禁用了。这类数据跟着备份走，所以重启、重新导入备份都没用，而全新页面（没导数据）反而正常。",
        solution: "按顺序排查：\n1. 【設定】→【外觀急救】→ **一鍵還原全部聊天白框美化（救援）**（清掉全局和所有角色的白框 CSS）。\n2. 点顶部角色名 → 把「气泡样式」换回默认。\n3. 关掉该角色的聊天背景图。\n4. " + (IS_IOS_PACKAGE ? "仍复现请把备份 JSON 按第 7 条发给作者。" : "还不行：换个浏览器（如 Safari）打开同一链接导入备份试试；仍复现请把备份 JSON 按第 7 条发给作者。"),
        icon: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/2328.png",
        color: "bg-teal-50 text-teal-700"
    }
];

interface ChangelogEntry {
    id: string;
    title: string;
    subtitle: string;
    date: string;
    src: string;
    accent: string;
    // 更新來源：'fork' 是我們二改加上的，沒標的都是原作者更新。列表依此分區顯示。
    source?: 'fork' | 'upstream';
    display?: { title: string; subtitle: string };
}

const CHANGELOG_ENTRIES: ChangelogEntry[] = [
    {
        id: 'changelog-fork-2026-12-17',
        title: '2026 年 12 月 15–17 日 · 二改更新',
        subtitle: '繁體中文與台灣用語 · LINE 接入（記憶橋接、主動訊息）· Threads 接入（唯讀預設、發文獨立開關）· 即時對話對帳與跨頻道活動時間線 · 自備金鑰 BYOK · 五個生活引擎 · YouTube 音樂一起聽',
        display: { title: "2026 年 12 月 15–17 日 · 二改更新", subtitle: "繁體中文與台灣用語 · LINE 接入（記憶橋接、主動訊息）· Threads 接入（唯讀預設、發文獨立開關）· 即時對話對帳與跨頻道活動時間線 · 自備金鑰 BYOK · 五個生活引擎 · YouTube 音樂一起聽" },
        date: '2026-12-17',
        src: 'changelogs/2026-12-17-fork.html',
        accent: 'from-emerald-100 to-teal-100 border-emerald-200',
        source: 'fork',
    },
    {
        id: 'changelog-2026-11-24',
        title: '2026 年 11 月 24 日 · 主动消息 2.0 · 同一个人',
        subtitle: '云端消息的温度、回复长度、心象跟随 API 设置 · 云端看到的聊天记录更准（译文、表情识图、世界书）· 定时消息后心情跟着更新 · 离开后消息与见面离开提醒分清你怎么走开 · 隔着手机也知道你那边几点 · MCP 破坏性工具的云端开关 · 换 API 云端马上跟上',
        display: { title: "2026 年 11 月 24 日 · 主動訊息 2.0 · 同一個人", subtitle: "雲端訊息的溫度、回覆長度、心象跟隨 API 設定 · 雲端看到的聊天記錄更準（譯文、表情識圖、世界書）· 定時訊息後心情跟著更新 · 離開後訊息與見面離開提醒會區分你是怎麼離開的 · 隔著手機也知道你那邊幾點 · MCP 破壞性工具的雲端開關 · 換 API 後雲端馬上跟上" },
        date: '2026-11-24',
        src: 'changelogs/2026-11-24.html',
        accent: 'from-sky-100 to-violet-100 border-sky-200',
    },
    {
        id: HOME_CHANGELOG,
        title: '3D 家园测试版 · 住进同一个日常',
        subtitle: '当面聊天接入上下文 · 小手机线上私聊 · 说话邀请与自动开口图解',
        display: { title: "3D 家園測試版 · 住進同一個日常", subtitle: "面對面聊天會帶入先前的對話 · 小手機線上私聊 · 開口邀請與角色主動接話圖解" },
        date: '2026-10-07',
        src: 'changelogs/2026-10-home3d-beta.html',
        accent: 'from-orange-50 to-amber-50 border-orange-200',
    },
    {
        id: SAR_CHANGELOG,
        title: '2026 年 9 月 11 日 · 彼方来信 · SAR',
        subtitle: 'SAR 活动室与星级故事 · 钓鱼和恐龙花园 · 芯片、推演与模块 · 私聊发送习惯 · PNG 图片分享',
        display: { title: "2026 年 9 月 11 日 · 彼方來信 · SAR", subtitle: "SAR 活動室與星級故事 · 釣魚和恐龍花園 · 晶片、推演與模組 · 私聊傳送習慣 · PNG 圖片分享" },
        date: '2026-09-11',
        src: 'changelogs/2026-9-11.html',
        accent: 'from-emerald-50 to-amber-50 border-emerald-200',
    },
    {
        id: CHANGELOG_2026_08_30,
        title: '2026 年 8 月 30 日 · 协同工作台',
        subtitle: '角色协同工作双模式 · Word / PDF 与文件交付 · 可安装美化、角色卡和世界书 · 独立文件库与归档记忆 · 协同数据随系统备份导入导出',
        display: { title: "2026 年 8 月 30 日 · 協作工作台", subtitle: "角色協作有兩種模式，可交付 Word、PDF 和其他檔案 · 可安裝外觀、角色卡和世界書 · 獨立檔案庫與歸檔記憶 · 資料可隨系統備份匯入、匯出" },
        date: '2026-08-30',
        src: 'changelogs/2026-8-30.html',
        accent: 'from-indigo-100 to-stone-100 border-indigo-200',
    },
    {
        id: CHANGELOG_2026_08_10,
        title: '2026 年 8 月 10 日 · Live2D 陪伴升级',
        subtitle: '新增 VRM / Live2D 视频通话 · 新增面向 Live2D 的「触感陪伴」桌面主题',
        display: { title: "2026 年 8 月 10 日 · Live2D 陪伴升級", subtitle: "新增 VRM／Live2D 視訊通話與為 Live2D 設計的「觸感陪伴」桌面主題" },
        date: '2026-08-10',
        src: 'changelogs/2026-8-10.html',
        accent: 'from-emerald-100 to-sky-100 border-emerald-200',
    },
    {
        id: CHANGELOG_2026_08_03,
        title: '2026 年 8 月 3 日 · 主动消息 2.0',
        subtitle: '角色到点自己发消息，App 关着也收得到 · 三种排任务的方式（面板 / 聊天里说一句 / 角色给自己排）· 到点现取时间天气节日热搜与当天作息 · 连发不重样、只做事时不推空消息 · 后台照样能用 MCP 与搜索 · 想找话说的那类会让路，闹钟和承诺照发 · 需自部署 Cloudflare Worker + D1',
        display: { title: "2026 年 8 月 3 日 · 主動訊息 2.0", subtitle: "角色時間到了會自己傳訊息，App 關著也收得到 · 三種排任務的方式（面板／聊天裡說一句／角色幫自己排）· 時間到時即時取得時間、天氣、節日、熱搜與當天作息 · 連續傳送不重複、只做事時不推送空訊息 · 背景照樣能用 MCP 與搜尋 · 想找話聊的那類訊息會讓路，鬧鐘和承諾照常傳送 · 需自行部署 Cloudflare Worker + D1" },
        date: '2026-08-03',
        src: 'changelogs/2026-8-3.html',
        accent: 'from-violet-100 to-sky-100 border-violet-200',
    },
    {
        id: CHANGELOG_2026_07_10,
        title: '2026 年 7 月 10 日 · 生活统计',
        subtitle: '档案「生活统计」四模块 + 角色注入代记 · 彼方全服写诗 · 捏人换画风 + PSD 批量导入 + 手办区 · 神经链接角色分组 · 小屋装修大升级 + 家园「凌晨」段 · 记忆宫殿门牌（测试中）· 专属提示铃声 · 壁纸/小屋图改存 Blob · 一大批 iOS 适配与散修',
        display: { title: "2026 年 7 月 10 日 · 生活統計", subtitle: "檔案中的「生活統計」新增四個模組，角色也能代為記錄 · 彼方全站寫詩 · 捏人可換畫風、批次匯入 PSD，並新增手辦區 · 神經連結可將角色分組 · 更新小屋裝修與家園凌晨時段 · 記憶宮殿門牌（測試中）· 專屬提示鈴聲 · 桌布和小屋圖片改用 Blob 儲存 · iOS 相容性與其他修正" },
        date: '2026-07-10',
        src: 'changelogs/2026-7-10.html',
        accent: 'from-rose-100 to-violet-100 border-rose-200',
    },
    {
        id: CHANGELOG_2026_06_26,
        title: '2026 年 6 月 26 日 · 梦境盲盒',
        subtitle: '小屋梦境系统（进屋刷新 · 集齐 13 款梦境盲盒）· 查手机联系人模式 + 智能体（char 的小手机）· 见面状态栏与设置前移 · 日程窥得更细 · 时间感知归位神经链接 · TTS 新增鱼声 API',
        display: { title: "2026 年 6 月 26 日 · 夢境盲盒", subtitle: "進小屋可更新夢境，集齊 13 款夢境盲盒 · 查手機支援聯絡人模式和角色代理人 · 見面的狀態列和設定位置調整 · 日程細節增加 · 時間感知移到神經連結 · TTS 新增魚聲 API" },
        date: '2026-06-26',
        src: 'changelogs/2026-6-26.html',
        accent: 'from-indigo-100 to-violet-100 border-indigo-200',
    },
    {
        id: CHANGELOG_2026_06_21,
        title: '2026 年 6 月 21 日 · 查手机翻新',
        subtitle: '查手机 UI 翻新 + 新增「人格模拟」（可指定一场 Screenlife 演出，设置里可选是否发送给角色）· 外观新增手游风 · 小红书 Lite 可直接分享帖子给角色',
        display: { title: "2026 年 6 月 21 日 · 查手機翻新", subtitle: "查手機介面更新，新增「人格模擬」，可指定一場 Screenlife 演出，並在設定選擇是否傳給角色 · 新增手機遊戲風格外觀 · 小紅書 Lite 可直接分享貼文給角色" },
        date: '2026-06-21',
        src: 'changelogs/2026-6-21.html',
        accent: 'from-violet-100 to-fuchsia-100 border-violet-200',
    },
    {
        id: CHANGELOG_2026_06_14,
        title: '2026 年 6 月 14 日 · 家园上线',
        subtitle: '小屋翻新 · 「家园」多角色大世界（真实时间 / 模拟时间二选一）· 瑞幸咖啡点单',
        display: { title: "2026 年 6 月 14 日 · 家園上線", subtitle: "小屋翻新 · 「家園」支援多角色共同世界，可選真實時間或模擬時間 · 瑞幸咖啡點餐" },
        date: '2026-06-14',
        src: 'changelogs/2026-6-14.html',
        accent: 'from-violet-100 to-purple-100 border-violet-200',
    },
    {
        id: CHANGELOG_2026_06_05,
        title: '2026 年 6 月 5 日 · 彼方上线',
        subtitle: '角色自主登入的 VR 小世界 · 邮局漂流信 · 留言簿原话上墙 · 隐藏小人',
        display: { title: "2026 年 6 月 5 日 · 彼方上線", subtitle: "角色可自行登入 VR 小世界 · 郵局漂流信 · 可張貼留言簿原文 · 可隱藏小人" },
        date: '2026-06-05',
        src: 'changelogs/2026-6-5.html',
        accent: 'from-indigo-100 to-purple-100 border-indigo-200',
    },
    {
        id: CHANGELOG_2026_05_27,
        title: '2026 年 5 月 27 日 · 小更新',
        subtitle: '情绪 buff 也接入 Instant Push · 发完即走，聊天和情绪都不用一直开着 App（附配置视频）',
        display: { title: "2026 年 5 月 27 日 · 小更新", subtitle: "情緒 buff 也接入 Instant Push · 傳完就能離開，聊天和情緒都不用一直開著 App（附設定影片）" },
        date: '2026-05-27',
        src: 'changelogs/2026-5-27.html',
        accent: 'from-rose-100 to-amber-100 border-rose-200',
    },
    {
        id: CHANGELOG_2026_05_17,
        title: '2026 年 5 月 17 日 · 小更新',
        subtitle: 'Instant Push 上线 · 发完文本就能锁屏走人，AI 回复自己回来',
        display: { title: "2026 年 5 月 17 日 · 小更新", subtitle: "Instant Push 上線 · 傳完文字就能鎖定螢幕離開，AI 回覆會自己送回來" },
        date: '2026-05-17',
        src: 'changelogs/2026-5-17.html',
        accent: 'from-teal-100 to-sky-100 border-teal-200',
    },
    {
        id: CHANGELOG_2026_05_10,
        title: '2026 年 5 月 10 日 · 小更新',
        subtitle: '「心象」上线 · 模型思考链可视化 + 约会（见面模式）bug 修复',
        display: { title: "2026 年 5 月 10 日 · 小更新", subtitle: "「心象」上線 · 可查看模型的思考鏈 · 修正約會（見面模式）的問題" },
        date: '2026-05-10',
        src: 'changelogs/2026-5-10.html',
        accent: 'from-purple-100 to-indigo-100 border-purple-200',
    },
    {
        id: CHANGELOG_2026_05,
        title: '2026 年 5 月更新',
        subtitle: 'GitHub 备份 · 音乐 App 网络优化 · 麦当劳 MCP · SULLY 默认皮肤 等',
        display: { title: "2026 年 5 月更新", subtitle: "GitHub 備份 · 音樂 App 網路最佳化 · 麥當勞 MCP · SULLY 預設外觀等更新" },
        date: '2026-05',
        src: 'changelogs/2026-5.html',
        accent: 'from-amber-100 to-orange-100 border-amber-200',
    },
    {
        id: CHANGELOG_2026_04,
        title: '2026 年 4 月更新',
        subtitle: '向量记忆 · 更新说明与配置指南',
        display: { title: "2026 年 4 月更新", subtitle: "向量記憶 · 更新說明與設定指南" },
        date: '2026-04',
        src: 'changelogs/2026-4.html',
        accent: 'from-indigo-100 to-purple-100 border-indigo-200',
    },
];

// iOS 包不显示提到包里没有的功能（小红书、彼方邮局与全服写诗）的更新说明（docs/ios-package.md）。
// 说明页是和网页版共用的静态文件，没法只删其中几句，所以整条隐藏。
const IOS_HIDDEN_CHANGELOG_SRC = new Set(['2026-11-24', '2026-8-3', '2026-7-10', '2026-6-21', '2026-6-5', '2026-5-27', '2026-5-17', '2026-4'].map(date => `changelogs/${date}.html`));
const VISIBLE_CHANGELOG_ENTRIES = IS_IOS_PACKAGE ? CHANGELOG_ENTRIES.filter(entry => !IOS_HIDDEN_CHANGELOG_SRC.has(entry.src)) : CHANGELOG_ENTRIES;

const helpDeskKnowledge = buildHelpDeskKnowledge(FAQ_DATA, VISIBLE_CHANGELOG_ENTRIES);

type Tab = 'faq' | 'changelog' | 'support';

const FAQApp: React.FC = () => {
    const { closeApp } = useOS();
    const [tab, setTab] = useState<Tab>('faq');
    const [activeChangelog, setActiveChangelog] = useState<ChangelogEntry | null>(null);

    useEffect(() => {
        try {
            const target = sessionStorage.getItem(FAQ_TARGET_SECTION_KEY);
            if (target) {
                sessionStorage.removeItem(FAQ_TARGET_SECTION_KEY);
                const entry = VISIBLE_CHANGELOG_ENTRIES.find(e => e.id === target);
                if (entry) {
                    setTab('changelog');
                    setActiveChangelog(entry);
                }
            }
        } catch { /* ignore */ }
    }, []);

    useAppShortcut(AppID.FAQ, intent => {
        if (intent.entryId === SULLY_HELP_DESK_ID) {
            setActiveChangelog(null);
            setTab('support');
        }
    });

    const handleBack = () => {
        if (activeChangelog) {
            setActiveChangelog(null);
            return;
        }
        closeApp();
    };

    const headerTitle = activeChangelog
        ? activeChangelog.display?.title ?? activeChangelog.title
        : tab === 'support' ? '使用說明' : tab === 'changelog' ? '更新日誌' : '常見問題';

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col font-light">
            {/* Header */}
            <div className="bg-white/70 backdrop-blur-md border-b border-white/40 shrink-0 sticky top-0 z-10" style={{ paddingTop: 'var(--chrome-top)' }}>
                <div className="flex items-center px-4 py-3">
                    <div className="flex items-center gap-2 w-full">
                        <button onClick={handleBack} className="p-2 -ml-2 rounded-full hover:bg-black/5 active:scale-90 transition-transform">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6 text-slate-600">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
                            </svg>
                        </button>
                        <h1 className="text-xl font-medium text-slate-700 tracking-wide">{headerTitle}</h1>
                    </div>
                </div>
            </div>

            {/* Tab switcher (hidden when viewing a specific changelog) */}
            {!activeChangelog && (
                <div className="shrink-0 bg-white/60 backdrop-blur-md border-b border-slate-200/60 px-4 py-2">
                    <div className="inline-flex bg-slate-100 rounded-full p-1 gap-1">
                        <button
                            onClick={() => { setTab('faq'); trackEvent('切换常见问题标签页', { tab: 'faq' }); }}
                            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                                tab === 'faq'
                                    ? 'bg-white text-indigo-600 shadow-sm'
                                    : 'text-slate-500 active:scale-95'
                            }`}
                        >
                            常見問題
                        </button>
                        <button
                            onClick={() => { setTab('changelog'); trackEvent('切换常见问题标签页', { tab: 'changelog' }); }}
                            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                                tab === 'changelog'
                                    ? 'bg-white text-indigo-600 shadow-sm'
                                    : 'text-slate-500 active:scale-95'
                            }`}
                        >
                            更新日誌
                        </button>
                        <button onClick={() => { if (tab !== 'support') trackEvent('打开 Sully-11', { 入口: '使用帮助' }); setTab('support'); }} aria-pressed={tab === 'support'}
                            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${tab === 'support' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 active:scale-95'}`}>
                            問 Sully-11
                        </button>
                    </div>
                </div>
            )}

            {/* Content area */}
            <div className={tab === 'support' && !activeChangelog ? 'flex min-h-0 flex-1' : 'hidden'}>
                <SullyHelpDesk knowledge={helpDeskKnowledge} />
            </div>
            {activeChangelog ? (
                <div className="flex-1 bg-[#faf7f2] overflow-hidden">
                    <iframe
                        key={activeChangelog.id}
                        src={activeChangelog.src}
                        title={activeChangelog.display?.title ?? activeChangelog.title}
                        className="w-full h-full border-0"
                    />
                </div>
            ) : tab === 'support' ? null : tab === 'faq' ? (
                <div className="flex-1 overflow-y-auto p-5 pb-20 no-scrollbar">
                    {/* Intro Banner */}
                    <div className="bg-gradient-to-r from-pink-100 to-indigo-100 p-5 rounded-3xl mb-6 shadow-sm">
                        <h2 className="text-lg font-bold text-slate-700 mb-2 flex items-center gap-2">
                            <img src="https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f338.png" className="w-5 h-5 inline" alt="" /> 新手必讀小貼士 <img src="https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f338.png" className="w-5 h-5 inline" alt="" />
                        </h2>
                        <p className="text-xs text-slate-600 leading-relaxed opacity-90">
                            歡迎來到這裡！為了讓你和角色的互動更順暢，如果遇到問題，請先看看下面有沒有答案哦~
                            <br/>
                            (如果不看公告直接提問，大家可能不知道怎麼幫你，也會消耗群友的耐心呢)
                        </p>
                    </div>

                    {/* FAQ Cards */}
                    <div className="space-y-4">
                        {FAQ_DATA.map((item, index) => (
                            <div key={index} className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 animate-slide-up" style={{ animationDelay: `${index * 50}ms` }}>
                                <div className="flex items-start gap-4">
                                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0 ${item.color.split(' ')[0]}`}>
                                        <img src={item.icon} className="w-5 h-5 inline" alt="" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <h3 className={`text-sm font-bold mb-2 ${item.color.split(' ')[1]}`}>{item.display.q}</h3>

                                        <div className="space-y-2">
                                            <div className="flex gap-2 items-start">
                                                <span className="text-xs font-bold text-slate-400 shrink-0 mt-0.5">原因:</span>
                                                <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">{item.display.reason}</p>
                                            </div>
                                            <div className="flex gap-2 items-start bg-slate-50 p-2 rounded-lg">
                                                <span className="text-xs font-bold text-green-500 shrink-0 mt-0.5 flex items-center gap-0.5"><Sparkle size={12} weight="fill" /> 解決:</span>
                                                <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap font-medium">{item.display.solution}</p>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="mt-8 text-center text-[10px] text-slate-400">
                        SullyOS·糯米機 Help Center • v1.1
                    </div>
                </div>
            ) : (
                <div className="flex-1 overflow-y-auto p-5 pb-20 no-scrollbar">
                    <div className="bg-gradient-to-r from-indigo-100 to-purple-100 p-5 rounded-3xl mb-6 shadow-sm">
                        <h2 className="text-lg font-bold text-slate-700 mb-2 flex items-center gap-2">
                            <img src="https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/2728.png" className="w-5 h-5 inline" alt="" /> 版本更新記錄
                        </h2>
                        <p className="text-xs text-slate-600 leading-relaxed opacity-90">
                            這裡存放每一次重要更新的詳細說明，分成「二改更新」和「原作者更新」兩區。點選卡片檢視完整內容。
                        </p>
                    </div>

                    {([
                        { source: 'fork' as const, heading: '二改更新', note: '我們這個版本自己加上的功能' },
                        { source: 'upstream' as const, heading: '原作者更新', note: '原作者 SullyOS 的更新日誌' },
                    ]).map((section) => {
                        const sectionEntries = VISIBLE_CHANGELOG_ENTRIES.filter(entry => (entry.source ?? 'upstream') === section.source);
                        if (sectionEntries.length === 0) return null;
                        return (
                    <div key={section.source} className="mb-6">
                        <div className="flex items-baseline gap-2 mb-3 px-1">
                            <h3 className="text-sm font-bold text-slate-700">{section.heading}</h3>
                            <span className="text-[11px] text-slate-500">{section.note}</span>
                        </div>
                    <div className="space-y-3">
                        {sectionEntries.map((entry) => (
                            <button
                                key={entry.id}
                                onClick={() => setActiveChangelog(entry)}
                                className={`w-full text-left bg-gradient-to-br ${entry.accent} border rounded-2xl p-4 shadow-sm active:scale-[0.98] transition-transform`}
                            >
                                <div className="flex items-start gap-3">
                                    <div className="w-12 h-12 rounded-2xl bg-white/70 flex items-center justify-center shrink-0 shadow-sm">
                                        <img src="https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/1f4d6.png" className="w-6 h-6" alt="" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-baseline justify-between gap-2">
                                            <h3 className="text-sm font-bold text-slate-800">{entry.display?.title ?? entry.title}</h3>
                                            <span className="flex items-center gap-1.5 shrink-0">
                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${entry.source === 'fork' ? 'bg-emerald-600 text-white' : 'bg-white/70 text-slate-500'}`}>{entry.source === 'fork' ? '二改' : '原作者'}</span>
                                                <span className="text-[10px] text-slate-500 font-mono">{entry.date}</span>
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{entry.display?.subtitle ?? entry.subtitle}</p>
                                        <div className="mt-2 text-[11px] font-bold text-indigo-600 flex items-center gap-1">
                                            檢視完整更新說明
                                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-3 h-3"><path d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
                                        </div>
                                    </div>
                                </div>
                            </button>
                        ))}
                    </div>
                    </div>
                        );
                    })}

                    <div className="mt-8 text-center text-[10px] text-slate-400">
                        SullyOS·糯米機 Changelog • 更多版本將在這裡陸續歸檔
                    </div>
                </div>
            )}
        </div>
    );
};

export default FAQApp;
