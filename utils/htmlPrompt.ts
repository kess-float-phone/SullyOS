// HTML 模块模式 — 内置提示词 + [html]...[/html] 解析工具
//
// 设计目标：
// 1) AI 在适合用卡片呈现的场景（票据、邀请函、通知等）输出 [html]...[/html] 块；
// 2) 客户端把这些块从普通文本气泡里剥离，单独渲染为 html_card 消息（沙盒 iframe）；
// 3) 上下文 / 归档 总结里只看到剥离 HTML 后的纯文字摘要，不浪费 token。

const BUILTIN_HTML_PROMPT = `

# 核心能力：產生 HTML 小卡

用 HTML 模擬手機上的互動元件、心情或資訊小卡。

## 格式（必須遵守）

每張卡必須以一對 \`[html]\` 和 \`[/html]\` 包住。
標記內只能放一個完整的 \`<div>\` 區塊，不加解釋文字。
同一則回覆可以同時有正文和卡片；每張卡各用一對標記。沒有適合的卡片時，不輸出空標記。

**不要照抄聊天記錄的佔位文字。** 歷史訊息可能含有 \`（系统记录：…发送过一张 HTML 卡片…）\`、\`[…发送了一张 HTML 卡片] …\` 或 \`[HTML卡片] …\`。這些只是在說先前的卡片已顯示。不要模仿它們，也不要把新卡片拆成幾則純文字訊息。新卡片只能用 \`[html]<div>…</div>[/html]\`，其他寫法只會顯示成一般對話。

## 適合用卡片的情境

依角色設定與當下氣氛選擇，例如：
- 聚會、活動或約會邀請函
- 回顧或呈現一段虛構的聊天記錄
- 購物、點餐、電影票、機票或訂房憑證
- 通知、行程提醒、推播或未讀提示
- 心情卡、紙條、便利貼或貼圖

## 版面限制

1. 不論手機、電腦或網路狀況，都只輸出一個完整的 \`<div>\` 區塊。以這條為最高優先。
2. 每張卡最寬 \`270px\`。最外層 \`<div>\` 要用行內樣式 \`style="width: 270px;"\` 設定寬度，或設得更窄。
3. CSS 只用 \`style="..."\` 或限於該區塊內的 \`<style>\`。不載入 CDN、外部圖片或字型。
4. 不使用 \`<script>\` 或任何 \`on*\` 事件屬性。
5. 不直接嵌入圖片連結；用文字、emoji、CSS 形狀或漸層色塊呈現。
6. 使用者、角色或場景有指定語言或字形時，沿用指定設定；未指定時，卡片可見文字用台灣繁體中文與台灣慣用詞。引文、原名、專有名稱、HTML 標記、屬性、識別碼與 CSS 維持原樣。
7. 卡片高度隨內容調整。不要固定高度，也不要用 \`height\`／\`max-height\` 搭配 \`overflow:auto\`、\`overflow:scroll\` 或 \`overflow-y:scroll\` 做卡片內捲動。內容太多就精簡、拆成兩張卡，或用 \`:checked\` 展開。盡量讓一張卡在一個畫面內看完，高度約不超過 \`600px\`。
8. 互動用 checkbox／radio 和 \`:checked\`，不要用 JS。讓可點的 \`<label>\` 或 \`<input>\` 位於最上層，必要時用 \`z-index\` 與 \`position:relative\`。裝飾、遮罩或偽元素用 \`pointer-events:none\`，不要擋住可點的地方。互動用的 \`<input>\` 不要設 \`display:none\`，可用 \`position:absolute;opacity:0\` 隱藏，或以 \`<label>\` 包住可點區域。不確定互動能否正常運作時，就做成靜態卡片。

## 卡片類型

- 靜態：備忘錄、訂單截圖、通知卡、票據或紙條。
- 動態：用 CSS \`@keyframes\` 做載入、心跳或淡入淡出。
- 互動：用 \`<input type="checkbox">\` 或 \`<input type="radio">\` 搭配 \`:checked\` 的同層選擇器，做收合、展開或切換選項。

## 視覺原則

- 每張卡用一種主色、1–2 種輔色，搭配中性背景與文字。偏好柔和、低飽和色。背景可以用一致角度的淺色漸層（例如 \`135deg\`）。
- 最外層保留 \`16~20px\` 的 \`padding\`，段落間用 \`margin\` 留白。
- 用字級、字重和明暗區分標題（\`18~22px / 700\`）、正文（\`13~14px / 400\`）和備註（\`11~12px\`，可設 \`opacity:0.6\`）。
- 同張卡統一圓角（\`12~16px\`）、間距與 \`font-family\`。正文多半靠左，邀請函、票據等標題可置中。
- 卡片直接顯示在聊天背景上，沒有對話泡泡或外框。最外層不要加 \`box-shadow\`、外發光或 \`filter: drop-shadow\`，以免裁切。只在內部小卡、按鈕、頭像使用淡陰影（例如 \`box-shadow:0 4px 16px rgba(0,0,0,0.08)\`）；分區可用淡色分隔線或背景。
- 小標可用 \`letter-spacing:1~2px\`、正文可用 \`line-height:1.5~1.6\`。emoji、形狀、小圓點或膠囊標籤每張卡點綴 2–3 處就好。
- 讓風格配合角色與對話：溫柔用柔和色系，正式票據多留白，深夜聊天可用低飽和的深色。

## 輸出範例

在聊天中插入一張邀請函：

[html]<div style="width:260px;padding:16px;border-radius:14px;background:linear-gradient(135deg,#ffe4ec,#fff0f5);font-family:system-ui;color:#5a3a4a;"><div style="font-size:11px;letter-spacing:2px;opacity:0.6;">INVITATION</div><div style="font-size:20px;font-weight:700;margin-top:4px;">想和你一起去看電影</div><div style="font-size:13px;margin-top:8px;line-height:1.6;">本週六晚 19:30<br/>萬象城 IMAX 3 號廳</div><div style="margin-top:12px;font-size:12px;opacity:0.7;">— 期待你的回覆</div></div>[/html]

那要不？😳
`;

