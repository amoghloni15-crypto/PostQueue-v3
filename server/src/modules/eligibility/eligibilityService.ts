import { SqliteDatabase } from '../../db/sqliteCompat';
import { AccountService } from '../accounts/accountService';

export type OutboundActionKind =
  | 'private_reply'
  | 'direct_message'
  | 'public_comment_reply';

export interface EligibilityCheckInput {
  accountId: number;
  kind: OutboundActionKind;
  senderType: 'automation' | 'human';
  contactId?: number | null;
  commentId?: string | null;
  commentCreatedAtIso?: string | null;
  isLiveComment?: boolean;
  idempotencyKey?: string | null;
  allowHumanAgentTag?: boolean;
}

export interface EligibilityDecision {
  allowed: boolean;
  reasonCode:
    | 'OK'
    | 'OK_HUMAN_AGENT'
    | 'ACCOUNT_INACTIVE'
    | 'ACCOUNT_DISCONNECTED'
    | 'AUTOMATIONS_PAUSED'
    | 'MISSING_TOKEN'
    | 'CONTACT_OPTED_OUT'
    | 'HUMAN_TAKEOVER_ACTIVE'
    | 'DUPLICATE_IDEMPOTENCY'
    | 'PRIVATE_REPLY_ALREADY_SENT'
    | 'PRIVATE_REPLY_WINDOW_EXPIRED'
    | 'MESSAGING_WINDOW_CLOSED'
    | 'MISSING_COMMENT_ID';
  reason: string;
  useHumanAgentTag?: boolean;
}

