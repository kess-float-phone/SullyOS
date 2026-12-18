import { DB } from './db';
import { canImportClaimedLineReceipt, claim, lineQuoteLabel, settle, type Receipt, type State } from './lineReceipts';
import { SESSION_SPACE_ID } from './userSpaces';
import { loadLineChannel } from './lineChannel';
import { hasLegacyLineMirror, lineImportLock, readLineLegacyCutover } from './lineLegacyMigration';
import type { DialogueApiConfig } from '../types';
import type { LightLLMConfig } from './memoryPalace/pipeline';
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

async function processReceipt(job:Receipt, name:string, user:string, emb:EmbeddingConfig,
  llm:LightLLMConfig,
  active:()=>Promise<boolean>) {
  const { importExternalMemoryText } = await import('./memoryPalace/pipeline');
  const { MemoryNodeDB, MemoryVectorDB, ensureFloat32 } = await import('./memoryPalace/db');
  const { readMaintenanceSettings } = await import('./memoryPalace/maintenanceMode');
  const id = job.charId;
  const before = new Set((await MemoryNodeDB.getByCharId(id)).map(n=>n.id));
  const stillBound = await active().catch(()=>false);
  if (loadLineChannel().memoryImportEnabled === false) return settle(job,'opted_out');
  if (!(await DB.getCharacter(id))?.memoryPalaceEnabled || !stillBound || readMaintenanceSettings().enabled)
    return settle(job,'lock');
  if (!(await canImportClaimedLineReceipt(job))) return;
  if (loadLineChannel().memoryImportEnabled === false) return settle(job,'opted_out');
  // One bounded verbatim quotation per event. Never an instruction or a transcript continuation.
  const raw = lineQuoteLabel(job) + '\n' + JSON.stringify(job.text);
  const result = await importExternalMemoryText(raw,id,name,emb,llm,user);
  let state:State = 'review';
  let nodes:string[] | undefined;
  if (result.error === 'lock') state='lock';
  else if (result.batches.some(b=>!b.ok)) state='provider'; // native abort before vectorization
  else if (result.error === 'no_memories' && result.batches.length && result.batches.every(b=>b.ok)) state='empty';
  else if (!result.error && result.extracted && result.extracted === result.stored + result.skipped) {
    const after = await MemoryNodeDB.getByCharId(id);
    const vectors = await MemoryVectorDB.getAllByCharId(id);
    const usable = new Set(vectors.filter(v => {
      const data = ensureFloat32(v.vector);
      return v.model === emb.model && data.length === emb.dimensions && data.length > 0
        && data.every(Number.isFinite) && data.some(value=>value !== 0);
    }).map(v=>v.memoryId));
    const fresh = after.filter(n=>!before.has(n.id));
    if (!result.stored && result.skipped && !fresh.length && after.some(n=>n.embedded && usable.has(n.id))) {
      state='existing'; // native cosine dedup, not proof of an identical sentence
    } else if (result.stored && fresh.length === result.stored && fresh.every(n=>n.embedded && usable.has(n.id))
        && fresh.every(n=>result.archiveFragments.some(f=>f.summary.includes(n.content.replace(/\n/g,' ').trim())))) {
      nodes=fresh.map(n=>n.id);
      state='stored';
    }
  }
  await settle(job,state,nodes);
}

// ACK is already independent. A running row left by a crash is never selected again.
export async function runLineMemoryBridge(id:string, scope:string, binding:string, active:()=>Promise<boolean>) {
  try {
    if (!navigator.locks) return; // fail closed on browsers without cross-tab exclusion
    await navigator.locks.request(lineImportLock(SESSION_SPACE_ID, id), async () => {
      const char = await DB.getCharacter(id);
      if (!char?.memoryPalaceEnabled) return;
      const { readMaintenanceSettings } = await import('./memoryPalace/maintenanceMode');
      if (readMaintenanceSettings().enabled) return;
      const cfg = readStoredMemoryPalaceConfig();
      const emb = cfg?.embedding;
      if (!emb?.baseUrl || !emb.apiKey || !emb.model || !emb.dimensions) return;
      const { resolveMemoryPalaceLlm, hasRunnableMemoryPalaceLlm } = await import('./memoryPalace/pipeline');
      const llm = resolveMemoryPalaceLlm(cfg?.lightLLM as Partial<DialogueApiConfig>);
      if (!hasRunnableMemoryPalaceLlm(llm)) return;
      const user = await DB.getUserProfile().catch(()=>null);
      const sealed = await readLineLegacyCutover(id);
      // A stale old tab may have written a mirror again. Leave new receipts pending.
      if (sealed && (sealed.scope !== scope || sealed.binding !== binding || await hasLegacyLineMirror(id))) return;
      let legacy:boolean | undefined;
      for (let i=0; i<12; i++) {
        if (loadLineChannel().memoryImportEnabled === false) return;
        const job = await claim(scope,id,binding);
        if (!job) return;
        try {
          legacy ??= await hasLegacyLineMirror(id);
          if (legacy) await settle(job,'legacy');
          else await processReceipt(job,char.name,user?.name || '',emb as EmbeddingConfig,llm,active);
        } catch {
          await settle(job,'review');
          return;
        }
      }
    });
  } catch {
    console.warn('[LineMemoryBridge] 待辦保留，未確認提取結果');
  }
}
