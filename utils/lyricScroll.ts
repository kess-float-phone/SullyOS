/**
 * 把正在唱的那句捲到歌詞框中央，音樂 App 和聊天室的一起聽卡片共用。
 * 用 getBoundingClientRect 對齊而不是 offsetTop：框沒有 position:relative 時 offsetTop 會算到外層去。
 */
export function centerActiveLyric(box: HTMLElement | null, index: number): void {
    const el = index < 0 ? null : box?.querySelector<HTMLElement>(`[data-lyric-idx="${index}"]`);
    if (!box || !el) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTo?.({ top: top - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
}
