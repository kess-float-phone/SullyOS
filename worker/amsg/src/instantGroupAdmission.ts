import { decryptPayload, deriveUserEncryptionKey, encryptPayload } from '@rei-standard/amsg-server/cloudflare';
import { INSTANT_GROUP_PROTOCOL_V1 } from '../../../utils/instantGroupProtocol';

const TICKET_MS = 10 * 60_000;
const ROUND_MS = 30 * 60_000;
const TERMINAL_RECEIPT_MS = 7 * 24 * 60 * 60_000;

interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
}

interface AdmissionDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}

// Only the isolated harness initializes this schema. An authoritative group directory and
// the transaction that attaches input and schedules work belong to the next slice.
export const INSTANT_GROUP_ADMISSION_SCHEMA = `
  CREATE TABLE sully_instant_groups (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL,
    base_version TEXT NOT NULL, group_seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (deployment_id, owner_id, group_id)
  );
  CREATE TABLE sully_instant_group_receipts (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL, round_id TEXT NOT NULL,
    digest TEXT NOT NULL, group_seq INTEGER NOT NULL, accepted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    cancelled_at INTEGER, lease_generation INTEGER NOT NULL DEFAULT 0, lease_until INTEGER,
    PRIMARY KEY (deployment_id, owner_id, group_id, round_id),
    UNIQUE (deployment_id, owner_id, group_id, group_seq)
  );
  CREATE TABLE sully_instant_group_pre_cancels (
    deployment_id TEXT NOT NULL, owner_id TEXT NOT NULL, group_id TEXT NOT NULL, round_id TEXT NOT NULL,
    digest TEXT NOT NULL, cancelled_at INTEGER NOT NULL,
    PRIMARY KEY (deployment_id, owner_id, group_id, round_id)
  );
  CREATE INDEX sully_instant_group_expiry ON sully_instant_group_receipts(deployment_id, owner_id, group_id, expires_at);
  CREATE TRIGGER sully_instant_group_advance_seq AFTER INSERT ON sully_instant_group_receipts
  BEGIN
    UPDATE sully_instant_groups SET group_seq = NEW.group_seq
    WHERE deployment_id = NEW.deployment_id AND owner_id = NEW.owner_id AND group_id = NEW.group_id;
  END;
`;

export interface GroupRoundRequest {
  protocolVersion: number;
  groupId: string;
  roundId: string;
  digest: string;
  baseVersion: string;
}

type Ticket = Awaited<ReturnType<typeof encryptPayload>>;

type Rejection = 'unsupported_protocol' | 'invalid_round' | 'invalid_ticket' | 'group_not_found'
  | 'stale_group_base' | 'round_id_conflict' | 'gone';

type Admission = { code: Rejection | 'cancelled' } | { code: 'group_busy'; groupSeq: number } | {
  code: 'accepted'; replay: boolean; receipt: {
    roundId: string; groupSeq: number; status: 'accepted' | 'cancelled' | 'expired'; acceptedAt: number; expiresAt: number;
  };
};

interface ReceiptRow {
  digest: string;
  group_seq: number;
  accepted_at: number;
  expires_at: number;
  cancelled_at: number | null;
}

const validRound = ({ groupId, roundId, digest, baseVersion }: GroupRoundRequest): boolean =>
  typeof groupId === 'string' && groupId.length > 0 && groupId.length <= 128
  && typeof roundId === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(roundId)
  && typeof digest === 'string' && /^[\da-f]{64}$/.test(digest)
  && typeof baseVersion === 'string' && baseVersion.length > 0 && baseVersion.length <= 128;

