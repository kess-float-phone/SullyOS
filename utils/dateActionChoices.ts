import type { Message } from '../types';

export const DATE_ACTION_KINDS = [
    { id: 'daily', label: '日常推进' },
    { id: 'plot', label: '申请变数' },
    { id: 'joke', label: '插科打诨' },
    { id: 'oppose', label: '排斥反对' },
] as const;
export type DateActionKind = typeof DATE_ACTION_KINDS[number]['id'];
export interface DateActionChoice { kind: DateActionKind; text: string }

export function buildDateActionChoicesPrompt(enabled?: boolean): string {
    if (enabled !== true) return '';
    return `\n### 可選行動建議（獨立於角色正文）
寫完本輪角色正文後，在回覆最末尾追加以下獨立塊，每類恰好一條、各佔一行。結合剛寫出的場景，給使用者可選擇、修改和補充的具體回應草稿，每條約 10～60 字。
⟦ACTIONS⟧
daily｜平實地接話或做一件生活小事，不硬推劇情。
plot｜（請求一個貼合當前場景的小變數，為接下來的互動帶來新變化。）
joke｜貼合人物關係的打趣、接梗或輕鬆岔話。
oppose｜針對當前情境表達不同意見、拒絕、質疑或保持距離，不強行辱罵。
⟦/ACTIONS⟧
以上四行描述的是方向，實際輸出須替換成當前場景下可直接編輯的草稿，不能照抄方向說明。plot 必須用整句中文括號寫成使用者對敘事的申請，不把變數寫成已經發生的事實。
建議是使用者尚未選擇的可能回應，不是角色台詞、使用者已做的行動或雙方共同經歷。不要在角色正文中響應這些建議。普通建議只寫使用者一方可說的話或可做的事，不代寫角色接下來會怎樣；排斥反對也不能反過來寫成默許。不要給建議加情緒、語音或譯文標籤。正文仍遵守原有角色立繪與語音格式。\n`;
}

/** Only explicit blocks are consumed; ordinary prose is never guessed to be a choice. */
export function extractDateActionChoices(raw: string): { body: string; choices: DateActionChoice[] } {
    const choices = new Map<DateActionKind, string>();
    const body = raw.replace(/(?:⟦|\[|【)\s*ACTIONS\s*(?:⟧|\]|】)([\s\S]*?)(?:(?:⟦|\[|【)\s*\/ACTIONS\s*(?:⟧|\]|】)|$)/gi, (_, block: string) => {
        for (const line of block.split(/\r?\n/)) {
            const match = line.trim().match(/^(?:[-*]\s*)?(daily|plot|joke|oppose)\s*[｜|:：]\s*(.+)$/i);
            if (!match) continue;
            const kind = match[1].toLowerCase() as DateActionKind;
            let text = match[2].replace(/<date-voice\b[^>]*>[\s\S]*?<\/date-voice>/gi, '').replace(/\[(?:v:)?[\w-]+\]/g, '').trim();
            if (!text || text.length > 500 || /[<>⟦⟧]/.test(text) || choices.has(kind)) continue;
            if (kind === 'plot') text = `（${text.replace(/^[（(]|[）)]$/g, '')}）`;
            choices.set(kind, text);
        }
        return '';
    }).trim();
    return { body, choices: DATE_ACTION_KINDS.flatMap(({ id }) => choices.has(id) ? [{ kind: id, text: choices.get(id)! }] : []) };
}

/** Latest turn only: a pending user turn, older encounter or malformed metadata cannot revive stale choices. */
export function getDateActionChoices(messages: Message[]): DateActionChoice[] {
    const last = messages[messages.length - 1];
    if (last?.role !== 'assistant' || !Array.isArray(last.metadata?.dateActionChoices)) return [];
    return DATE_ACTION_KINDS.flatMap(({ id }) => {
        const item = last.metadata!.dateActionChoices.find((value: unknown) => !!value && typeof value === 'object' && (value as DateActionChoice).kind === id);
        return item && typeof item.text === 'string' && item.text.trim() && item.text.length <= 500 ? [{ kind: id, text: item.text }] : [];
    });
}
