import {BUBBLE_SELECTOR_GROUPS,WHITEBOX_SELECTOR_GROUPS,PSYCHE_SELECTOR_GROUPS,WHITEBOX_DESIGN_RULES,WHITEBOX_OPTIONAL_CARD_REFERENCE,WHITEBOX_LAYOUT_REFERENCE,WHITEBOX_SCOPE_REGEX,WHITEBOX_SCOPE_HINT} from '../../utils/chatWhitebox';
import type {
  BubbleStyle,
  ChatTheme,
  CharacterProfile,
  LauncherCustomWidget,
  OSTheme,
  Worldbook,
} from '../../types';
import { JOURNAL_CSS_SCOPE_HINT, JOURNAL_CSS_SCOPE_REGEX, JOURNAL_CUSTOM_CSS_SELECTOR_GROUPS } from '../../utils/journalAppearance';
import { SCHEDULE_CSS_SCOPE_HINT, SCHEDULE_CSS_SCOPE_REGEX, SCHEDULE_CUSTOM_CSS_SELECTOR_GROUPS } from '../../utils/scheduleAppearance';
import { INSTALLED_APPS, LAUNCHER_WIDGET_ALLOWED_APPS } from '../../constants';
import { LAUNCHER_WIDGET_CSS_SELECTOR_GROUPS, validateLauncherWidgetCss } from '../../utils/launcherWidgetCss';
import { SAMPLE_CUSTOM_WIDGET, validateCustomWidget, WIDGET_TEMPLATE_BANNED_TAGS, WIDGET_TEMPLATE_FIELDS } from '../../utils/launcherWidgetTemplate';
import { validateScopedCss } from '../../utils/scopedCss';
import { parseStandardWorldbook, readWorldbookEntries, SULLY_WORLDBOOK_FORMAT, WORLDBOOK_POSITION_LABELS } from '../../utils/worldbook';
import { CUSTOM_APP_DEV_GUIDE_RULES, CUSTOM_APP_SAMPLE } from '../../utils/customApps/devGuide';
import { validateManifest } from '../../utils/customApps/manifest';
import { validateCustomAppCode } from '../../utils/customApps/package';
import type { CustomAppPackage } from '../../utils/customApps/types';
import { packageHas } from '../../utils/iosPackage';
import { CUSTOM_APP_PERMISSION_TEXT, CUSTOM_APP_TRIGGER_TEXT } from '../../components/customApps/CustomAppPermissions';
import type {
  CollaborationAttachment,
  CollaborationInstallableArtifact,
  CollaborationMakerKind,
} from './types';
import { collaborationId } from './types';

export type CollaborationMakerTarget = 'character' | 'optional-character' | 'global' | 'new-character';

export interface CollaborationMakerDefinition {
  kind: CollaborationMakerKind;
  label: string;
  shortLabel: string;
  description: string;
  target: CollaborationMakerTarget;
  accent: string;
  prompt: string;
}

const protocol = (kind: CollaborationMakerKind, schema: string, notes: string) => `### 當前製作任務（最高優先順序）
使用者選擇了「${kind}」製作。先在自然回覆中說明你的設計判斷；定稿時必須再輸出一個可安裝作品區塊：

\`\`\`sully-artifact
kind: ${kind}
title: 作品名
---
${schema}
\`\`\`

橫線後必須是嚴格 JSON，不能寫註釋、不能省略雙引號。不要把內部塊格式解釋給使用者。
${notes}`;

const bubbleSchema = `{
  "name": "主题名",
  "user": { "textColor": "#ffffff", "backgroundColor": "#6366f1", "borderRadius": 20, "opacity": 1 },
  "ai": { "textColor": "#1e293b", "backgroundColor": "#ffffff", "borderRadius": 20, "opacity": 1 },
  "customCss": ".sully-bubble-user{...}"
}`;

const formatSelectorGroups = (groups: ReadonlyArray<{ label: string; selectors: readonly string[] }>): string => groups
  .map(group => `${group.label}：${group.selectors.join('、')}`)
  .join('\n');

const cssDesignBrief = (surface: string, selectorGroups: ReadonlyArray<{ label: string; selectors: readonly string[] }>, extra: string): string => `
你要交付的是一套完整、可直接安裝的「${surface}」視覺系統，不只換背景色。先從使用者描述中提煉 3—5 個設計關鍵詞，在自然回覆裡簡短說明材質、層級、排版和動畫效果判斷；隨後在作品 JSON 中給出完整 CSS。

設計質量要求：
1. 建立一致的顏色、圓角、陰影、間距和字型層級；優先在根選擇器宣告專屬 CSS 變數，後續複用。
2. 同時覆蓋預設態、分組首尾態、使用者/角色兩側以及實際存在的功能狀態；不要只做一張靜態示意圖。
3. 面向約 360—430px 的手機窄屏，長標題、長訊息、劉海安全區與觸控面積都要可用；必要時補 @media，但媒體查詢中的規則仍必須從公開選擇器起筆。
4. 允許後代、子元素、屬性、偽類與 ::before/::after；裝飾偽元素必須 pointer-events:none。禁止 body、html、:root、裸標籤和萬用字元開頭，禁止外鏈指令碼。
5. 覆蓋專案預設/內聯樣式時用 !important，但不要無差別濫用。持續動畫只允許 transform/opacity，尊重 @media (prefers-reduced-motion: reduce)。
6. 不得隱藏返回、傳送、上傳、輸入、下載等關鍵操作，不得用負位移或透明度讓它們實際不可達。文字與背景要有足夠對比度。
7. 只使用下面列出的真實穩定選擇器，不得猜測類名；無需每個選擇器都強行寫規則，但設計涉及的區域必須覆蓋完整。

全部可用選擇器：
${formatSelectorGroups(selectorGroups)}

${extra}`;

/** 範本组件点击后能打开的 App，制作提示词和安装校验用同一份（定义在 constants.tsx）。 */
export { LAUNCHER_WIDGET_ALLOWED_APPS };