/** Metadata-only admission, with an already authenticated AMSg owner. No production POST calls this yet. */
export function createInstantGroupAdmission(db: AdmissionDb, options: {
  deployment: string;
  masterKey: string;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const { deployment } = options;
  // Use a server-only purpose and deployment context, distinct from the AMSg client key.
  const ticketKey = (owner: string) => deriveUserEncryptionKey(
    JSON.stringify(['sully:instant-group:ticket:v1', deployment, owner]), options.masterKey,
  );

  const scope = (owner: string, groupId: string, roundId: string) => [deployment, owner, groupId, roundId];
  const whereScope = 'deployment_id = ? AND owner_id = ? AND group_id = ? AND round_id = ?';

  async function readTicket(owner: string, round: GroupRoundRequest, ticket: Ticket) {
    try {
      const claims: GroupRoundRequest & { owner: string; expiresAt: number } = await decryptPayload(ticket, await ticketKey(owner));
      return claims?.owner === owner && claims.groupId === round.groupId && claims.roundId === round.roundId
        && claims.digest === round.digest && claims.baseVersion === round.baseVersion
        && claims.protocolVersion === round.protocolVersion && Number.isSafeInteger(claims.expiresAt) ? claims : null;
    } catch {
      return null;
    }
  }

  // These methods are internal to the isolated lifecycle harness. An authenticated
  // worker adapter must supply the owner; never derive it from the request body.
  return {
    async claimLease(owner: string, groupId: string, roundId: string) {
      const at = now();
      return db.prepare(`UPDATE sully_instant_group_receipts
        SET lease_generation = lease_generation + 1, lease_until = MIN(expires_at, ?)
        WHERE ${whereScope} AND cancelled_at IS NULL AND expires_at > ?
          AND (lease_until IS NULL OR lease_until <= ?)
        RETURNING lease_generation AS generation, lease_until AS expiresAt`)
        .bind(at + 60_000, ...scope(owner, groupId, roundId), at, at)
        .first<{ generation: number; expiresAt: number }>();
    },

    async cancelAccepted(owner: string, groupId: string, roundId: string) {
      const at = now();
      const [change, state] = await db.batch([
        db.prepare(`UPDATE sully_instant_group_receipts
          SET cancelled_at = ?, lease_until = NULL, lease_generation = lease_generation + 1
          WHERE ${whereScope} AND cancelled_at IS NULL AND expires_at > ?
          RETURNING round_id`)
          .bind(at, ...scope(owner, groupId, roundId), at),
        db.prepare(`SELECT cancelled_at, expires_at FROM sully_instant_group_receipts WHERE ${whereScope}`)
          .bind(...scope(owner, groupId, roundId)),
      ]);
      const row = state.results[0] as Pick<ReceiptRow, 'cancelled_at' | 'expires_at'> | undefined;
      if (!row || at >= (row.cancelled_at ?? row.expires_at) + TERMINAL_RECEIPT_MS) return 'gone' as const;
      if (row.cancelled_at !== null) {
        return change.results.length ? 'cancelled' as const : 'already_cancelled' as const;
      }
      return 'expired' as const;
    },

    // One transaction orders a ticket-bound cancel against submit on the same round.
    // A pre-cancel does not allocate a sequence, consume a slot, or store any input.
    async cancelWithTicket(owner: string, round: GroupRoundRequest, ticket: Ticket) {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return 'unsupported_protocol' as const;
      if (!validRound(round)) return 'invalid_round' as const;
      const claims = await readTicket(owner, round, ticket);
      if (!claims) return 'invalid_ticket' as const;
      const at = now();
      const { groupId, roundId, digest } = round;
      const keys = scope(owner, groupId, roundId);
      const [acceptedChange, preChange, accepted, pre] = await db.batch([
        db.prepare(`UPDATE sully_instant_group_receipts
          SET cancelled_at = ?, lease_until = NULL, lease_generation = lease_generation + 1
          WHERE ${whereScope} AND digest = ? AND cancelled_at IS NULL AND expires_at > ?
          RETURNING round_id`).bind(at, ...keys, digest, at),
        db.prepare(`INSERT INTO sully_instant_group_pre_cancels
          (deployment_id, owner_id, group_id, round_id, digest, cancelled_at)
          SELECT deployment_id, owner_id, group_id, ?, ?, ? FROM sully_instant_groups
          WHERE deployment_id = ? AND owner_id = ? AND group_id = ? AND ? < ?
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_receipts WHERE ${whereScope})
          ON CONFLICT DO NOTHING RETURNING round_id`)
          .bind(roundId, digest, at, deployment, owner, groupId, at, claims.expiresAt, ...keys),
        db.prepare(`SELECT digest, cancelled_at, expires_at FROM sully_instant_group_receipts WHERE ${whereScope}`).bind(...keys),
        db.prepare(`SELECT digest, cancelled_at FROM sully_instant_group_pre_cancels WHERE ${whereScope}`).bind(...keys),
      ]);
      const receipt = accepted.results[0] as Pick<ReceiptRow, 'digest' | 'cancelled_at' | 'expires_at'> | undefined;
      const tombstone = pre.results[0] as { digest: string; cancelled_at: number } | undefined;
      if (receipt) {
        if (at >= (receipt.cancelled_at ?? receipt.expires_at) + TERMINAL_RECEIPT_MS) return 'gone' as const;
        if (receipt.digest !== digest) return 'round_id_conflict' as const;
        if (receipt.cancelled_at === null) return 'expired' as const;
        return acceptedChange.results.length ? 'cancelled' as const : 'already_cancelled' as const;
      }
      if (!tombstone || at >= tombstone.cancelled_at + TERMINAL_RECEIPT_MS) return 'gone' as const;
      if (tombstone.digest !== digest) return 'round_id_conflict' as const;
      return preChange.results.length ? 'cancelled' as const : 'already_cancelled' as const;
    },

    async issueTicket(owner: string, round: GroupRoundRequest): Promise<
      { code: Rejection } | { code: 'ticket'; ticket: Ticket; expiresAt: number }
    > {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return { code: 'unsupported_protocol' };
      if (!validRound(round)) return { code: 'invalid_round' };
      const { groupId, roundId, digest, baseVersion, protocolVersion } = round;
      const group = await db.prepare(`SELECT base_version FROM sully_instant_groups
        WHERE deployment_id = ? AND owner_id = ? AND group_id = ?`)
        .bind(deployment, owner, groupId).first<{ base_version: string }>();
      if (!group) return { code: 'group_not_found' };
      if (group.base_version !== baseVersion) return { code: 'stale_group_base' };

      const key = await ticketKey(owner);
      const expiresAt = now() + TICKET_MS;
      const ticket = await encryptPayload({ protocolVersion, owner, groupId, roundId, digest, baseVersion, expiresAt }, key);
      return { code: 'ticket', ticket, expiresAt };
    },

    async submit(owner: string, round: GroupRoundRequest, ticket: Ticket): Promise<Admission> {
      if (round.protocolVersion !== INSTANT_GROUP_PROTOCOL_V1) return { code: 'unsupported_protocol' };
      if (!validRound(round)) return { code: 'invalid_round' };
      const { groupId, roundId, digest, baseVersion, protocolVersion } = round;

      const claims = await readTicket(owner, round, ticket);
      if (!claims) return { code: 'invalid_ticket' };

      const acceptedAt = now();
      // D1 batch runs in a single transaction. The conditional INSERT takes the slot,
      // persists the receipt and advances the group's sequence via the trigger together.
      const [insert, state, pre] = await db.batch([
        db.prepare(`INSERT INTO sully_instant_group_receipts
          (deployment_id, owner_id, group_id, round_id, digest, group_seq, accepted_at, expires_at)
          SELECT deployment_id, owner_id, group_id, ?, ?, group_seq + 1, ?, ? FROM sully_instant_groups AS g
          WHERE deployment_id = ? AND owner_id = ? AND group_id = ? AND base_version = ? AND ? < ?
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_receipts AS r
              WHERE r.deployment_id = g.deployment_id AND r.owner_id = g.owner_id AND r.group_id = g.group_id
                AND (r.round_id = ? OR (r.cancelled_at IS NULL AND r.expires_at > ?)))
            AND NOT EXISTS (SELECT 1 FROM sully_instant_group_pre_cancels WHERE ${whereScope})
          RETURNING round_id`)
          .bind(roundId, digest, acceptedAt, acceptedAt + ROUND_MS, deployment, owner, groupId, baseVersion, acceptedAt,
            claims.expiresAt, roundId, acceptedAt, ...scope(owner, groupId, roundId)),
        db.prepare(`SELECT g.base_version, r.digest, r.group_seq, r.accepted_at, r.expires_at, r.cancelled_at,
            (SELECT group_seq FROM sully_instant_group_receipts
              WHERE deployment_id = g.deployment_id AND owner_id = g.owner_id AND group_id = g.group_id
                AND cancelled_at IS NULL AND expires_at > ?) AS active_seq
          FROM sully_instant_groups AS g LEFT JOIN sully_instant_group_receipts AS r
            ON r.deployment_id = g.deployment_id AND r.owner_id = g.owner_id AND r.group_id = g.group_id AND r.round_id = ?
          WHERE g.deployment_id = ? AND g.owner_id = ? AND g.group_id = ?`)
          .bind(acceptedAt, roundId, deployment, owner, groupId),
        db.prepare(`SELECT digest, cancelled_at FROM sully_instant_group_pre_cancels WHERE ${whereScope}`)
          .bind(...scope(owner, groupId, roundId)),
      ]);
      const tombstone = pre.results[0] as { digest: string; cancelled_at: number } | undefined;
      if (tombstone) {
        if (acceptedAt >= tombstone.cancelled_at + TERMINAL_RECEIPT_MS) return { code: 'gone' };
        return { code: tombstone.digest === digest ? 'cancelled' : 'round_id_conflict' };
      }
      const inserted = insert.results.length > 0;
      const group = state.results[0] as ({ base_version: string; active_seq: number | null } & (
        ReceiptRow | { expires_at: null }
      )) | undefined;
      if (!group) return { code: 'group_not_found' };
      if (group.expires_at !== null) {
        if (acceptedAt >= (group.cancelled_at ?? group.expires_at) + TERMINAL_RECEIPT_MS) return { code: 'gone' };
        if (group.digest !== digest) return { code: 'round_id_conflict' };
        return { code: 'accepted', replay: !inserted, receipt: {
          roundId, groupSeq: group.group_seq, status: group.cancelled_at !== null ? 'cancelled' : acceptedAt < group.expires_at ? 'accepted' : 'expired',
          acceptedAt: group.accepted_at, expiresAt: group.expires_at,
        } };
      }
      if (acceptedAt >= claims.expiresAt) return { code: 'gone' };
      if (group.base_version !== baseVersion) return { code: 'stale_group_base' };
      if (group.active_seq !== null) return { code: 'group_busy', groupSeq: group.active_seq };
      throw new Error('Group admission transaction returned no decision');
    },
  };
}
