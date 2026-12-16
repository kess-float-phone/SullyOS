/**
 * Char 背景音 · 歌词片段缓存
 *
 * 给 schedule 层那个"此刻 char 在听 X"注入一段稳定的歌词窗口，影响 char 的心境 / 情绪。
 * 不做"当前播放到哪一行"这种进度模拟 —— char 没有物理播放，拿一段代表性歌词即可。
 *
 * - 同一首歌的全量歌词只读本地缓存（mem + localStorage）：网易云已移除，
 *   没有新的歌词来源；以前缓存下来的歌词还能用，没缓存的就返回空，
 *   prompt 层会无损降级成"只有歌名 + 艺人"
 * - 窗口按 (charId + today + slot.startTime + songId) 种子哈希挑起点，
 *   保证同一个 slot 内每次聊天看到的歌词片段是一样的，slot 一过就换或消失
 */

const MEM_CACHE = new Map<number, string[] | null>();  // null = 已知没有歌词

const LS_KEY = (id: number) => `sully_char_lyric_v1_${id}`;

type LyricEntry = { text: string[] | null; at: number };

const loadFromLS = (id: number): LyricEntry | null => {
    try {
        const raw = localStorage.getItem(LS_KEY(id));
        if (!raw) return null;
        const j = JSON.parse(raw);
        if (!j || !Array.isArray(j.text) && j.text !== null) return null;
        return j as LyricEntry;
    } catch { return null; }
};

/** 读一首歌的全量歌词行文本，只读本地缓存（mem + localStorage），不联网。 */
const getFullLyric = (songId: number): string[] | null => {
    if (MEM_CACHE.has(songId)) return MEM_CACHE.get(songId)!;
    const fromLS = loadFromLS(songId);
    if (fromLS) {
        MEM_CACHE.set(songId, fromLS.text);
        return fromLS.text;
    }
    return null;
};

/** 用给定种子串稳定地取一段 lineCount 行的窗口 */
const pickWindow = (lines: string[], seed: string, lineCount: number): string[] => {
    if (lines.length === 0) return [];
    if (lines.length <= lineCount) return lines.slice();
    let h = 0;
    for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const maxStart = lines.length - lineCount;
    const start = h % (maxStart + 1);
    return lines.slice(start, start + lineCount);
};

/**
 * 拿 char 此刻应该"听到"的那段歌词（稳定、有限行、纯只读）。
 * @param songId 歌的 id
 * @param seed 一般传 `${charId}-${today}-${slot.startTime}-${songId}`
 * @param lineCount 默认 6 行，足够让 LLM 品味到情绪但不会撑爆 prompt
 * @returns 一段连续的歌词行（可能为 []，如歌词没缓存或是纯音乐）
 */
export const getCharLyricSnippet = async (
    songId: number,
    seed: string,
    lineCount: number = 6,
): Promise<string[]> => {
    if (!songId) return [];
    const full = getFullLyric(songId);
    if (!full || full.length === 0) return [];
    return pickWindow(full, seed, lineCount);
};
