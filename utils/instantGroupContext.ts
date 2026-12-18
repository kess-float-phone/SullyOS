import { INSTANT_GROUP_PROTOCOL_V1 } from './instantGroupProtocol';

// This is only the source projection; no network, provider, or generation paths.
// Do not pack rendered prompts: the native foreground prompt includes private
// chat and memory explicitly, and those are not part of this transport.
export const INSTANT_GROUP_CONTEXT_MAX_BYTES = 64 * 1024;
export const INSTANT_GROUP_CONTEXT_MAX_HISTORY = 120;
const MAX_MEMBERS = 32;
const UTF8 = new TextEncoder();

type Scope = { deployment: string; owner: string; groupId: string; baseVersion: string };
type Mode = 'director' | 'round_robin';
type Member = { id: string; name: string };
type Line = { id: number; time: number; role: 'user' | 'assistant'; charId: string | null; text: string };
type Context = {
  v: typeof INSTANT_GROUP_PROTOCOL_V1;
  scope: Scope;
  mode: Mode;
  groupName: string;
  members: Member[];
  lines: Line[];
};
type Source = {
  scope: Scope; // Captured from the authenticated workspace and committed directory revision.
  group: { id: string; name: string; archivedThroughMessageId?: number };
  mode: Mode;
  historyLimit: number; // Native group context setting, not a new preference.
  members: readonly Member[]; // Already selected in native roster order.
  messages: readonly {
    groupId?: string; id: number; timestamp: number; role: string; charId?: string;
    type?: string; content: unknown;
  }[]; // Must come from the one group DB query, not a mixed timeline.
};
type Refused = { code: 'invalid' | 'scope_mismatch' | 'unsupported' | 'too_large' };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const bounded = (v: unknown, n: number): v is string => typeof v === 'string' && v.length <= n && !!v.trim();
const natural = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const SCOPE_KEYS = ['deployment', 'owner', 'groupId', 'baseVersion'] as const;

function validateContext(v: unknown, scope: Scope): { code: 'accepted'; context: Context } | Refused {
  if (!exact(v, ['v', 'scope', 'mode', 'groupName', 'members', 'lines']) || v.v !== INSTANT_GROUP_PROTOCOL_V1
    || !exact(v.scope, [...SCOPE_KEYS]) || !SCOPE_KEYS.every(k => bounded(scope[k], 128))
    || (v.mode !== 'director' && v.mode !== 'round_robin') || !bounded(v.groupName, 256)) {
    return { code: 'invalid' };
  }
  const receivedScope = v.scope;
  if (!SCOPE_KEYS.every(k => receivedScope[k] === scope[k])) return { code: 'scope_mismatch' };
  if (!Array.isArray(v.members) || !v.members.length || v.members.length > MAX_MEMBERS
    || !Array.isArray(v.lines) || !v.lines.length || v.lines.length > INSTANT_GROUP_CONTEXT_MAX_HISTORY) return { code: 'unsupported' };
  const ids = new Set<string>();
  for (const m of v.members) {
    if (!exact(m, ['id', 'name']) || !bounded(m.id, 128) || !bounded(m.name, 128) || ids.has(m.id)) {
      return { code: 'invalid' };
    }
    ids.add(m.id);
  }
  let prev = 0;
  for (const line of v.lines) {
    if (!exact(line, ['id', 'time', 'role', 'charId', 'text']) || !natural(line.id) || line.id <= prev
      || !natural(line.time) || !bounded(line.text, 8192)
      || (line.role === 'user' ? line.charId !== null
        : line.role !== 'assistant' || typeof line.charId !== 'string' || !ids.has(line.charId))) {
      return { code: 'invalid' };
    }
    prev = line.id;
  }
  return { code: 'accepted', context: v as unknown as Context };
}

export function packInstantGroupContext(source: Source, scope: Scope): { code: 'packed'; packed: string } | Refused {
  if (source.group.id !== scope.groupId || !SCOPE_KEYS.every(k => source.scope[k] === scope[k])
    || source.messages.some(m => m.groupId !== scope.groupId)) return { code: 'scope_mismatch' };
  const archived = source.group.archivedThroughMessageId ?? 0;
  if (!natural(archived) || !natural(source.historyLimit) || source.historyLimit === 0
    || source.messages.some(m => !natural(m.id))) return { code: 'invalid' };
  // Same archive-watermark and tail semantics as selectGroupTurnHistory.
  // Refuse unsupported live messages instead of skipping part of the round.
  const live = source.messages.filter(m => m.id > archived).slice(-source.historyLimit);
  if (live.length > INSTANT_GROUP_CONTEXT_MAX_HISTORY) return { code: 'too_large' };
  if (live.some(m => (m.type !== undefined && m.type !== 'text') || typeof m.content !== 'string')) {
    return { code: 'unsupported' };
  }
  const result = validateContext({
    v: INSTANT_GROUP_PROTOCOL_V1,
    scope: { deployment: scope.deployment, owner: scope.owner, groupId: scope.groupId, baseVersion: scope.baseVersion },
    mode: source.mode, groupName: source.group.name,
    members: source.members.map(m => ({ id: m.id, name: m.name })),
    lines: live.map(m => ({ id: m.id, time: m.timestamp, role: m.role, charId: m.role === 'user' ? null : m.charId, text: m.content })),
  }, scope);
  if (result.code !== 'accepted') return result;
  const packed = JSON.stringify(result.context);
  return UTF8.encode(packed).byteLength > INSTANT_GROUP_CONTEXT_MAX_BYTES ? { code: 'too_large' } : { code: 'packed', packed };
}

// Call only after lease check and authenticated scope-bound decryption.
export function unpackInstantGroupContext(packed: string, scope: Scope): ReturnType<typeof validateContext> {
  if (typeof packed !== 'string') return { code: 'invalid' };
  if (packed.length > INSTANT_GROUP_CONTEXT_MAX_BYTES || UTF8.encode(packed).byteLength > INSTANT_GROUP_CONTEXT_MAX_BYTES) {
    return { code: 'too_large' };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(packed); } catch { return { code: 'invalid' }; }
  return validateContext(parsed, scope);
}
