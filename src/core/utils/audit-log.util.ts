import { ConsentAction, DisputeAction } from '@prisma/client';

export const DISPUTE_ACTION_TITLES: Record<DisputeAction, string> = {
  [DisputeAction.Submit]: 'Dispute Submitted',
  [DisputeAction.Resolve]: 'Dispute Resolved',
  [DisputeAction.Verify]: 'Dispute Verified',
  [DisputeAction.Finalize]: 'Dispute Finalized',
  [DisputeAction.Reject]: 'Dispute Rejected',
  [DisputeAction.SendBack]: 'Returned to Resolver',
};

export const CONSENT_ACTION_TITLES: Record<ConsentAction, string> = {
  [ConsentAction.Submit]: 'Consent Submitted',
  [ConsentAction.Approve]: 'Consent Approved',
  [ConsentAction.Verify]: 'Consent Verified',
  [ConsentAction.Finalize]: 'Consent Finalized',
  [ConsentAction.Reject]: 'Consent Rejected',
};

export const AUDIT_ACTION_REMARK_LABELS: Record<string, string> = {
  Submit: 'Submitted',
  Resolve: 'Resolved',
  Approve: 'Approved',
  Verify: 'Verified',
  Finalize: 'Finalized',
  Reject: 'Rejected',
  SendBack: 'Sent Back',
};

/**
 * Formats audit log remarks with the past-tense action label prefixed at the front.
 */
export function formatAuditRemarks(
  action: string,
  remarks?: string | null,
  fallback?: string,
): string {
  const label = AUDIT_ACTION_REMARK_LABELS[action] ?? action;
  const text = remarks?.trim() || fallback?.trim() || '';
  if (!text) return label;
  return text.startsWith(`${label}:`) ? text : `${label}: ${text}`;
}