// 校验规则逐条对应 utils/launcherWidgetTemplate.ts 的 validateCustomWidget；改那边的规则时同步这里。
const LAUNCHER_WIDGET_BRIEF = `你要交付的是一個桌面「範本元件」：一段 HTML 加一段 CSS，用 {{佔位符}} 取資料，安裝後出現在預設桌面元件庫的「自制」分組裡。先在自然回覆裡簡短說明佈局、配色和每個尺寸怎麼排；定稿時輸出作品區塊，橫線後的 JSON 就是範本物件本身。上面作品區塊裡的 JSON 是一份能通過驗證的範例（2x2 直排、4x2 橫排），照著它的結構寫，id、name 和內容都換成你自己的。

【欄位】
- id：範本的唯一標識，只能用小寫字母、數字、- 和 _，1 到 32 個字元。用同一個 id 再次安裝會替換舊範本。
- name：元件庫裡顯示的名字，1 到 30 個字。
- sizes：可選尺寸，1 到 6 個，寫成「寬x高」（小寫 x，例如 "2x2"），單位是桌面格子，寬 1 到 4、高 1 到 6，第一個是預設尺寸。直式畫面桌面是 4 列 6 行；橫式畫面桌面只有 4 行，高超過 4 的尺寸在橫式畫面下不可選，所以至少給一個高不超過 4 的尺寸。
- html：元件內容，最多 20000 個字元。
- css：元件樣式，最多 50000 個字元；不需要樣式時寫 ""。
- open：可選，點選元件後開啟的 App 的 id，只能從文末清單裡選；填 chat 時開啟這個元件所指定角色的聊天。不需要點選開啟時去掉這一項。

【渲染環境】
- 範本渲染在隔離的框裡：不執行任何指令稿，禁止一切聯網，元件裡的連結和按鈕都點不到，整個元件只響應一次點選（開啟 open 指定的 App）。
- 框裡除了你的 html 和 css，只有幾條基礎樣式：html 和 body 撐滿元件、沒有 margin 和 padding、overflow:hidden、背景透明；所有元素 box-sizing:border-box；預設字型是系統無襯線字型；color-scheme 固定為 light。
- 不能引用外鏈字型和圖片，引了也會被攔下、什麼都不顯示。圖片只能用 data: 內嵌或角色頭像佔位符，字型只能用系統字型或 data: 內嵌字型。
- body 帶 data-size 屬性（例如 data-size="2x2"）和 CSS 變數 --widget-w、--widget-h（寬高的格數，不帶單位的數字）。按尺寸換排版寫 [data-size="4x2"] .card{...}；需要按格數算長度時寫 calc(var(--widget-w) * 12px)。

【佔位符】只能用下表裡的，寫成 {{鍵}}。值會當純文字跳脫後替換進去，拿不到資料時替換成空字串。
${WIDGET_TEMPLATE_FIELDS.map(field => `- {{${field.key}}}：${field.label}${field.sample ? `（範例：${field.sample}）` : ''}`).join('\n')}
用到 char、chat、schedule、mood 開頭的佔位符時，使用者可以給每個元件指定角色，不指定時跟隨當前角色。

【驗證規則】任何一條不滿足都會安裝失敗：
1. html 裡不能有這些標籤：${WIDGET_TEMPLATE_BANNED_TAGS.map(tag => `<${tag}>`).join(' ')}。樣式只寫在 css 欄位裡；SVG 動畫元素（set、animate 這類）也不能用，要做動畫請寫在 css 裡。
2. html 裡不能有 onclick、onerror 這類 on 開頭的事件屬性，也不能有 srcdoc 屬性；html 的任何地方都不能出現 javascript: 或 vbscript:。
3. 地址只能是 data: 開頭的內嵌內容，或者恰好一個 {{char.avatar}}。這條管 src、srcset、href、xlink:href、poster、background、action、formaction、ping、data 這些屬性，也管 html 裡的 url()。SVG 裡引用自己文件中的元素可以用片段：href="#id"、xlink:href="#id"、fill="url(#id)" 都行。
4. 佔位符放進屬性時必須帶雙引號，例如 src="{{char.avatar}}"、class="ann ann-{{anniversary.state}}"。html 裡只要出現等號後面直接跟 {{ 就會被拒。
5. html 的 style 屬性裡只允許 url({{char.avatar}}) 這一種佔位符寫法，例如 style="background-image:url({{char.avatar}})"，其他佔位符不能進 style 屬性。
6. css 裡不能有任何佔位符；不能用 @import、expression()、image-set()，不能出現 javascript: 和 </style；url() 裡只能是 data: 開頭的內嵌圖片或字型，或者 url(#id) 這樣的片段引用。拆開寫（加註釋、CSS 跳脫）也會被認出來。
7. 想按資料換樣式，就把佔位符放進 class 或 data- 屬性，再在 css 裡寫對應的選擇器。例如 html 寫 <div class="ann" data-state="{{anniversary.state}}">，css 寫 .ann[data-state="today"]{...}。
8. 不能用上表以外的佔位符。

【設計要求】
1. 桌面卡面按宣告的寬高比顯示（1x1 是正方形，4x2 是橫向 2:1）。給每個尺寸單獨考慮排版；1x1、2x1 這類小尺寸只放最關鍵的一兩項。
2. 文字一律不許溢位：單行用 white-space:nowrap、overflow:hidden、text-overflow:ellipsis，多行用 -webkit-line-clamp；flex 子項加 min-width:0。
3. 元件格子本身是透明的，背景、圓角和陰影都要畫在你自己的最外層元素上（height:100% 撐滿）。使用者的桌布各不相同，文字和背景要有足夠對比度。
4. 資料可能是空的（還沒有角色、此刻沒有日程、沒有紀念日）。用 :empty、[src=""] 或 data- 屬性處理空白，別留下孤零零的分隔符或空圖框。
5. 持續動畫只用 transform 和 opacity，並在 @media (prefers-reduced-motion: reduce) 裡關掉。

【可以填進 open 的 App id】
${INSTALLED_APPS.filter(app => LAUNCHER_WIDGET_ALLOWED_APPS.includes(app.id)).map(app => `${app.id}（${app.name}）`).join('、')}`;

// App 的作品块和其他种类不同：横线后先是 manifest 的 JSON，再隔一行这个分隔线写源码原文。
// 整份源码塞进 JSON 字符串要大量转义，模型容易写坏。
const CUSTOM_APP_SOURCE_DIVIDER = '--- app.js ---';
const CUSTOM_APP_SOURCE_LINE = /^--- app\.js ---[ \t\r]*$/m;

const CUSTOM_APP_DELIVERY = `### 當前製作任務（最高優先順序）
使用者選擇了「custom-app」製作。先在自然回覆裡簡短說明這個 App 做什麼、申請了哪些權限以及為什麼需要；定稿時必須再輸出一個可安裝作品區塊：

\`\`\`sully-artifact
kind: custom-app
title: App 名字
---
${JSON.stringify(CUSTOM_APP_SAMPLE.manifest, null, 2)}
${CUSTOM_APP_SOURCE_DIVIDER}
${CUSTOM_APP_SAMPLE.code.trim()}
\`\`\`

橫線後先寫 manifest，必須是嚴格 JSON，不能寫註釋、不能省略雙引號；再單獨一行寫「${CUSTOM_APP_SOURCE_DIVIDER}」，下面是 app.js 的完整原始碼原文，不用跳脫，也不要再套程式碼塊。原始碼裡不能出現連續三個反引號，需要時用字串拼接代替。上面的範例是一個能安裝的完整 App，照著它的結構寫，id、名字和內容都換成你自己的。
每次修改都輸出完整的 manifest 和完整的原始碼，不要只給改動的片段。改版時 id 保持不變，version 往上加。不要把內部塊格式解釋給使用者。

${CUSTOM_APP_DEV_GUIDE_RULES}`;

