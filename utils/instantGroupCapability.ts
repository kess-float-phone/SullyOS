import { INSTANT_GROUP_PROTOCOL_V1, type InstantGroupCapability, type InstantGroupMode } from './instantGroupProtocol';

const CACHE_MS = 5 * 60_000;

export interface InstantGroupSupport {
  capability: InstantGroupCapability;
  protocolVersion: typeof INSTANT_GROUP_PROTOCOL_V1 | null;
}

function parseSupport(status: number, body: unknown): InstantGroupSupport | null {
  const report = body as { success?: unknown; data?: {
    ok?: unknown; instantTick?: unknown; instantBackground?: unknown; workerVersion?: unknown;
    instantGroup?: Partial<InstantGroupCapability>;
  } } | undefined;
  const data = report?.data;
  const group = data?.instantGroup;
  if (status !== 200 || report?.success !== true || !data || !group) return null;

  const { protocolMin, protocolMax, workerBuild, backgroundReady, supportedModes } = group;
  if (typeof protocolMin !== 'number' || typeof protocolMax !== 'number'
    || !Number.isSafeInteger(protocolMin) || protocolMin < 1 || !Number.isSafeInteger(protocolMax)
    || protocolMax < protocolMin || typeof workerBuild !== 'string' || !workerBuild.trim()
    || workerBuild !== data.workerVersion || typeof backgroundReady !== 'boolean'
    || !Array.isArray(supportedModes) || !supportedModes.every(mode => mode === 'director' || mode === 'roundRobin')) return null;

  const modes: InstantGroupMode[] = [...new Set<InstantGroupMode>(supportedModes)];
  const version = INSTANT_GROUP_PROTOCOL_V1;
  const ready = backgroundReady && data.ok === true && data.instantTick === true
    && data.instantBackground === true && modes.length > 0 && protocolMin <= version && version <= protocolMax;
  return Object.freeze({
    capability: Object.freeze({ protocolMin, protocolMax, workerBuild,
      supportedModes: Object.freeze(modes), backgroundReady: ready }),
    protocolVersion: ready ? version : null,
  });
}

type Observation = { support: InstantGroupSupport | null; checkedAt: number; monotonicStart: number };
type Connection = { key: string; started: number; observed: number; latest?: Observation };

export class InstantGroupCapabilityCache {
  private connection?: Connection;

  select(key: string | null): Connection | undefined {
    if (this.connection?.key !== key) {
      this.connection = key === null ? undefined : { key, started: 0, observed: 0 };
    }
    return this.connection;
  }

  reset(): void {
    this.connection = undefined;
  }

  read(connection: Connection): InstantGroupSupport | null | undefined {
    const latest = connection.latest;
    if (this.connection !== connection || !latest) return undefined;
    const age = Date.now() - latest.checkedAt;
    return age >= 0 && age < CACHE_MS && performance.now() - latest.monotonicStart < CACHE_MS
      ? latest.support : undefined;
  }

  observe(key: string | null): ((status: number, body?: unknown) => void) | undefined {
    const connection = this.connection;
    if (!connection || connection.key !== key) return undefined;
    const order = ++connection.started;
    const checkedAt = Date.now();
    const monotonicStart = performance.now();
    return (status, body) => {
      if (this.connection !== connection || order < connection.observed) return;
      connection.observed = order;
      connection.latest = { support: parseSupport(status, body), checkedAt, monotonicStart };
    };
  }
}