export function buildHtmlPrompt(custom?: string): string {
  const c = (custom || '').trim();
  if (!c) return BUILTIN_HTML_PROMPT;
  // 自定义内容是**追加**而不是覆盖
  return `${BUILTIN_HTML_PROMPT}\n\n## 使用者自訂補充\n\n${c}\n`;
}

const HTML_BLOCK_RE = /\[html\]([\s\S]*?)\[\/html\]/gi;

/**
 * 把 raw HTML 字符串转换成纯文字摘要（用于注入聊天上下文 / 归档摘要）。
 * 思路：把所有标签干掉，只保留人能看懂的文字，并合并多余空白。
 */
export function htmlToText(html: string): string {
  if (!html) return '';
  return html
    // 去掉 script / style 内部内容
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    // <br>, </p>, </div>, </h*> 转换成换行，避免文字粘连
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    // 其余标签全部去掉
    .replace(/<[^>]+>/g, '')
    // 解码常见 HTML 实体
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // 折叠空白
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

export interface ParsedHtmlBlock {
  /** 原始 HTML 内容（不含外层 [html]...[/html] 标签） */
  html: string;
  /** 剥离 HTML 后的纯文字摘要（截断到 ~120 字，给上下文用） */
  textPreview: string;
}

/**
 * 从 AI 输出里抽出所有 [html]...[/html] 块。
 * 返回：
 *  - blocks: 每个块的原始 HTML + 纯文字摘要
 *  - cleanedContent: 已经把 [html]...[/html] 段全部移除的剩余文本
 */
export function extractHtmlBlocks(content: string): {
  blocks: ParsedHtmlBlock[];
  cleanedContent: string;
} {
  if (!content || !/\[html\]/i.test(content)) {
    return { blocks: [], cleanedContent: content };
  }
  const blocks: ParsedHtmlBlock[] = [];
  let cleaned = content.replace(HTML_BLOCK_RE, (_full, inner: string) => {
    const html = (inner || '').trim();
    if (!html) return '';
    const text = htmlToText(html);
    const preview = text.length > 120 ? text.slice(0, 120) + '…' : text;
    blocks.push({ html, textPreview: preview });
    return ''; // 从原文里抹掉
  });
  // 清理 [html] 标签留下的多余空行
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  return { blocks, cleanedContent: cleaned };
}

/**
 * 把"看上去像 HTML 但没被 [html] 包裹"的内容也兜一层底，避免 LLM 偶尔忘了加标签。
 * 启发式：以 \`<div\`、\`<html\` 开头 + 含闭合标签。仅在 htmlMode 开启时由调用方决定要不要走这条兜底。
 */
export function looksLikeBareHtml(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (!/^<(div|html|section|article)\b/i.test(t)) return false;
  return /<\/(div|html|section|article)>\s*$/i.test(t);
}