const ALL_COLLABORATION_MAKERS: CollaborationMakerDefinition[] = [
  {
    kind: 'bubble-theme', label: '气泡制作', shortLabel: '气泡', target: 'character', accent: '#7c3aed',
    description: '角色与用户两侧气泡、语音条和装饰。',
    prompt: protocol('bubble-theme', bubbleSchema, cssDesignBrief('聊天气泡与语音条', BUBBLE_SELECTOR_GROUPS, 'user/ai 基礎欄位必須與 customCss 同一套設計語言；氣泡尾巴、同一輪訊息的首尾銜接、長文本和語音波形都要有明確處理。')),
  },
  {
    kind: 'whitebox-css', label: '白框制作', shortLabel: '白框', target: 'character', accent: '#ec4899',
    description: '聊天外壳与普通聊天、语音条、转账、心象；其他卡片按需设计。',
    prompt: protocol('whitebox-css', '{ "css": ".sully-chat-root{...}" }', cssDesignBrief('聊天白框、消息布局与整屏外壳', WHITEBOX_SELECTOR_GROUPS, WHITEBOX_LAYOUT_REFERENCE + WHITEBOX_OPTIONAL_CARD_REFERENCE + '\n【實際輸出要求：完整介面清單不等於必須逐項輸出】\n' + WHITEBOX_DESIGN_RULES + '轉賬與頭像框選擇器已經在真實聊天頁面開放，可直接使用，不需要使用者另行新增白名單。轉賬主卡/回執用 data-status 區分 pending/accepted/returned（回執無 pending）。頭像框畫在 .sully-chat-avatar-wrap::after，使用透明背景圖、pointer-events:none，容器 overflow:visible；圓角或 clip-path 只作用於 .sully-chat-message-avatar-img。已有貼圖 .sully-chat-avatar-frame 可隱藏避免疊加。頂欄頭像是 img，不可用偽元素。頂欄已預留安全區；需要貼頂時使用 var(--safe-top)。若做“每輪頭像在上方”，顯示 .sully-chat-turn-avatar-slot、隱藏 .sully-chat-message-avatar，並同步調整組首留白和訊息列邊距。')),
  },
  {
    kind: 'appearance-preset', label: '当前界面美化', shortLabel: '整套界面', target: 'global', accent: '#2563eb',
    description: '生成一套可保存、可恢复的 SullyOS 外观预设。',
    prompt: protocol('appearance-preset', `{
  "theme": {
    "hue": 260, "saturation": 75, "lightness": 62, "darkMode": false,
    "contentColor": "#f7f5ff", "skin": "default", "desktopVariant": "paper", "statusBarMode": "standard",
    "chatAvatarShape": "circle", "chatAvatarSize": "medium", "chatEmojiSize": "small",
    "chatAvatarMode": "grouped", "chatAvatarPlacement": "beside", "chatAvatarVisibility": "both",
    "chatAvatarAlign": "bottom", "chatAvatarOffsetY": 0, "chatBubbleFontSize": 15,
    "chatBubbleLineHeight": 1.5, "chatBubbleIndent": 48, "chatSnapToEdge": false,
    "chatModuleAlign": "center", "chatChromeStyle": "soft", "chatHeaderStyle": "gradient",
    "chatInputStyle": "rounded", "chatBackgroundStyle": "mesh", "chatBubbleStyle": "modern",
    "chatMessageSpacing": "default", "chatShowTimestamp": "always", "chatTimestampPosition": "below", "chatHeaderAlign": "left",
    "chatHeaderDensity": "default", "chatStatusStyle": "subtle", "chatSendButtonStyle": "circle",
    "chatHideHeaderBuffs": false, "chatHideToolTrace": false
  }
}`, `這是原生欄位預設，不接受自造 CSS 或不存在的鍵。要把色相、明暗、桌面皮膚、聊天頂欄/輸入欄/氣泡、頭像、間距和時間戳做成同一套視覺方向，不要逐欄位隨機選擇。
可用列舉：skin=default|animalcrossing|mobilegame|tamagotchi|companion；desktopVariant=paper|nostalgia；statusBarMode=standard|compact|hidden；chatAvatarShape=circle|rounded|square；chatAvatarSize=small|medium|large；chatEmojiSize=small|medium|large；chatAvatarMode=grouped|every_message；chatAvatarPlacement=beside|above_group；chatAvatarVisibility=both|hide_ai|hide_user|hide_both；chatAvatarAlign=bottom|top|center；chatModuleAlign=anchor|center；chatChromeStyle=soft|flat|floating|pixel；chatHeaderStyle=default|minimal|gradient|wechat|telegram|discord|pixel；chatInputStyle=default|rounded|flat|wechat|ios|telegram|discord|pixel；chatBackgroundStyle=plain|grid|paper|mesh；chatBubbleStyle=modern|flat|outline|shadow|wechat|ios；chatMessageSpacing=compact|default|spacious；chatShowTimestamp=always|hover|never；chatTimestampPosition=below|below_avatar|top_center；chatHeaderAlign=left|center；chatHeaderDensity=compact|default|airy；chatStatusStyle=subtle|pill|dot；chatSendButtonStyle=circle|pill|minimal。
只寫介面視覺欄位，不寫 API、角色內容、記憶、桌布資料或任何憑據。`),
  },
  {
    kind: 'journal-css', label: '日记本美化', shortLabel: '日记本', target: 'global', accent: '#db2777',
    description: '交换日记的纸张、时间线、日期与编辑页。',
    prompt: protocol('journal-css', '{ "css": ".sully-journal-root{...}" }', cssDesignBrief('交换日记 App', JOURNAL_CUSTOM_CSS_SELECTOR_GROUPS, '必須覆蓋日記本選擇頁、日記列表、書寫雙頁和底部工具，而不只美化紙張。裝飾層不能遮住正文、返回鍵、美化入口、新建按鈕或輸入區。')),
  },
  {
    kind: 'schedule-css', label: '日程卡美化', shortLabel: '日程卡', target: 'global', accent: '#d97706',
    description: '桌面、房间与聊天共用的日程卡片。',
    prompt: protocol('schedule-css', '{ "css": ".sully-schedule-root{...}" }', cssDesignBrief('日程卡与修改回执', SCHEDULE_CUSTOM_CSS_SELECTOR_GROUPS, '可在 .sully-schedule-root 宣告並複用 --schedule-bg、--schedule-text、--schedule-accent、--schedule-accent-soft、--schedule-base、--schedule-line。要同時處理當前事項、普通事項、長描述、緊湊小元件和聊天內修改回執。')),
  },
  {
    kind: 'psyche-css', label: '心象卡制作', shortLabel: '心象卡', target: 'character', accent: '#0891b2',
    description: '角色思考过程的折叠卡片外观。',
    prompt: protocol('psyche-css', '{ "css": ".sully-psyche-card{...}" }', cssDesignBrief('心象折叠卡', PSYCHE_SELECTOR_GROUPS, '心象卡要區分標題、摺疊速覽和展開正文；必須兼顧短念頭與長段落，並確保展開內容仍清晰可讀。')),
  },
  {
    kind: 'launcher-widget', label: '桌面组件', shortLabel: '桌面组件', target: 'global', accent: '#0d9488',
    description: '用占位符取数据的桌面组件模板，可以声明多种尺寸。',
    prompt: protocol('launcher-widget', JSON.stringify(SAMPLE_CUSTOM_WIDGET, null, 2), LAUNCHER_WIDGET_BRIEF),
  },
  {
    kind: 'launcher-widget-css', label: '桌面组件样式', shortLabel: '组件样式', target: 'global', accent: '#65a30d',
    description: '默认桌面内置组件的格子、卡片和文字样式。',
    prompt: protocol('launcher-widget-css', '{ "css": ".sully-widget-card{...}" }', cssDesignBrief('默认桌面的内置组件', LAUNCHER_WIDGET_CSS_SELECTOR_GROUPS, '元件格子 .sully-widget 本身透明，卡片外觀在 .sully-widget-card 上；聊天快捷入口、最近訊息、角色此刻、本月收支和紀念日用的是卡片和部件類名，時鐘、日程、音樂、月曆、照片等其他元件只能通過 .sully-widget[data-widget-kind="…"] 加後代選擇器定位，覆蓋它們的內聯樣式要用 !important。卡片的 data-widget-look 跟隨桌面外觀（paper 紙感、acnh 動森、glass 毛玻璃、reduced 減弱模糊），要分別檢查對比度。同一種元件有多個尺寸，用 data-widget-size 區分 1x1、2x1 這類小尺寸的排版。自制模板元件的內容在隔離框裡，這份樣式改不到。\n這份樣式不能聯網：不能用 @import、image-set()、expression()，不能出現 javascript:；url() 裡只能放 data: 開頭的內嵌圖片或字型，或者 url(#id) 這樣的片段引用，外鏈圖片和字型都會被拒。不支援巢狀規則和 & 選擇器：每條規則都單獨寫、從 .sully-widget 或 .sully-widget-* 起筆；@media、@supports、@container、@layer 裡可以放普通規則。這些檢查在解開註釋和 CSS 轉義之後做，拆開寫也會被拒。')),
  },
  {
    kind: 'character-card', label: '角色卡制作', shortLabel: '角色卡', target: 'new-character', accent: '#4f46e5',
    description: '创建一位新的角色，保留项目原生字段。',
    prompt: protocol('character-card', `{
  "name": "角色名",
  "description": "给用户看的简短介绍",
  "systemPrompt": "完整角色核心设定",
  "worldview": "角色所在世界与共同事实"
}`, '必須把角色的動機、邊界、語言習慣和關係立場寫具體。不要輸出 API、金鑰、執行時記憶或介面美化欄位。'),
  },
  {
    kind: 'worldbook', label: '世界书制作', shortLabel: '世界书', target: 'optional-character', accent: '#059669',
    description: '制作一个分类下的多条目世界书，并可整组挂载。',
    prompt: protocol('worldbook', `{
  "category": "世界书分类名",
  "format": "${SULLY_WORLDBOOK_FORMAT}",
  "version": 1,
  "worldbook": { "entries": {
    "0": {
      "comment": "条目标题", "content": "完整设定正文",
      "key": ["主要触发词"], "keysecondary": [],
      "constant": false, "selective": false, "selectiveLogic": 0,
      "order": 100, "position": 1, "disable": false,
      "probability": 100, "useProbability": false,
      "depth": 4, "role": null, "scanDepth": 4,
      "caseSensitive": false, "matchWholeWords": false
    }
  } }
}`, '每個作品區塊代表一個分組。category 是安裝到糯米機時的分組名。新作使用糯米機 v1 JSON，將條目寫在 worldbook.entries。新建條目省略 uid，comment 作為本機標題。改編匯入作品時保留原有的 uid，使原註釋僅用於編輯。position 的 0 至 6 依次表示角色設定前、角色設定後、作者註釋頂部、作者註釋底部、聊天記錄指定深度、示例訊息前、示例訊息後。只有 position=4 時 role 才使用 0/System、1/User、2/Assistant。常駐條目 constant=true 且 key=[]，關鍵詞條目 constant=false 並填寫 key。'),
  },
  {
    kind: 'custom-app', label: 'App 制作', shortLabel: 'App', target: 'global', accent: '#0284c7',
    description: '装到桌面上的小应用。',
    prompt: CUSTOM_APP_DELIVERY,
  },
];

