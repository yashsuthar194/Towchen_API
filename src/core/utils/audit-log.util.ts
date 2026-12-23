export const AUDIT_ACTION_REMARK_LABELS: Record<string, string> = {
  Submit: 'Submitted',
  Resolve: 'Resolved',
  Approve: 'Approved',
  Verify: 'Verified',
  Finalize: 'Finalized',
  Reject: 'Rejected',
  SendBack: 'Sent Back',
};

function buildAuditTitle(
  prefix: 'Dispute' | 'Consent',
  action: string,
  step?: string | null,
): string {
  const actionLabel = AUDIT_ACTION_REMARK_LABELS[action] ?? action;
  return step ? `${prefix} ${step} ${actionLabel}` : `${prefix} ${actionLabel}`;
}

export function getDisputeAuditTitle(
  action: string,
  step?: string | null,
): string {
  return buildAuditTitle('Dispute', action, step);
}

export function getConsentAuditTitle(
  action: string,
  step?: string | null,
): string {
  return buildAuditTitle('Consent', action, step);
}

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
