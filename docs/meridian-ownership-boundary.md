# MERIDIAN ownership boundary (proposed)

COVERT PULSE is the first contractor-specific commercial proving ground for MERIDIAN. This document is a review gate, not evidence that a MERIDIAN API or implementation exists.

## Ownership

- MERIDIAN: reusable commercial enquiry lifecycle, follow-up scheduling and execution, referral infrastructure, commercial measurement.
- ACQUIRA: acquisition, outreach, qualification and conversion capabilities.
- COVERT PULSE: contractor onboarding, cleaning-specific workflow configuration, product presentation and tenant-scoped integration.
- PREMA LATTICE: shared identity, tenant isolation, database and governance infrastructure.
- GENSHI: governed agent orchestration.

## Existing provisional implementation

| Component | Disposition |
| --- | --- |
| `apps/platform/src/domain/enquiries.mjs` | Review against MERIDIAN before assigning canonical ownership; retain tenant and authorization guarantees. |
| `apps/platform/src/domain/follow-up-queue.mjs` | Candidate reusable scheduling projection; do not connect to messaging or expand as a separate engine. |
| PostgreSQL tenant and audit boundaries | Preserve and reconcile with PREMA contracts before any extraction. |

## Integration gate

Before replacing or extracting existing code:

1. Identify the canonical MERIDIAN repository and supported contracts.
2. Verify tenant identity, authorization, idempotency, concurrency and audit semantics.
3. Define failure handling and contractor-specific configuration ownership.
4. Add contract tests and migration/rollback evidence.
5. Obtain approval for any cross-repository migration, merge or production deployment.

Until these gates are satisfied, retain the existing code as provisional and do not claim canonical ownership or operational integration.