// The all-in-one appearance preset overpromises what one generated artifact can
// safely control. Keep its definition only so older saved works still preview,
// validate and install; do not expose it as a new-work maker.
export const COLLABORATION_MAKERS = ALL_COLLABORATION_MAKERS.filter(
  definition => definition.kind !== 'appearance-preset'
    // iOS 包不带自定义 App（docs/ios-package.md）：不让做新的，旧作品仍能预览
    && (definition.kind !== 'custom-app' || packageHas('customApps')),
);

export const COLLABORATION_MAKER_MAP = Object.fromEntries(
  ALL_COLLABORATION_MAKERS.map(definition => [definition.kind, definition]),
) as Record<CollaborationMakerKind, CollaborationMakerDefinition>;

export const getCollaborationMakerPrompt = (kind?: CollaborationMakerKind): string => (
  kind ? COLLABORATION_MAKER_MAP[kind].prompt : ''
);

// shortcut: 源码里出现三个反引号会被当成块结束，提示词已让模型避开；真有 App 非用不可（比如要生成 Markdown 代码块）时，给 custom-app 换成带长度标记的围栏
const INSTALLABLE_BLOCK = /```sully-artifact\s*\n([\s\S]*?)```/gi;

/** custom-app 横线后的部分 → { manifest, code }；没有源码分隔线时返回 null，manifest 不是 JSON 时抛出。 */
const parseCustomAppPayload = (text: string): Record<string, unknown> | null => {
  const divider = CUSTOM_APP_SOURCE_LINE.exec(text);
  if (!divider) return null;
  return {
    manifest: JSON.parse(text.slice(0, divider.index)),
    code: text.slice(divider.index + divider[0].length).trim(),
  };
};

