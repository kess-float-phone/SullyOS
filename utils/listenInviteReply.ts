/**
 * T-34：使用者邀角色一起聽之後，前景私聊自動觸發一次既有生成，讓角色自己回應這個邀請（不給固定台詞）。
 * 節流只放在本機記憶體（不存庫、不設計時器、不輪詢進度）：記每個角色上次因邀請開口的
 * 時間和曲目。同一次邀請只回一次；同一個角色 10 分鐘內最多自動開口一次，切歌後再邀也不重複打擾。
 */
export const LISTEN_INVITE_WINDOW_MS = 10 * 60 * 1000;

const lastInviteReply = new Map<string, { at: number; songName: string }>();

/** 這一輪 prompt 已經帶了「剛被邀請」的提示：記下來，之後的回合不再帶。 */
export function noteListenInviteReply(charId: string, songName: string, now = Date.now()): void {
    lastInviteReply.set(charId, { at: now, songName });
}

/** 這次邀請（invitedAt 那一刻）角色已經回過了嗎。 */
export function listenInviteAnswered(charId: string, invitedAt: number): boolean {
    const last = lastInviteReply.get(charId);
    return !!last && last.at >= invitedAt;
}

/** 要不要替這次邀請自動觸發一次生成。暫停、切歌、結束都不會產生新邀請，所以不會觸發。 */
export function shouldAutoReplyToListenInvite(o: {
    invite: { charId: string; at: number } | null | undefined;
    charId: string;
    listeningTogether: boolean;
    foreground: boolean;
    typing: boolean;
    now?: number;
}): boolean {
    const now = o.now ?? Date.now();
    const { invite } = o;
    if (!invite || invite.charId !== o.charId || !o.listeningTogether || !o.foreground || o.typing) return false;
    if (now - invite.at > LISTEN_INVITE_WINDOW_MS) return false;
    const last = lastInviteReply.get(o.charId);
    if (last && (last.at >= invite.at || now - last.at < LISTEN_INVITE_WINDOW_MS)) return false;
    return true;
}

export function __resetListenInviteReplies(): void { lastInviteReply.clear(); }
