import { hasNonTextGroupDirective } from './groupChat/parse';
import { INSTANT_GROUP_PROTOCOL_V1, instantGroupAnchorMaterial, instantGroupResultId } from './instantGroupProtocol';
import { groupDirectoryScopeKey, type GroupDirectoryScope } from './groupChat/groupDirectoryProtocol';
import { GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, type GroupJournalEntry } from './groupChat/groupLifecycle';

type Binding = { db: IDBDatabase; scope: GroupDirectoryScope; deployment: string; epoch: string };
type NativeDelivery = { id: string; createdAt: number; payload: unknown };
type Bubble = { charId: string; content: string; ordinal: number };
type Packet = {
  resultKind: 'instant-group-text'; protocolVersion: number; groupId: string; roundId: string; deployment: string;
  baseVersion: string; groupSeq: number; messageId: string; taskUuid: string; messageIndex: number; totalMessages: number;
  anchor: { id: number; time: number; digest: string }; messages: Bubble[];
};
type Apply = { code: 'applied' | 'already_applied' | 'conflict' | 'invalid' | 'unavailable' | 'failed' };
type Ack = (ids: string[], source: Binding) => Promise<void>;
const MESSAGE_STORE = 'messages';
const enc = new TextEncoder();
const knownHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const id = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && !!value.trim();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));

async function hash(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

function parseDelivery(delivery: NativeDelivery, deployment: string): Packet | null {
  const raw = delivery.payload;
  if (!record(raw)) return null;
  // Native outbox returns the decrypted payload unchanged. Keep the routing tag
  // out of the existing replay hash so old isolated rows remain idempotent.
  if (Object.hasOwn(raw, 'messageKind') && raw.messageKind !== 'result') return null;
  const { messageKind: _routingTag, ...p } = raw;
  if (!keysAre(p, ['resultKind', 'protocolVersion', 'groupId', 'roundId', 'deployment', 'baseVersion', 'groupSeq',
    'anchor', 'messages', 'messageId', 'taskUuid', 'messageIndex', 'totalMessages'])
    || !natural(delivery.createdAt) || p.resultKind !== 'instant-group-text' || p.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1
    || !id(p.groupId) || !id(p.baseVersion) || typeof p.roundId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.roundId)
    || p.deployment !== deployment || !natural(p.groupSeq) || p.groupSeq === 0
    || p.messageId !== delivery.id || p.messageId !== instantGroupResultId(deployment, p.groupId, p.roundId)
    || p.taskUuid !== p.roundId || p.messageIndex !== 1 || p.totalMessages !== 1
    || !keysAre(p.anchor, ['id', 'time', 'digest']) || !natural(p.anchor.id) || p.anchor.id === 0
    || !natural(p.anchor.time) || !knownHash(p.anchor.digest) || !Array.isArray(p.messages) || p.messages.length > 128) {
    return null;
  }
  let chars = 0;
  for (const [i, bubble] of p.messages.entries()) {
    if (!keysAre(bubble, ['charId', 'content', 'ordinal']) || !id(bubble.charId) || bubble.ordinal !== i + 1
      || typeof bubble.content !== 'string' || !bubble.content.trim()
      || hasNonTextGroupDirective(bubble.content) || (chars += bubble.content.length) > 48 * 1024 || /[\r\n\u2028\u2029]/u.test(bubble.content)) return null;
  }
  const packet = p as unknown as Packet;
  return enc.encode(JSON.stringify(packet.messages)).byteLength <= 64 * 1024 ? packet : null;
}

function anchorValue(value: unknown, p: Packet): string | null {
  if (!record(value) || value.groupId !== p.groupId || value.id !== p.anchor.id
    || value.timestamp !== p.anchor.time || (value.type !== undefined && value.type !== 'text')
    || (value.role !== 'user' && value.role !== 'assistant') || typeof value.content !== 'string'
    || value.content.length > 8192 || (value.role === 'assistant' && !id(value.charId))) return null;
  return instantGroupAnchorMaterial(p.anchor.id, p.anchor.time, value.role, typeof value.charId === 'string' ? value.charId : null, value.content);
}
const sameBinding = (a: Binding, b: Binding | null, key: string) =>
  !!b && a.db === b.db && a.epoch === b.epoch && a.deployment === b.deployment && groupDirectoryScopeKey(b.scope) === key;

