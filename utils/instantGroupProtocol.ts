export const INSTANT_GROUP_PROTOCOL_V1 = 1;

export type InstantGroupMode = 'director' | 'roundRobin';

export interface InstantGroupCapability {
  protocolMin: number;
  protocolMax: number;
  supportedModes: readonly InstantGroupMode[];
  workerBuild: string;
  backgroundReady: boolean;
}
