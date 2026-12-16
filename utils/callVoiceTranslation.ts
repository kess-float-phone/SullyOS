import { VALID_EMOTIONS } from './minimaxTts';
import { normalizeVoiceTags } from './sanitize';
import { voiceLanguagePromptLabel } from './voiceLanguage';

/** 从 AI 回复中提取 <语音 emotion="…">…</语音> 标签内容 + emotion（兼容繁体 語音、无属性）
 *  先跑 normalizeVoiceTags 自愈（未闭合/孤儿闭合/全角符号/属性写歪）——通话是 LLM 原文直达，
 *  没有落库 sanitize 兜底，掉格式的标签会直接被念出来。 */
export const extractVoiceTag = (text: string): { display: string; speech: string; voiceText: string; emotion?: string } => {
  text = normalizeVoiceTags(text);
  const match = text.match(/<[语語]音(?:[^>]*?emotion\s*=\s*["']?([a-zA-Z]+)["']?)?[^>]*>([\s\S]*?)<\/\s*[语語]音\s*>/);
  if (!match) return { display: text, speech: '', voiceText: '', emotion: undefined };
  const rawEmotion = (match[1] || '').trim().toLowerCase();
  const emotion = VALID_EMOTIONS.has(rawEmotion) ? rawEmotion : undefined;
  const voiceText = match[2].trim();
  const display = text.replace(/<[语語]音[^>]*>[\s\S]*?<\/\s*[语語]音\s*>/g, '').trim();
  return { display, speech: voiceText, voiceText, emotion };
};

export function callVoiceTranslationPrompt(voiceLang?: string, compact = false) {
  const langLabel = voiceLang ? voiceLanguagePromptLabel(voiceLang) : '';
  if (compact && voiceLang) return `先寫顯示台詞：依指定語言與字形，未指定就用台灣繁體中文。再用 <语音>…</语音> 寫同一句話的 ${langLabel} 口語譯文。只朗讀譯文。`;
  return voiceLang ? `### 語音翻譯

使用者已開啟語音翻譯，選擇的朗讀語言是：${langLabel}（${voiceLang}）。

請依照下列格式回覆：
1. 先自然寫下給對方看的台詞；以指定語言與字形為準，未指定就用台灣繁體中文。舞台指示可以寫在這裡。
2. 接著換行，在 <语音> 標記內寫這句話的 ${langLabel} 譯文，只有這部分會被朗讀。可用 emotion 屬性標示整句情緒：\`<语音 emotion="happy">…</语音>\`（情緒只能使用 happy/sad/angry/fearful/disgusted/surprised/calm/fluent）

示例：
啊，我知道了
<语音 emotion="happy">Okay, I get it now!</语音>

你說真的？也太誇張了吧。
<语音 emotion="surprised">Wait... are you serious? That's insane.</语音>

要求：
- <语音> 內的譯文要自然、口語，符合角色個性，不要像機器翻譯。
- <语音> 內只寫要朗讀的文字；演出標記遵守上方的引擎規則，不混用其他引擎語法、不寫舞台旁白。
- 每則訊息只用一個 <语音> 標記。emotion 屬性可省略，情緒不強時不用加。
- 顯示台詞和 <语音> 內的譯文應表達同一個意思。` : '';
}