function readGroupTail(db: IDBDatabase, groupId: string) {
  return new Promise<unknown>((resolve, reject) => {
    const tx = db.transaction(MESSAGE_STORE, 'readonly');
    let row: unknown;
    const request = tx.objectStore(MESSAGE_STORE).index('groupId').openCursor(IDBKeyRange.only(groupId), 'prev');
    request.onsuccess = () => { row = request.result?.value; };
    tx.onabort = tx.onerror = () => reject(tx.error);
    tx.oncomplete = () => resolve(row);
  });
}

function commitRound(db: IDBDatabase, key: string, delivery: NativeDelivery, packet: Packet,
  expectedAnchor: string | null, payloadHash: string, isCurrent: () => boolean): Promise<Apply> {
  const { groupId, roundId, baseVersion, groupSeq, messages } = packet;
  const journalKey = JSON.stringify([key, groupId]);
  const appliedKey = JSON.stringify([key, 'instant-group-applied', groupId, roundId]);
  const progressKey = JSON.stringify([key, 'instant-group-progress', groupId]);
  return new Promise(resolve => {
    let tx: IDBTransaction;
    try { tx = db.transaction([GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, MESSAGE_STORE], 'readwrite'); }
    catch { resolve({ code: 'failed' }); return; }
    let status: Apply = { code: 'conflict' };
    tx.onabort = tx.onerror = () => resolve({ code: 'failed' });
    tx.oncomplete = () => resolve(status);
    const journal = tx.objectStore(ISOLATED_GROUP_JOURNAL);
    const store = tx.objectStore(MESSAGE_STORE);
    const applied = journal.get(appliedKey);
    applied.onsuccess = () => {
      if (!isCurrent()) { status = { code: 'unavailable' }; return; }
      if (applied.result) {
        if (applied.result.messageId === delivery.id && applied.result.payloadHash === payloadHash) status = { code: 'already_applied' };
        return;
      }
      if (!expectedAnchor) return;
      const directory = journal.get(journalKey);
      directory.onsuccess = () => {
        const entry: GroupJournalEntry | undefined = directory.result;
        if (!entry || entry.groupId !== groupId || entry.scopeKey !== key || entry.baseVersion !== baseVersion
          || entry.desired !== 'present' || !entry.localRevision || entry.localRevision !== entry.syncedRevision
          || entry.pending || entry.conflict || entry.terminal) return;
        const group = tx.objectStore(GROUP_PROFILE_STORE).get(groupId);
        group.onsuccess = () => {
          const members: unknown = group.result?.members;
          if (group.result?.id !== groupId || !Array.isArray(members) || messages.some(bubble => !members.includes(bubble.charId))) return;
          const progress = journal.get(progressKey);
          progress.onsuccess = () => {
            if (progress.result && (!natural(progress.result.groupSeq) || progress.result.groupSeq >= groupSeq)) return;
            const tail = store.index('groupId').openCursor(IDBKeyRange.only(groupId), 'prev');
            tail.onsuccess = () => {
              if (!isCurrent()) { status = { code: 'unavailable' }; return; }
              if (anchorValue(tail.result?.value, packet) !== expectedAnchor) return;
              // The original input is already visible. Add only the assistant
              // replies, through the native message store; no private memory hook.
              for (const bubble of messages) {
                store.add({ charId: bubble.charId, groupId, role: 'assistant', type: 'text',
                  content: bubble.content, timestamp: Math.max(packet.anchor.time, delivery.createdAt),
                  metadata: { source: 'instant-group', groupSeq, ordinal: bubble.ordinal,
                    deliveryId: `${delivery.id}:${bubble.ordinal}` },
                });
              }
              // Even SKIP-only rounds need a durable marker. Both acknowledgable
              // progress and all bubbles commit or abort together.
              journal.put({ key: appliedKey, messageId: delivery.id, payloadHash });
              journal.put({ key: progressKey, groupSeq });
              status = { code: 'applied' };
            };
          };
        };
      };
    };
  });
}

