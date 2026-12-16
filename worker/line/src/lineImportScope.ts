import type { LineEnv, LineOutboxRow } from './types';
import type { ParsedLineEvent } from './line-protocol';
import { activeOwner } from './activity-line-adapter';
import type { BotConfig } from './db';

export const protocol = 'owner-text-v1';

// An operator rotates this nonsecret generation on D1 restore, tenant or channel change.
// The separate database nonce rotates atomically on owner reset or character change.
export async function currentScope(env: LineEnv, config: BotConfig) {
  const generation = env.LINE_MEMORY_GENERATION?.trim();
  const owner = activeOwner(env, config);
  if (!generation || !owner || !config.enabled || !config.character_id || !config.memory_epoch) return null;
  const bytes = new TextEncoder().encode(JSON.stringify([protocol, generation, config.memory_epoch, owner, config.character_id]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}

// Only called after signature verification. Never copy classification from the body.
export function stamp(event: ParsedLineEvent, scope: string | null, owner: string | null) {
  const { source, webhookEventId, message } = event.raw;
  const kind = source?.type;
  event.verifiedKind = kind === 'group' || kind === 'room' || kind === 'user' ? kind : undefined;
  if (scope && owner && kind === 'user' && !source?.roomId && !source?.groupId
      && source?.userId === owner && event.userId === owner && event.targetId === owner
      && event.kind === 'message' && message?.type === 'text' && typeof message.text === 'string'
      && message.text.trim() === event.text && webhookEventId === event.id) {
    event.verifiedScope = scope;
  }
}

export function project(row: LineOutboxRow, scope: string, owner: string) {
  const allowed = row.memory_scope === scope && row.verified_kind === 'user'
    && row.role === 'user' && row.source === 'line' && row.line_user_id === owner && !!row.line_event_id;
  return {
    outboxId: row.id, createdAt: row.created_at, role: row.role, source: row.source,
    lineEventId: row.line_event_id, lineUserId: null, chatType: row.verified_kind ?? null,
    decision: allowed ? 'owner-text' : 'excluded',
    scope: allowed ? scope : null, content: allowed ? (row.memory_text ?? row.content) : '',
  };
}