export const parseInstallableArtifactBlocks = (response: string): {
  visibleText: string;
  artifacts: CollaborationInstallableArtifact[];
} => {
  const artifacts: CollaborationInstallableArtifact[] = [];
  const visibleText = response.replace(INSTALLABLE_BLOCK, (raw, blockText: string) => {
    const divider = blockText.indexOf('\n---');
    if (divider < 0) return raw;
    const header = blockText.slice(0, divider).trim();
    const payloadText = blockText.slice(divider + 4).trim();
    const values = Object.fromEntries(header.split('\n').map(line => {
      const colon = line.indexOf(':');
      return colon < 0 ? ['', ''] : [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()];
    }).filter(([key]) => key));
    const kind = values.kind as CollaborationMakerKind;
    if (!COLLABORATION_MAKER_MAP[kind]) return raw;
    try {
      const payload = kind === 'custom-app' ? parseCustomAppPayload(payloadText) : JSON.parse(payloadText);
      if (!payload || Array.isArray(payload) || typeof payload !== 'object') return raw;
      artifacts.push({ kind, title: values.title || COLLABORATION_MAKER_MAP[kind].label, payload });
      return '';
    } catch {
      return raw;
    }
  }).trim();
  return { visibleText, artifacts };
};

export const materializeInstallableArtifact = (artifact: CollaborationInstallableArtifact): {
  attachment: CollaborationAttachment;
  blob: Blob;
} => {
  const blob = new Blob([JSON.stringify(artifact)], { type: 'application/vnd.sullyos.installable+json' });
  return {
    blob,
    attachment: {
      id: collaborationId('attachment'),
      assetId: collaborationId('asset'),
      kind: 'installable',
      installableKind: artifact.kind,
      name: artifact.title,
      mimeType: blob.type,
      size: blob.size,
      createdAt: Date.now(),
      // App 改版要在上一版的基础上改：把它按作品块的写法放进附件正文，下一轮随附件进上下文
      ...(artifact.kind === 'custom-app' ? {
        extractedText: `${JSON.stringify(artifact.payload.manifest, null, 2)}\n${CUSTOM_APP_SOURCE_DIVIDER}\n${String(artifact.payload.code ?? '')}`,
      } : {}),
    },
  };
};

const bubbleSelector = /^(?:\.sully-bubble(?:\b|-)|\.sully-voice-bar(?:\b|-))/;
const psycheSelector = /^\.sully-psyche\b/;

const cssOf = (artifact: CollaborationInstallableArtifact): string => (
  typeof artifact.payload.css === 'string' ? artifact.payload.css : ''
);

const worldbookEntriesOf = (payload: Record<string, unknown>): unknown[] => {
  const { entries: rawEntries } = readWorldbookEntries(payload);
  if (Array.isArray(rawEntries)) return rawEntries;
  if (rawEntries && typeof rawEntries === 'object') return Object.values(rawEntries as Record<string, unknown>);
  // Compatibility for artifacts generated before worldbooks became grouped packages.
  if (!payload.format && typeof payload.content === 'string') return [payload];
  return [];
};

export const validateInstallableArtifact = (artifact: CollaborationInstallableArtifact): string[] => {
  const errors: string[] = [];
  const requireCss = (regex: RegExp, hint: string) => {
    const css = cssOf(artifact);
    if (!css.trim()) errors.push('作品里没有可用的 CSS。');
    else errors.push(...validateScopedCss(css, regex, hint).errors);
  };
  if (artifact.kind === 'bubble-theme') {
    const css = typeof artifact.payload.customCss === 'string' ? artifact.payload.customCss : '';
    if (!artifact.payload.user || !artifact.payload.ai) errors.push('气泡主题缺少 user 或 ai 两侧样式。');
    if (css) errors.push(...validateScopedCss(css, bubbleSelector, '.sully-bubble-user / .sully-bubble-ai / .sully-voice-bar').errors);
  } else if (artifact.kind === 'whitebox-css') requireCss(WHITEBOX_SCOPE_REGEX, WHITEBOX_SCOPE_HINT);
  else if (artifact.kind === 'journal-css') requireCss(JOURNAL_CSS_SCOPE_REGEX, JOURNAL_CSS_SCOPE_HINT);
  else if (artifact.kind === 'schedule-css') requireCss(SCHEDULE_CSS_SCOPE_REGEX, SCHEDULE_CSS_SCOPE_HINT);
  else if (artifact.kind === 'psyche-css') requireCss(psycheSelector, '.sully-psyche*');
  else if (artifact.kind === 'launcher-widget-css') {
    const css = cssOf(artifact);
    if (!css.trim()) errors.push('作品里没有可用的 CSS。');
    else errors.push(...validateLauncherWidgetCss(css).errors);
  } else if (artifact.kind === 'launcher-widget') {
    const result = validateCustomWidget(artifact.payload, { allowedApps: LAUNCHER_WIDGET_ALLOWED_APPS });
    if (!result.ok) errors.push(result.error);
  } else if (artifact.kind === 'custom-app') {
    // iOS 包不带自定义 App：备份恢复来的旧作品照样能预览，安装按钮由这条报错挡住
    if (!packageHas('customApps')) errors.push('这个版本不支持安装 App');
    try { installableToCustomAppPackage(artifact); } catch (error) { errors.push((error as Error).message); }
  }
  else if (artifact.kind === 'appearance-preset' && (!artifact.payload.theme || typeof artifact.payload.theme !== 'object')) errors.push('外观预设缺少 theme 配置。');
  else if (artifact.kind === 'character-card') {
    if (typeof artifact.payload.name !== 'string' || !artifact.payload.name.trim()) errors.push('角色卡缺少名字。');
    if (typeof artifact.payload.systemPrompt !== 'string' || !artifact.payload.systemPrompt.trim()) errors.push('角色卡缺少核心设定。');
  } else if (artifact.kind === 'worldbook') {
    if (typeof artifact.payload.category !== 'string' || !artifact.payload.category.trim()) errors.push('世界书缺少分类名。');
    let entries: unknown[];
    try { entries = worldbookEntriesOf(artifact.payload); }
    catch (error) { return [...errors, (error as Error).message]; }
    if (entries.length === 0) errors.push('世界书里没有条目。');
    entries.forEach((entry, index) => {
      const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
      const entryTitle = typeof value.comment === 'string' ? value.comment : value.title;
      if (typeof entryTitle !== 'string' || !entryTitle.trim()) errors.push(`世界书第 ${index + 1} 条缺少标题 comment。`);
      if (typeof value.content !== 'string' || !value.content.trim()) errors.push(`世界书第 ${index + 1} 条缺少正文。`);
      if (value.position !== undefined && (typeof value.position !== 'number' || value.position < 0 || value.position > 6)) errors.push(`世界书第 ${index + 1} 条的注入位置无效。`);
    });
  }
  return errors;
};

const DEFAULT_BUBBLE: BubbleStyle = {
  textColor: '#1e293b', backgroundColor: '#ffffff', borderRadius: 20, opacity: 1,
};