/** Isolated App adapter. The real authenticated outbox dispatcher must provide
 * a scoped session/epoch and ACK the same verified Worker; there is no live hookup.
 */
export async function replayInstantGroupOutbox(current: () => Binding | null, delivery: NativeDelivery, ack: Ack) {
  const active = current();
  if (!active?.epoch || !active.deployment) return { code: 'unavailable' } as const;
  const source = { ...active, scope: { ...active.scope } };
  const packet = parseDelivery(delivery, source.deployment);
  if (!packet) return { code: 'invalid' } as const;
  const key = groupDirectoryScopeKey(source.scope);
  const isCurrent = () => sameBinding(source, current(), key);
  if (![GROUP_PROFILE_STORE, ISOLATED_GROUP_JOURNAL, MESSAGE_STORE].every(s => source.db.objectStoreNames.contains(s))) {
    return { code: 'unavailable' } as const;
  }
  let result: Apply;
  try {
    const payloadHash = await hash(JSON.stringify(packet));
    const value = anchorValue(await readGroupTail(source.db, packet.groupId), packet);
    const expected = value && await hash(value) === packet.anchor.digest ? value : null;
    if (!isCurrent()) return { code: 'unavailable' } as const;
    result = await commitRound(source.db, key, delivery, packet, expected, payloadHash, isCurrent);
  } catch {
    return { code: 'failed' } as const;
  }
  if (result.code !== 'applied' && result.code !== 'already_applied') return result;
  // An IDB request success is not a commit. ACK only after oncomplete and a
  // final binding recheck; any failed ACK is retried by native outbox replay.
  if (!isCurrent()) return { ...result, ack: 'pending' } as const;
  try {
    await ack([delivery.id], source);
    return { ...result, ack: 'confirmed' } as const;
  } catch {
    return { ...result, ack: 'pending' } as const;
  }
}


type NativeOutboxEntry = {
  messageId: string;
  createdAt: number;
  taskUuid: string | null;
  messageIndex: number | null;
  totalMessages: number | null;
  push: unknown;
};

/** Only an authenticated pull may supply this session. Bind the existing SDK ACK
 * method to that client at pull time, never to a fresh global-config lookup. */
export type VerifiedGroupOutboxSession = Binding & {
  ackOutbox: (request: string[]) => Promise<{ success?: boolean }>;
};

/** Isolated native envelope entry point. Non-group results remain with native
 * dispatch; a group result is never forwarded into a private-chat handler. */
export async function dispatchIsolatedGroupOutbox(
  entry: NativeOutboxEntry,
  source: VerifiedGroupOutboxSession,
  currentSession: () => VerifiedGroupOutboxSession | null,
) {
  const push = entry.push;
  if (!record(push) || push.resultKind !== 'instant-group-text') return { code: 'not_group' } as const;
  if (push.messageKind !== 'result' || entry.taskUuid !== push.roundId
    || entry.messageIndex !== 1 || entry.totalMessages !== 1) return { code: 'invalid' } as const;
  const ackOriginal = source.ackOutbox;
  const current = () => currentSession() === source && source.ackOutbox === ackOriginal ? source : null;
  return replayInstantGroupOutbox(current, { id: entry.messageId, createdAt: entry.createdAt, payload: push },
    async ids => {
      if (!current()) throw new Error('Group outbox source changed before ACK');
      if (!(await ackOriginal.call(source, ids))?.success) throw new Error('Group outbox ACK not confirmed');
    });
}
