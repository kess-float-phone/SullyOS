import { DB } from './db';
import type { DialogueApiConfig } from '../types';
import type { EmbeddingConfig } from './memoryPalace/types';

/** 記憶宮殿全域設定（localStorage `os_memory_palace_config`，與
 *  utils/activeMsgRuntime.ts、utils/memoryPalace/pipeline.ts 同一個 key；
 *  正式的 key 常數在 utils/apiSlots.ts MEMORY_PALACE_STORAGE_KEY）。 */
interface StoredMemoryPalaceConfig {
  embedding?: { baseUrl?: string; apiKey?: string; model?: string; dimensions?: number };
  lightLLM?: { baseUrl?: string; apiKey?: string; model?: string; presetId?: string };
}

function readStoredMemoryPalaceConfig(): StoredMemoryPalaceConfig | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem('os_memory_palace_config');
    if (!raw) return undefined;
    return JSON.parse(raw) as StoredMemoryPalaceConfig;
  } catch {
    return undefined;
  }
}

/**
 * 記憶橋（LINE → 原生記憶管線）：LINE 對話寫進私聊後，跑一次原生記憶檢查，
 * 讓 LINE 上說的話也能進記憶宮殿的提取／歸檔（App 仍是唯一的記憶生成端，
 * 流程與 useChatAI 回覆後、activeMsgRuntime push 尾段、homeMemoryPostHook
 * 的觸發模式相同）。
 *
 * 為什麼是「直接呼叫」而不是「掛一個 pending 旗標」：引擎裡本來就沒有
 * pending-check 旗標這種東西，也沒有任何迴圈會去消費它；唯一會跑
 * processNewMessages 的就是各入口在回覆後直接呼叫。這裡沿用同一模式。
 * 「標記待檢查」由兩件事合起來做：
 *  - saveMessageOnce 在真正寫入時會清掉 `mp_lastMsgId_<charId>` 快取鏡像
 *    （見 utils/db.ts），管線下次讀水位線時會從 DB 重算，不會用舊快取跳過；
 *  - 這裡直接呼叫 processNewMessagesWithAutoArchive()，管線自己的
 *    hot-zone／buffer 閾值決定要不要真的做事（不夠條數就 skip，不調 LLM）。
 *
 * 觸發條件是「這次拉取成功」，不用 saved 計數判斷：saveMessageOnce
 * 重放也回傳既有 ID，saved 數不代表真的新寫了幾則。
 * fire-and-forget：跑在背景，同步結果不等它；內部絕不拋錯，記憶整理失敗
 * 只記 log，同步本身一定成功。Threads 不走這條私聊入口，不會經過這裡。
 *
 * 記憶模組用動態 import：lineSnapshot 是快照同步的靜態入口，
 * 靜態 import 記憶宮殿整條鏈會讓任何「真實 import lineSnapshot」
 * 的測試第一次轉換就超時（見 utils/lineSnapshotSync.test.ts 的註解）。
 * 橋只在拉取成功後才需要管線，動態載入不影響行為。
 */
export async function runLineMemoryBridge(characterId: string): Promise<void> {
  try {
    const [char, user] = await Promise.all([
      DB.getCharacter(characterId),
      DB.getUserProfile().catch(() => null),
    ]);
    if (!char?.memoryPalaceEnabled) return;
    const mpConfig = readStoredMemoryPalaceConfig();
    const emb = mpConfig?.embedding;
    if (!emb?.baseUrl || !emb?.apiKey) return;
    const [{ resolveMemoryPalaceLlm, hasRunnableMemoryPalaceLlm }, { processNewMessagesWithAutoArchive }] = await Promise.all([
      import('./memoryPalace/pipeline'),
      import('./memoryPalace/autoArchive'),
    ]);
    const llm = resolveMemoryPalaceLlm(mpConfig?.lightLLM as Partial<DialogueApiConfig> | undefined);
    if (!hasRunnableMemoryPalaceLlm(llm)) return;
    // 第一個參數管線內部直接從 DB 讀，傳 []（與 homeMemoryPostHook /
    // MemoryPalaceApp 相同）；force=false：走原生 hot-zone／buffer 閾值，
    // 絕不逐則強制總結。
    await processNewMessagesWithAutoArchive([], char.id, char.name, emb as EmbeddingConfig, llm, user?.name || '', false);
  } catch {
    // Provider errors can contain request contents or credentials. Do not log them.
    console.warn('[LineMemoryBridge] 記憶整理失敗（同步不受影響）');
  }
}