const normalizeBubbleSide = (value: unknown): BubbleStyle => {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    ...DEFAULT_BUBBLE,
    ...Object.fromEntries(Object.entries(source).filter(([, entry]) => ['string', 'number'].includes(typeof entry))),
    textColor: typeof source.textColor === 'string' ? source.textColor : DEFAULT_BUBBLE.textColor,
    backgroundColor: typeof source.backgroundColor === 'string' ? source.backgroundColor : DEFAULT_BUBBLE.backgroundColor,
    borderRadius: typeof source.borderRadius === 'number' ? source.borderRadius : DEFAULT_BUBBLE.borderRadius,
    opacity: typeof source.opacity === 'number' ? source.opacity : 1,
  } as BubbleStyle;
};

export const installableToChatTheme = (artifact: CollaborationInstallableArtifact): ChatTheme => ({
  id: collaborationId('theme'),
  name: String(artifact.payload.name || artifact.title).slice(0, 50),
  type: 'custom',
  user: normalizeBubbleSide(artifact.payload.user),
  ai: normalizeBubbleSide(artifact.payload.ai),
  customCss: typeof artifact.payload.customCss === 'string' ? artifact.payload.customCss : '',
});

const APPEARANCE_KEYS: Array<keyof OSTheme> = [
  'hue', 'saturation', 'lightness', 'darkMode', 'contentColor', 'skin', 'desktopVariant', 'statusBarMode',
  'chatAvatarShape', 'chatAvatarSize', 'chatEmojiSize', 'chatAvatarMode', 'chatAvatarPlacement',
  'chatBubbleStyle', 'chatMessageSpacing', 'chatShowTimestamp', 'chatTimestampPosition', 'chatHeaderStyle', 'chatInputStyle',
  'chatChromeStyle', 'chatBackgroundStyle', 'chatHeaderAlign', 'chatHeaderDensity', 'chatStatusStyle',
  'chatSendButtonStyle', 'chatHideHeaderBuffs', 'chatHideToolTrace',
  'chatAvatarVisibility', 'chatAvatarAlign', 'chatAvatarOffsetY', 'chatBubbleFontSize',
  'chatBubbleLineHeight', 'chatBubbleIndent', 'chatSnapToEdge', 'chatModuleAlign',
];

export const installableToThemePatch = (artifact: CollaborationInstallableArtifact): Partial<OSTheme> => {
  const source = artifact.payload.theme && typeof artifact.payload.theme === 'object'
    ? artifact.payload.theme as Record<string, unknown>
    : {};
  const patch: Partial<OSTheme> = {};
  APPEARANCE_KEYS.forEach(key => {
    if (source[key] !== undefined && ['string', 'number', 'boolean'].includes(typeof source[key])) {
      (patch as Record<string, unknown>)[key] = source[key];
    }
  });
  return patch;
};

export const installableToCharacterPatch = (artifact: CollaborationInstallableArtifact): Partial<CharacterProfile> => ({
  name: String(artifact.payload.name || artifact.title).trim().slice(0, 80),
  description: typeof artifact.payload.description === 'string' ? artifact.payload.description : '',
  systemPrompt: typeof artifact.payload.systemPrompt === 'string' ? artifact.payload.systemPrompt : '',
  worldview: typeof artifact.payload.worldview === 'string' ? artifact.payload.worldview : undefined,
});

export const installableToWorldbooks = (artifact: CollaborationInstallableArtifact): Worldbook[] => {
  const now = Date.now();
  const payload = artifact.payload;
  const entries = worldbookEntriesOf(payload);
  const normalizedEntries = entries.map((entry, index) => {
    const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    return {
      ...value,
      comment: String(value.comment || value.title || `条目 ${index + 1}`).slice(0, 100),
    };
  });
  const category = typeof payload.category === 'string' && payload.category.trim()
    ? payload.category.trim().slice(0, 50)
    : artifact.title.trim().slice(0, 50) || '协同制作';
  const document = readWorldbookEntries(payload).native
    ? { format: SULLY_WORLDBOOK_FORMAT, version: 1, worldbook: { entries: normalizedEntries } }
    : { entries: normalizedEntries };
  return parseStandardWorldbook(JSON.stringify(document), category, now);
};

/** 桌面组件作品 → 校验后的干净模板对象；不合格时抛出给用户看的报错。 */
export const installableToLauncherWidget = (artifact: CollaborationInstallableArtifact): LauncherCustomWidget => {
  const result = validateCustomWidget(artifact.payload, { allowedApps: LAUNCHER_WIDGET_ALLOWED_APPS });
  if (!result.ok) throw new Error(result.error);
  return result.widget;
};

/** App 作品 → 校验后的包，交给应用管理的安装页；不合格时抛出给用户看的报错。 */
export const installableToCustomAppPackage = (artifact: CollaborationInstallableArtifact): CustomAppPackage => {
  const result = validateManifest(artifact.payload.manifest);
  if (!result.ok) throw new Error(result.error);
  const code = typeof artifact.payload.code === 'string' ? artifact.payload.code : '';
  const codeError = validateCustomAppCode(code);
  if (codeError) throw new Error(codeError);
  return { manifest: result.manifest, code, icon: '' };
};

/** @deprecated Prefer installableToWorldbooks; retained for older single-entry callers. */
export const installableToWorldbook = (artifact: CollaborationInstallableArtifact): Worldbook => (
  installableToWorldbooks(artifact)[0]
);

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char));
const safeStyleText = (value: string): string => value.replace(/<\/style/gi, '<\\/style');

