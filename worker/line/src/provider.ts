/** Sealed, opt-in provider routing for the existing LINE generation pipeline. */
export type LineProvider = { baseUrl: string; apiKey: string; model: string };
type Binding = { LINE_PROVIDER_ENCRYPTION_KEY?: string; LINE_PROVIDER_ALLOWED_ORIGINS?: string };
type SqlStatement = { bind(...args: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<{meta?:{changes?:number}}> } };
type Sql = { prepare(sql: string): SqlStatement };
type ProviderEnv = Binding & { DB: Sql };

export class LineProviderError extends Error {
  constructor(readonly code: 'bad-config' | 'not-allowed' | 'key-unavailable' | 'stored-config-unavailable' | 'upstream-failed') {
    super('LINE provider: ' + code);
    this.name = 'LineProviderError';
  }
}

function checkedUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new LineProviderError('bad-config'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !host.includes('.') || /^\d/.test(host) && /^[\d.]+$/.test(host)
    || /(?:^|\.)(?:localhost|local|internal|test|invalid|onion)$/.test(host) || host.endsWith('.')) {
    throw new LineProviderError('bad-config');
  }
  return url;
}

export function validateLineProvider(value: unknown, env: Binding): LineProvider {
  if (!value || typeof value !== 'object') throw new LineProviderError('bad-config');
  const { baseUrl, apiKey, model } = value as Partial<LineProvider>;
  if (typeof baseUrl !== 'string' || baseUrl.length > 512 || typeof model !== 'string'
    || !model.trim() || model.length > 256 || /[\u0000-\u001f\u007f]/u.test(model)
    || typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 4096
    || /[\u0000-\u001f\u007f]/u.test(apiKey)) throw new LineProviderError('bad-config');
  const url = checkedUrl(baseUrl.trim());
  const allowed = (env.LINE_PROVIDER_ALLOWED_ORIGINS ?? '').split(',').map(item => item.trim()).flatMap(item => {
    try {
      const origin = checkedUrl(item);
      return origin.pathname === '/' ? [origin.origin] : [];
    } catch { return []; }
  });
  if (!allowed.includes(url.origin)) throw new LineProviderError('not-allowed');
  return { baseUrl: url.href.replace(/\/+$/, ''), apiKey: apiKey.trim(), model: model.trim() };
}

function base64(data: Uint8Array) {
  return btoa(Array.from(data, value => String.fromCharCode(value)).join(''));
}
function unbase64(data: string){
  return Uint8Array.from(atob(data), value => value.charCodeAt(0));
}
async function keyFor(env: Binding): Promise<CryptoKey> {
  try {
    const raw = unbase64(env.LINE_PROVIDER_ENCRYPTION_KEY?.trim() ?? '');
    if (raw.length !== 32) throw new Error();
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch { throw new LineProviderError('key-unavailable'); }
}
const aad = (charId: string) => new TextEncoder().encode(JSON.stringify(['sully-line-provider', 1, charId]));
const createTable = 'CREATE TABLE IF NOT EXISTS line_provider_sealed_v1 (character_id TEXT PRIMARY KEY, sealed TEXT NOT NULL)';
async function table(env: ProviderEnv) { await env.DB.prepare(createTable).bind().run(); }

export async function ensureProviderBindingPolicy(env: ProviderEnv): Promise<void> {
  await table(env);
  // SQLite clears the vault in the same statement that changes the authenticated binding.
  await env.DB.prepare(`CREATE TRIGGER IF NOT EXISTS line_provider_binding_reset_v1
    AFTER UPDATE OF character_id ON line_bot_config
    WHEN OLD.character_id IS NOT NEW.character_id
    BEGIN DELETE FROM line_provider_sealed_v1; END`).bind().run();
}

export async function writeLineProvider(env: ProviderEnv, charId: string, provider: LineProvider | null,
  requireBoundCharacter = false): Promise<boolean> {
  await table(env);
  if (provider === null) {
    await env.DB.prepare('DELETE FROM line_provider_sealed_v1 WHERE character_id = ?').bind(charId).run();
    return true;
  }
  const safe = validateLineProvider(provider, env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(charId) },
    await keyFor(env), new TextEncoder().encode(JSON.stringify(safe)));
  const sealed = 'v1.' + base64(iv) + '.' + base64(new Uint8Array(data));
  const stmt = env.DB.prepare(requireBoundCharacter
    ? `INSERT INTO line_provider_sealed_v1(character_id, sealed)
       SELECT ?, ? WHERE EXISTS(SELECT 1 FROM line_bot_config WHERE id='default' AND character_id=?)
       ON CONFLICT(character_id) DO UPDATE SET sealed=excluded.sealed`
    : 'INSERT INTO line_provider_sealed_v1(character_id, sealed) VALUES (?, ?) ON CONFLICT(character_id) DO UPDATE SET sealed=excluded.sealed');
  const result = await stmt.bind(...(requireBoundCharacter ? [charId,sealed,charId] : [charId,sealed])).run();
  return !requireBoundCharacter || (result.meta?.changes ?? 0) > 0;
}

export async function readLineProvider(env: ProviderEnv, charId: string): Promise<LineProvider | null> {
  await table(env);
  const value = await env.DB.prepare('SELECT sealed FROM line_provider_sealed_v1 WHERE character_id = ?').bind(charId).first<{ sealed: string }>();
  if (!value) return null;
  try {
    const pieces = value.sealed.split('.');
    if (pieces.length !== 3 || pieces[0] !== 'v1') throw new Error();
    const data = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unbase64(pieces[1]), additionalData: aad(charId) }, await keyFor(env), unbase64(pieces[2]));
    return validateLineProvider(JSON.parse(new TextDecoder().decode(data)), env);
  } catch (error) {
    if (error instanceof LineProviderError) throw error;
    throw new LineProviderError('stored-config-unavailable');
  }
}
