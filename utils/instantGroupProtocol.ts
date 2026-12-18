export const INSTANT_GROUP_PROTOCOL_V1 = 1;
export const INSTANT_GROUP_TASK_KIND = 'instant-group';

export type InstantGroupMode = 'director' | 'roundRobin';

export interface InstantGroupCapability {
  protocolMin: number;
  protocolMax: number;
  supportedModes: readonly InstantGroupMode[];
  workerBuild: string;
  backgroundReady: boolean;
}

/** Existing native outbox id for one group round, shared with App replay. */
export const instantGroupResultId = (deployment: string, groupId: string, roundId: string) =>
  `instant-group:v1:${JSON.stringify([deployment, groupId, roundId])}`;

/** Exact anchor serialization on both sides, without including text in the result. */
export const instantGroupAnchorMaterial = (
  id: number, time: number, role: 'user' | 'assistant', charId: string | null, text: string,
) => JSON.stringify([id, time, role, role === 'user' ? null : charId, text]);