export class EligibilityService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly accounts: AccountService
  ) {}

  checkOutbound(input: EligibilityCheckInput): EligibilityDecision {
    // 1. Idempotency check (prevents duplicate sends on webhook retry / restart)
    if (input.idempotencyKey) {
      const priorMsg = this.db
        .prepare(
          "SELECT id FROM messages WHERE idempotency_key = ? AND status IN ('accepted','uncertain') LIMIT 1"
        )
        .get(input.idempotencyKey);
      if (priorMsg) {
        return {
          allowed: false,
          reasonCode: 'DUPLICATE_IDEMPOTENCY',
          reason: 'Action already executed or uncertain with same idempotency key',
        };
      }
      const priorAction = this.db
        .prepare(
          "SELECT id FROM automation_actions WHERE idempotency_key = ? AND status IN ('executed','uncertain') LIMIT 1"
        )
        .get(input.idempotencyKey);
      if (priorAction) {
        return {
          allowed: false,
          reasonCode: 'DUPLICATE_IDEMPOTENCY',
          reason: 'Automation action already executed with same idempotency key',
        };
      }
    }

    // 2. Account status & token verification
    const account = this.accounts.getRawAccount(input.accountId);
    if (!account || !account.is_active) {
      return {
        allowed: false,
        reasonCode: 'ACCOUNT_INACTIVE',
        reason: 'Instagram account is inactive or missing',
      };
    }
    if (account.connection_status !== 'connected') {
      return {
        allowed: false,
        reasonCode: 'ACCOUNT_DISCONNECTED',
        reason: `Account connection status is ${account.connection_status} — reconnect Instagram`,
      };
    }
    if (input.senderType === 'automation' && account.automations_paused) {
      return {
        allowed: false,
        reasonCode: 'AUTOMATIONS_PAUSED',
        reason: 'Automations are paused on this Instagram account',
      };
    }
    const token = this.accounts.getDecryptedToken(input.accountId);
    if (!token) {
      return {
        allowed: false,
        reasonCode: 'MISSING_TOKEN',
        reason: 'No valid decrypted Instagram token available',
      };
    }

    // 3. Contact-level checks (opt-out & human takeover)
    let contactRow:
      | {
          id: number;
          opted_out: number;
          automation_paused: number;
          messaging_window_expires_at: string | null;
        }
      | undefined;

    if (input.contactId) {
      contactRow = this.db
        .prepare(
          `SELECT id, opted_out, automation_paused, messaging_window_expires_at
           FROM contacts WHERE id = ? AND account_id = ?`
        )
        .get(input.contactId, input.accountId) as typeof contactRow;

      if (contactRow) {
        if (input.senderType === 'automation' && contactRow.opted_out) {
          return {
            allowed: false,
            reasonCode: 'CONTACT_OPTED_OUT',
            reason: 'Customer has opted out (STOP) — automated marketing messages suppressed',
          };
        }
        if (input.senderType === 'automation' && contactRow.automation_paused) {
          return {
            allowed: false,
            reasonCode: 'HUMAN_TAKEOVER_ACTIVE',
            reason: 'Automation is paused for this contact (human takeover)',
          };
        }
        if (input.senderType === 'automation') {
          const conv = this.db
            .prepare(
              'SELECT human_takeover, automation_paused FROM conversations WHERE contact_id = ? AND account_id = ?'
            )
            .get(contactRow.id, input.accountId) as
            | { human_takeover: number; automation_paused: number }
            | undefined;
          if (conv && (conv.human_takeover || conv.automation_paused)) {
            return {
              allowed: false,
              reasonCode: 'HUMAN_TAKEOVER_ACTIVE',
              reason: 'Conversation is in human takeover mode',
            };
          }
        }
      }
    }

    // 4. Kind-specific Instagram platform rules
    if (input.kind === 'public_comment_reply') {
      if (!input.commentId) {
        return {
          allowed: false,
          reasonCode: 'MISSING_COMMENT_ID',
          reason: 'Comment ID is required for public comment reply',
        };
      }
      return { allowed: true, reasonCode: 'OK', reason: 'Eligible for public comment reply' };
    }

    if (input.kind === 'private_reply') {
      if (!input.commentId) {
        return {
          allowed: false,
          reasonCode: 'MISSING_COMMENT_ID',
          reason: 'Comment ID is required for private reply',
        };
      }
      // Enforce strict 1-private-reply-per-comment limit
      const alreadyReplied = this.db
        .prepare(
          `SELECT id FROM automation_actions
           WHERE account_id = ? AND action_type = 'private_reply'
             AND status = 'executed'
             AND json_extract(payload_json, '$.commentId') = ?
           LIMIT 1`
        )
        .get(input.accountId, input.commentId);

      if (alreadyReplied) {
        return {
          allowed: false,
          reasonCode: 'PRIVATE_REPLY_ALREADY_SENT',
          reason: 'Instagram permits only one private reply per comment',
        };
      }

      // Enforce 7-day private reply window (or live-only)
      if (input.commentCreatedAtIso) {
        const ageMs = Date.now() - new Date(input.commentCreatedAtIso).getTime();
        const sevenDaysMs = 7 * 86_400_000;
        if (ageMs > sevenDaysMs) {
          return {
            allowed: false,
            reasonCode: 'PRIVATE_REPLY_WINDOW_EXPIRED',
            reason: 'Comment is older than Instagram 7-day private reply window',
          };
        }
      }

      return { allowed: true, reasonCode: 'OK', reason: 'Eligible for comment private reply' };
    }

    // 5. Standard DM requires an open 24-hour messaging window (unless human agent within 7 days)
    const nowMs = Date.now();
    const winIso = contactRow?.messaging_window_expires_at;
    if (winIso) {
      const winMs = new Date(winIso).getTime();
      if (winMs > nowMs) {
        return { allowed: true, reasonCode: 'OK', reason: 'Inside 24-hour customer messaging window' };
      }
      // Check 7-day HUMAN_AGENT fallback for manual human replies only
      if (
        input.senderType === 'human' &&
        input.allowHumanAgentTag &&
        nowMs - (winMs - 24 * 3_600_000) <= 7 * 86_400_000
      ) {
        return {
          allowed: true,
          reasonCode: 'OK_HUMAN_AGENT',
          reason: 'Eligible via 7-day HUMAN_AGENT manual reply tag',
          useHumanAgentTag: true,
        };
      }
    }

    return {
      allowed: false,
      reasonCode: 'MESSAGING_WINDOW_CLOSED',
      reason:
        '24-hour Instagram messaging window is closed or customer has not yet replied/interacted in DM',
    };
  }
}
