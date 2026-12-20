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

/**
 * Formats audit log remarks with the action prefixed at the front.
 */
export function formatAuditRemarks(
  action: string,
  remarks?: string | null,
  fallback?: string,
): string {
  const text = remarks?.trim() || fallback?.trim() || '';
  if (!text) return action;
  return text.startsWith(`${action}:`) ? text : `${action}: ${text}`;
}
