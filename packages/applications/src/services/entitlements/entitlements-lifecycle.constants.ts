/**
 * (Q10 downgrade) — lifecycle-action constants.
 *
 * The downgrade action is an explicit super-admin trigger — NOT scheduled —
 * that additionally SOFT-DISABLES newest-first overflow resources (reversible
 * status flip, never a delete), gated behind the enforcement kill-switch.
 *
 * TASK-1167 removed the Q4 trial-expiry job (its cron, its
 * `entitlements.trial-expiry.*` settings and its `entitlements.trial-expired`
 * event) with the TRIAL plan.
 */

/**
 * Domain event emitted when an explicit downgrade action soft-disables
 * newest-first overflow resources (Q10). Carries the disabled ids per
 * capability so the audit trail records exactly what was reclaimed.
 */
export const ENTITLEMENTS_DOWNGRADE_APPLIED_EVENT = 'entitlements.downgrade-applied';
