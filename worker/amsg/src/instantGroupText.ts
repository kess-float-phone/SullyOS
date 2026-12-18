import { parseDirectorActions, stripSkipMarker, type DirectorAction } from '../../../utils/groupChat/parse';

type Member = { id: string; name: string };
type TextTurn = { mode: 'director'; members: readonly Member[] }
  | { mode: 'round_robin'; speaker: Member };

type TextResult = { code: 'text'; actions: DirectorAction[] }
  | { code: 'skip' | 'unsupported' | 'invalid' };

// Gated Worker adapter only. Never hand these results to the foreground
// dispatcher: that dispatcher deliberately supports side effects.
const NON_TEXT = /\[\[|\[\s*\/?\s*html\b|\[\s*(?:quote|引用)\s*[:：]|!\[[^\]\r\n]*\]\s*(?:\(|\[)|<\s*\/?\s*[a-z][\w:-]*(?=[\s/>])|data:image\//iu;
const MAX_TEXT = 64 * 1024;
const MAX_ACTIONS = 128;
export const isInstantGroupPlainText = (text: unknown): text is string =>
  typeof text === 'string' && text.length <= MAX_TEXT && !!text.trim() && !NON_TEXT.test(text.normalize('NFKC'));
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

// Check the original model message *before* the native parser can drop fields
// or recover only part of an output; also check normalized/JSON-decoded text.
export function prepareInstantGroupText(turn: TextTurn, message: unknown): TextResult {
  if (!record(message)) return { code: 'invalid' };
  if (Object.keys(message).some(key => !['role', 'content', 'reasoning', 'reasoning_content'].includes(key))) {
    return { code: 'unsupported' };
  }
  if (message.role !== undefined && message.role !== 'assistant') return { code: 'invalid' };
  if (typeof message.content !== 'string' || message.content.length > MAX_TEXT) return { code: 'invalid' };

  const raw = message.content
    .replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:think|thinking|thought)>[\s\S]*$/gi, '');
  const withoutSkip = raw.replace(/\[\[\s*SKIP\s*\]\]/gi, '');
  if (NON_TEXT.test(withoutSkip.normalize('NFKC'))) return { code: 'unsupported' };

  if (turn.mode === 'round_robin') {
    const next = stripSkipMarker(raw, turn.speaker.name);
    if (next.skipped) return { code: 'skip' };
    if (/^\s*(?:\{|\[\s*[{"\[])/u.test(next.content)) return { code: 'unsupported' };
    return { code: 'text', actions: [{ charId: turn.speaker.id, content: next.content }] };
  }

  // Named dialogue is a native fallback. Structured replies are not recovered
  // here from partially malformed JSON: recovery can silently lose actions.
  const source = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim();
  if (/^(?:\[\s*(?:\{|\]|")|\{)/u.test(source)) {
    let rows: unknown;
    try { rows = JSON.parse(source); } catch { return { code: 'invalid' }; }
    if (!Array.isArray(rows) || rows.length > MAX_ACTIONS) return { code: 'invalid' };
    for (const row of rows) {
      if (!record(row) || Object.keys(row).some(key => key !== 'charId' && key !== 'content')) return { code: 'unsupported' };
      if (typeof row.charId !== 'string' || typeof row.content !== 'string') return { code: 'unsupported' };
      if (NON_TEXT.test(row.content.normalize('NFKC'))) return { code: 'unsupported' };
    }
  } else if (/"charId"\s*:/.test(source)) {
    return { code: 'invalid' };
  }

  const parsed = parseDirectorActions(raw, turn.members);
  if (parsed.length > MAX_ACTIONS || parsed.some(a => NON_TEXT.test(a.content.normalize('NFKC')))) {
    return { code: 'unsupported' };
  }
  const ids = new Set(turn.members.map(member => member.id));
  const actions = parsed.filter(a => ids.has(a.charId));
  if (actions.length) return { code: 'text', actions };
  return !source || source === '[]' ? { code: 'skip' } : { code: 'invalid' };
}
