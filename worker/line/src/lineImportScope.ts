import { readLineNativeActions } from './nativeActions';
import type { LineEnv, LineOutboxRow } from './types';
import type { ParsedLineEvent } from './line-protocol';
import { activeOwner } from './activity-line-adapter';
import type { BotConfig } from './db';

export const protocol = 'owner-text-v1';
export const cutoverProtocol = 'owner-text-cutover-v2';

// The immutable UTC millisecond boundary must come from this deployment, never from the App.
export function readCutover(env: LineEnv): number | undefined | null {
  const raw = env.LINE_MEMORY_CUTOVER_MS;
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return /^\d{13}$/.test(raw) && Number.isSafeInteger(n) ? n : null;
}
export function protocolFor(env: LineEnv) {
  return env.LINE_MEMORY_CUTOVER_MS === undefined ? protocol : cutoverProtocol;
}

async function fingerprint(parts: readonly unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

const isFingerprint = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Use the bot ID in the signature-verified envelope and the configured owner that stamp checks.
// Keep the admitted character alongside it in the inbox: the binding can rotate before processing.
export async function verifiedReplaySource(destination: string | undefined, owner: string | null, characterId: string | null) {
  if (!destination || !/^U[0-9a-f]{32}$/.test(destination) || !owner || !characterId) return undefined;
  return JSON.stringify([characterId, await fingerprint(['line-owner-dm-v1', destination, owner])]);
}

export function replaySourceForCharacter(stamp: string | null | undefined, characterId: string) {
  if (!stamp) return undefined;
  try {
    const value: unknown = JSON.parse(stamp);
    if (Array.isArray(value) && value.length === 2 && value[0] === characterId && isFingerprint(value[1])) return value[1];
  } catch { /* Older rows have no trusted source. */ }
  return undefined;
}

// An operator rotates this nonsecret generation on D1 restore, tenant or channel change.
// The separate database nonce rotates atomically on owner reset or character change.
export async function currentScope(env: LineEnv, config: BotConfig) {
  const generation = env.LINE_MEMORY_GENERATION?.trim();
  const cutover = readCutover(env);
  if (cutover === null) return null;
  const owner = activeOwner(env, config);
  if (!generation || !owner || !config.enabled || !config.character_id || !config.memory_epoch) return null;
  return fingerprint(cutover === undefined
    ? [protocol, generation, config.memory_epoch, owner, config.character_id]
    : [cutoverProtocol, generation, config.memory_epoch, owner, config.character_id, cutover]);
}

// Only called after signature verification. Never copy classification from the body.
export function stamp(event: ParsedLineEvent, scope: string | null, owner: string | null, cutover?: number | null,
  now = Date.now(), replaySource?: string) {
  const { source, webhookEventId, message } = event.raw;
  const kind = source?.type;
  event.verifiedKind = kind === 'group' || kind === 'room' || kind === 'user' ? kind : undefined;
  const rawTime = event.raw.timestamp;
  // Do not substitute delivery time for a missing signed occurrence time. A future event
  // timestamp must not make an event admitted before the boundary eligible.
  const afterCutover = cutover === undefined || (cutover !== null && now > cutover
    && typeof rawTime === 'number' && Number.isSafeInteger(rawTime) && rawTime > cutover
    && rawTime <= now);
  if (afterCutover && scope && owner && kind === 'user' && !source?.roomId && !source?.groupId
      && source?.userId === owner && event.userId === owner && event.targetId === owner
      && event.kind === 'message' && message?.type === 'text' && typeof message.text === 'string'
      && message.text.trim() === event.text && webhookEventId === event.id) {
    event.verifiedScope = scope;
    event.verifiedReplaySource = replaySource;
  }
}

// Display-only original text for the owner's own 1:1 chat (both sides). It never feeds memory:
// decision, scope and content stay exactly as before, so the App's memory import is unchanged.
export const DISPLAY_TEXT_MAX = 5000;
const isOwnerDmRow = (row: LineOutboxRow, owner: string) => row.source === 'line' && !!owner && row.line_user_id === owner
  && (row.verified_kind === 'user' || (row.role === 'assistant' && row.audience === 'owner_dm'));
function ownerDmDisplayText(row: LineOutboxRow, owner: string): string | undefined {
  return isOwnerDmRow(row, owner) && row.content ? row.content.slice(0, DISPLAY_TEXT_MAX) : undefined;
}

export function project(row: LineOutboxRow, scope: string, owner: string) {
  const ownerDmRow = !!owner && row.verified_kind === 'user'
    && row.source === 'line' && row.line_user_id === owner && !!row.line_event_id;
  const ownerText = ownerDmRow && row.role === 'user';
  // The Worker scopes a reply only after proving its prompt held no group text or activity.
  const allowed = ownerDmRow && (row.role === 'user' || row.role === 'assistant') && row.memory_scope === scope;
  const displayText = allowed ? undefined : ownerDmDisplayText(row, owner);
  // A rotated scope still excludes this row from memory. Provenance lets the App suppress a
  // previously deleted quote even if its old outbox row was never ACKed.
  const replaySource = (ownerText || allowed) && row.memory_scope && isFingerprint(row.memory_replay_source)
    ? row.memory_replay_source : undefined;
  // T-01-1: native actions are her own 1:1 character reply's only, whatever its memory decision.
  const nativeActions = row.role === 'assistant' && isOwnerDmRow(row, owner) ? readLineNativeActions(row.native_actions) : [];
  return {
    outboxId: row.id, createdAt: row.created_at, role: row.role, source: row.source,
    lineEventId: row.line_event_id, lineUserId: null, chatType: row.verified_kind ?? null,
    decision: allowed ? 'owner-text' : 'excluded',
    scope: allowed ? scope : null, content: allowed ? (row.memory_text ?? row.content) : '',
    ...(displayText === undefined ? {} : { displayText }),
    ...(replaySource === undefined ? {} : { replaySource }),
    ...(nativeActions.length ? { nativeActions } : {}),
  };
}