export const buildInstallablePreviewDocument = (artifact: CollaborationInstallableArtifact): string => {
  // 桌面组件模板只在 InstallablePreview 里经 TemplateWidgetFrame 预览，这里不带它的 css
  const css = artifact.kind === 'bubble-theme' ? String(artifact.payload.customCss || '') : artifact.kind === 'launcher-widget' ? '' : cssOf(artifact);
  const title = escapeHtml(artifact.title);
  const common = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>html,body{margin:0;min-height:100%;font-family:system-ui,'Microsoft YaHei',sans-serif;color:#25314a}*{box-sizing:border-box}body{background:#eef1f7}.phone{width:min(100%,430px);min-height:100vh;margin:auto;background:#f7f8fc;overflow:hidden}.label{font-size:10px;letter-spacing:.16em;text-transform:uppercase;opacity:.5}</style><style>${safeStyleText(css)}</style></head><body>`;
  if (artifact.kind === 'bubble-theme' || artifact.kind === 'whitebox-css') {
    const theme = artifact.kind === 'bubble-theme' ? installableToChatTheme(artifact) : null;
    const userStyle = theme ? `background:${theme.user.backgroundColor};color:${theme.user.textColor};border-radius:${theme.user.borderRadius}px;opacity:${theme.user.opacity}` : '';
    const aiStyle = theme ? `background:${theme.ai.backgroundColor};color:${theme.ai.textColor};border-radius:${theme.ai.borderRadius}px;opacity:${theme.ai.opacity}` : '';
    return `${common}<main class="phone sully-chat-root"><header class="sully-chat-header" style="height:88px;padding:30px 16px 12px;display:flex;align-items:center;gap:10px;background:white"><button class="sully-chat-back">‹</button><div class="sully-chat-avatar" style="width:38px;height:38px;border-radius:50%;background:#c4b5fd"></div><div><b class="sully-chat-name">Noir</b><div class="sully-chat-status" style="font-size:11px;opacity:.55">沉浸式协同</div></div><span class="sully-chat-token" style="margin-left:auto;font-size:10px">WORK</span></header><section style="padding:36px 18px"><div class="sully-chat-message sully-chat-message-ai"><div class="sully-chat-message-content"><div class="sully-bubble-ai" style="${aiStyle};display:inline-block;padding:12px 15px;max-width:82%">我把细节都收好了。先看这一版。</div></div></div><div class="sully-chat-message sully-chat-message-user" style="margin-top:18px;text-align:right"><div class="sully-chat-message-content"><div class="sully-bubble-user" style="${userStyle};display:inline-block;padding:12px 15px;max-width:82%">好，我喜欢这个方向。</div></div></div></section><footer class="sully-chat-inputbar" style="position:fixed;bottom:0;width:min(100%,430px);padding:14px;background:white"><div style="height:42px;border-radius:22px;background:#f1f3f8"></div></footer></main></body></html>`;
  }
  if (artifact.kind === 'journal-css') return `${common}<main class="phone sully-journal-root" style="padding:46px 20px"><div class="label">EXCHANGE JOURNAL</div><article class="sully-journal-paper" style="margin-top:18px;padding:28px 24px;min-height:560px;background:#fffdf8;box-shadow:0 18px 50px #5b49601f"><div class="sully-journal-date">2026 · 08 · 29</div><h1 class="sully-journal-title">留给今天的一页</h1><p class="sully-journal-body">她把没有说完的话写在这里。窗外很安静，纸页上留下了一点柔软的光。</p><div class="sully-journal-timeline">22:31 · Noir</div></article></main></body></html>`;
  if (artifact.kind === 'schedule-css') return `${common}<main class="phone" style="padding:70px 18px"><section class="sully-schedule-root sully-schedule-card" style="--schedule-bg:#21192b;--schedule-text:#f8f3ff;--schedule-accent:#c9a7ff;background:var(--schedule-bg);color:var(--schedule-text);border-radius:24px;padding:20px"><header class="sully-schedule-header"><div class="label">TODAY</div><h2>Noir 的日程</h2></header><div class="sully-schedule-list"><div class="sully-schedule-item sully-schedule-item-current" style="padding:14px;border-left:3px solid var(--schedule-accent)"><b class="sully-schedule-time">22:30</b><div class="sully-schedule-activity">整理协同作品</div><small class="sully-schedule-description">检查预览并把作品归档。</small></div><div class="sully-schedule-item" style="padding:14px"><b class="sully-schedule-time">23:20</b><div class="sully-schedule-activity">夜间阅读</div></div></div></section></main></body></html>`;
  if (artifact.kind === 'psyche-css') return `${common}<main class="phone" style="padding:90px 20px"><div class="sully-psyche"><section class="sully-psyche-card" style="padding:18px;border-radius:18px;background:#211b38;color:#f5e9c9;border:1px solid #e7c27666"><div class="sully-psyche-title">心象 · ECHO</div><p class="sully-psyche-preview">她说喜欢……那就再把边缘收得更干净一点。</p><div class="sully-psyche-body">先确认保存位置，再交给她使用。</div></section></div></main></body></html>`;
  if (artifact.kind === 'launcher-widget-css') {
    // 结构照 components/launcher/WidgetCard.tsx 与各信息组件实际渲染出的 DOM；外层 div 对应桌面格子 LauncherGridCell
    const cell = (kind: string, size: string, span: string, inner: string) => `<div class="sully-widget" data-widget-kind="${kind}" data-widget-size="${size}" style="width:100%;align-self:center;aspect-ratio:${size.replace('x', '/')};${span}">${inner}</div>`;
    const card = (kind: string, size: string, layout: string, inner: string) => `<button type="button" class="sully-widget-card" data-widget-kind="${kind}" data-widget-size="${size}" data-widget-look="glass" style="position:relative;width:100%;height:100%;overflow:hidden;text-align:left;border-radius:${size.endsWith('x1') ? 24 : 28}px;color:#fff;font:inherit;background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 32px rgba(0,0,0,.15);${layout}">${inner}</button>`;
    const avatar = (size: number, radius: string, badge = '') => `<span class="sully-widget-avatar" style="position:relative;flex-shrink:0;display:block;width:${size}px;height:${size}px"><span style="position:absolute;inset:0;border-radius:${radius};background:rgba(255,255,255,.18);border:1.5px solid rgba(255,255,255,.28);display:grid;place-items:center;font-weight:700">N</span>${badge}</span>`;
    const badge = '<span class="sully-widget-badge" style="position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center">2</span>';
    const chatPreview = card('chatPreview', '4x2', 'display:flex;align-items:center;gap:14px;padding:16px', `${avatar(68, '16px', badge)}<span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px"><span class="sully-widget-header" style="display:flex;align-items:center;gap:6px"><span class="sully-widget-title" style="flex:1;font-size:14px;font-weight:700">Noir</span><span class="sully-widget-time" style="font-size:10px;opacity:.6">21:18</span></span><span style="font-size:12.5px;line-height:1.6"><span class="sully-widget-text">今天也辛苦啦，早点休息。</span></span></span>`);
    const charStatus = card('charStatus', '2x2', 'display:flex;flex-direction:column;gap:8px;padding:14px', `<span class="sully-widget-header" style="display:flex;align-items:center;gap:8px">${avatar(32, '50%')}<span class="sully-widget-title" style="flex:1;font-size:12px;font-weight:700">Noir</span></span><span style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:2px;font-size:14px"><span class="sully-widget-emoji" style="font-size:26px;line-height:1">📷</span><span class="sully-widget-text" style="font-weight:700">整理照片</span><span class="sully-widget-meta" style="font-size:10.5px;opacity:.65">21:00 · 书房</span></span><span class="sully-widget-row" style="display:inline-flex;width:fit-content;gap:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;background:rgba(255,255,255,.12)"><span class="sully-widget-emoji">😪</span><span class="sully-widget-label">有点困</span></span>`);
    const bank = card('bankMonth', '2x2', 'display:flex;flex-direction:column;padding:14px', `<span class="sully-widget-title" style="font-size:11px;font-weight:600;opacity:.65">11月支出</span><span class="sully-widget-value" style="margin-top:2px;font-size:24px;font-weight:700">¥1,280</span><span style="flex:1"></span>${[['收入', '¥5,000'], ['结余', '¥3,720']].map(([name, value]) => `<span class="sully-widget-row" style="display:flex;align-items:baseline;gap:8px;padding:4px 0;border-top:1px solid rgba(255,255,255,.14)"><span class="sully-widget-label" style="font-size:10.5px;opacity:.65">${name}</span><span class="sully-widget-value" style="flex:1;text-align:right;font-size:13px;font-weight:600">${value}</span></span>`).join('')}`);
    const anniversary = card('anniversary', '2x1', 'display:flex;align-items:center;gap:8px;padding:0 14px', `<span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px"><span class="sully-widget-title" style="font-size:13px;font-weight:700">在一起</span><span class="sully-widget-time" style="font-size:10px;opacity:.6">2026-07-25</span></span><span style="flex-shrink:0;display:flex;align-items:baseline;gap:2px;font-size:20px;font-weight:700;line-height:1"><span class="sully-widget-label" style="font-size:11px;opacity:.65">已经</span><span class="sully-widget-value">128</span><span class="sully-widget-label" style="font-size:11px;opacity:.65">天</span></span>`);
    const shortcut = card('chatShortcut', '1x1', 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;background:transparent;border:0;box-shadow:none', `${avatar(56, '50%', badge)}<span class="sully-widget-title" style="font-size:11px">Noir</span>`);
    return `${common}<main class="phone" style="padding:56px 18px;background:linear-gradient(160deg,#59607a,#8d7f9c 55%,#c7a59a)"><div class="label" style="color:#fff">${title}</div><div style="margin-top:16px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px">${cell('chatPreview', '4x2', 'grid-column:span 4;grid-row:span 2', chatPreview)}${cell('charStatus', '2x2', 'grid-column:span 2;grid-row:span 2', charStatus)}${cell('bankMonth', '2x2', 'grid-column:span 2;grid-row:span 2', bank)}${cell('anniversary', '2x1', 'grid-column:span 2', anniversary)}${cell('chatShortcut', '1x1', '', shortcut)}</div></main></body></html>`;
  }
  if (artifact.kind === 'appearance-preset') {
    const patch = installableToThemePatch(artifact);
    const hue = typeof patch.hue === 'number' ? patch.hue : 260;
    const content = typeof patch.contentColor === 'string' ? patch.contentColor : '#f7f5ff';
    return `${common}<main class="phone" style="padding:54px 22px;background:hsl(${hue} 45% 94%)"><div class="label">${title}</div><section style="margin-top:20px;padding:22px;border-radius:28px;background:${escapeHtml(content)}"><h1 style="font-size:28px;margin:0">SullyOS</h1><p style="opacity:.58">外观预设 · 即时预览</p><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:40px">${['聊天','日记','小屋','音乐','日程','设置'].map(label => `<div style="aspect-ratio:1;border-radius:22px;background:white;display:grid;place-items:center;box-shadow:0 10px 28px #4a3d6612">${label}</div>`).join('')}</div></section></main></body></html>`;
  }
  if (artifact.kind === 'worldbook') {
    let books: Worldbook[] = [];
    try { books = installableToWorldbooks(artifact); } catch { /* validation explains malformed entries */ }
    const category = escapeHtml(String(artifact.payload.category || artifact.title));
    const rows = books.map(book => {
      const mode = book.constant ? '常驻' : `触发：${escapeHtml((book.key || []).join('、') || '未设置')}`;
      const position = WORLDBOOK_POSITION_LABELS[book.position ?? 1];
      return `<article style="padding:18px 0;border-top:1px solid #dfe4ec"><div style="display:flex;align-items:center;gap:8px"><b style="font-size:15px">${escapeHtml(book.title)}</b><span style="font-size:10px;padding:3px 7px;border-radius:999px;background:#e8f5ee;color:#17734a">${mode}</span></div><div style="margin-top:7px;font-size:11px;color:#758096">${escapeHtml(position)} · 顺序 ${book.order ?? 100}</div><p style="margin:10px 0 0;white-space:pre-wrap;font-size:13px;line-height:1.65;color:#44506a">${escapeHtml(book.content)}</p></article>`;
    }).join('');
    return `${common}<main class="phone" style="padding:46px 22px"><div class="label">SULLYOS WORLDBOOK</div><h1 style="margin:9px 0 4px;font-size:25px">${category}</h1><p style="margin:0 0 24px;color:#8791a5;font-size:12px">${books.length} 个条目 · 将作为同一分类保存</p><section style="background:white;padding:0 18px;border-radius:22px">${rows || '<p style="padding:24px;color:#9aa3b3">没有可预览的有效条目</p>'}</section></main></body></html>`;
  }
  if (artifact.kind === 'custom-app') {
    // 只静态展示，不运行 App；不合格时校验报错显示在预览下方，这里退回通用兜底
    let pkg: CustomAppPackage | null = null;
    try { pkg = installableToCustomAppPackage(artifact); } catch { /* 走下面的兜底 */ }
    if (pkg) {
      const { manifest } = pkg;
      const tag = (text: string) => ` <span style="font-size:10px;padding:2px 6px;border-radius:999px;background:#eef1f7;color:#5b6478">${text}</span>`;
      const permissions = manifest.permissions.map(permission => `<li>${escapeHtml(CUSTOM_APP_PERMISSION_TEXT[permission])}${manifest.requiredPermissions?.includes(permission) ? tag('必需') : ''}${permission === 'model' ? `<ul>${manifest.modelPurposes.map(purpose => `<li>${escapeHtml(purpose.label)}${tag(CUSTOM_APP_TRIGGER_TEXT[purpose.trigger])}</li>`).join('')}</ul>` : ''}</li>`).join('');
      return `${common}<main class="phone" style="padding:46px 22px"><h1 style="margin:0;font-size:24px">${escapeHtml(manifest.name)}</h1><p style="margin:6px 0 0;font-size:12px;color:#8791a5">${escapeHtml(manifest.author)} · v${escapeHtml(manifest.version)}</p>${manifest.description ? `<p style="white-space:pre-wrap;font-size:13px;line-height:1.65">${escapeHtml(manifest.description)}</p>` : ''}<section style="margin-top:18px;background:white;padding:14px 18px;border-radius:18px;font-size:13px;line-height:1.7"><b style="font-size:12px;color:#758096">它会用到</b>${permissions ? `<ul style="margin:6px 0 0;padding-left:18px">${permissions}</ul>` : '<p style="margin:6px 0 0">只使用它自己的存储</p>'}</section><pre style="margin-top:18px;white-space:pre-wrap;word-break:break-all;font:12px/1.6 ui-monospace,Menlo,monospace;background:white;padding:16px;border-radius:18px">${escapeHtml(pkg.code)}</pre></main></body></html>`;
    }
  }
  return `${common}<main class="phone" style="padding:54px 24px"><div class="label">${escapeHtml(COLLABORATION_MAKER_MAP[artifact.kind].label)}</div><h1>${title}</h1><pre style="white-space:pre-wrap;font:14px/1.7 system-ui;background:white;padding:20px;border-radius:20px">${escapeHtml(JSON.stringify(artifact.payload, null, 2))}</pre></main></body></html>`;
};
