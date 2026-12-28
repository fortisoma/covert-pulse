# MERIDIAN GTM integration discovery — COVERT PULSE

- **Status:** Engineering discovery / integration gate; not an approved runtime integration.
- **Date:** 28 December 2026
- **Consumer:** COVERT PULSE platform, draft PR #4
- **Canonical domain owner:** MERIDIAN
- **Shared infrastructure owner:** PREMA LATTICE

## Decision

COVERT PULSE must consume MERIDIAN's canonical commercial contracts. It must not create a parallel CRM, commercial event ledger, tenant identity authority, idempotency store, or guessed command API.

The existing COVERT PULSE `meridian-contract.mjs` and dispatch/authorization seams are provisional only. In particular, their `contact`, `follow_up`, and `quote` actions are not established by the currently discovered MERIDIAN GTM event contract. They must not be represented as live MERIDIAN capabilities or connected to customer-facing routes until a canonical command/consumer contract is approved and verified.

## Source evidence discovered

1. **PREMA LATTICE PR #637 — MERIDIAN GTM canonical commercial event contract**  
   https://github.com/fortisoma/prema-lattice/pull/637  
   Defines a versioned event catalogue and strict envelope validation. The only enabled event schema in this draft is `lead.created`. Its payload uses opaque references (`leadRef`, `accountRef`, `contactRef`, `sourceRef`), controlled service-interest and next-step values, and explicit consent state/evidence. Direct personal contact details and credentials are excluded. The candidate PostgreSQL ledger is tenant/owner scoped, append-only, and derives scope and principal provenance from PREMA's authenticated session context.

2. **PREMA LATTICE PR #643 — MERIDIAN GTM validation and persistence hardening**  
   https://github.com/fortisoma/prema-lattice/pull/643  
   Adds strict calendar validation, own-data-property snapshots, immutable canonical event envelopes, database-level payload/envelope consistency checks and concurrent-writer verification attempts. Its latest recorded Actions run failed before runner allocation; no passing execution evidence is claimed from that run.

3. **PREMA LATTICE PR #642 — MERIDIAN adaptive growth architecture**  
   https://github.com/fortisoma/prema-lattice/pull/642  
   Defines MERIDIAN as the commercial domain owner, ACQUIRA as specialist acquisition owner, PROMEQUANT as measurement/attribution authority, PREMA as shared infrastructure owner, GENSHI as governed intelligence/orchestration, and AIIC as workforce identity/assignment/oversight. This architecture document is explicitly proposed, not formally approved.

4. **PREMA LATTICE PR #597 and PR #629 — authenticated database-session dependency lineage**  
   https://github.com/fortisoma/prema-lattice/pull/597  
   https://github.com/fortisoma/prema-lattice/pull/629  
   PR #597 introduces the candidate PREMA authenticated database-session mapping, binder/context resolver and shared binding helper. PR #629 adds original PostgreSQL login identity enforcement. Both are unmerged draft dependencies in the PR #637 evidence. The MERIDIAN ledger migration explicitly fails closed without the canonical PREMA context function and must not be deployed ahead of its dependency lineage.

## Required COVERT PULSE integration shape

- COVERT PULSE owns contractor-specific product experience, configuration and workflow presentation.
- MERIDIAN owns commercial event semantics, lifecycle policy and canonical commercial records.
- PREMA owns authenticated database-session context, tenant/owner isolation, persistence primitives and shared security infrastructure.
- COVERT PULSE intake must translate approved form/business inputs into the canonical MERIDIAN event contract; it must not place raw contact details in the event ledger.
- Any PII/contact-detail vault or retrieval path must be separately specified, permissioned and reviewed. The current event contract is not a contact-data store.
- Event submission must preserve canonical tenant, owner, principal and actor provenance; browser-supplied tenant or actor values are never authority.
- Idempotency and replay semantics must be inherited from the canonical MERIDIAN/PREMA implementation, not independently approximated in COVERT PULSE.
- Downstream opportunity, follow-up, quote, referral and revenue workflows require their own discovered/approved MERIDIAN event or command contracts. Their existence must not be inferred from the current COVERT PULSE provisional adapter.

## COVERT PULSE projection implementation (not connected)

Commit `850dfe2` adds `apps/platform/src/domain/meridian-lead-created-projection.mjs`, with regression tests in `meridian-lead-created-projection.test.mjs` (commit `9ce1811`). The helper projects only the currently proposed `lead.created` opaque-reference payload fields, enforces the controlled service-interest/next-step/consent values, requires consent evidence when consent is `granted`, rejects additional fields, and rejects accessor properties without invoking them.

This is a local payload projection helper only. It does not create a canonical event envelope, provision opaque references, persist or transmit an event, or call MERIDIAN. No existing enquiry intake route is wired to it. COVERT PULSE's current enquiry domain still handles contact details in its own product data path; that path requires its own approved privacy, retention, access and consent controls and must not be copied into the MERIDIAN event ledger.

## Explicit integration gates

1. Reconcile PR #637 and #643 at exact source heads; confirm the canonical event envelope, enabled schemas, append API, replay semantics and consumer/read contracts.
2. Resolve and verify PREMA session dependencies #597/#629, including actual non-owner PostgreSQL LOGIN roles and real PREMA-issued tokens. Do not copy the binder, session mapping or context resolver into COVERT PULSE.
3. Establish a separately approved contact-data boundary and consent/retention model before collecting or storing real enquiry contact details.
4. Define the canonical event-to-opportunity lifecycle mapping and ownership of follow-up, quote, referral and customer records with MERIDIAN before implementing those workflows.
5. Add COVERT PULSE contract tests against the canonical MERIDIAN package/API and PREMA session boundary; require exact-head CI and PostgreSQL integration evidence.
6. Only then connect authenticated COVERT PULSE intake and workspace routes.

## Current status and non-authorisations

- COVERT PULSE PR #4 is open and draft.
- Its provisional MERIDIAN command adapter is not a canonical integration and is not connected to customer-facing routes.
- PREMA PRs #637, #643, #642, #597 and #629 are draft/unmerged evidence; they are not operational production services.
- No production migration, database activation, external integration, customer-data processing, merge or deployment is authorised by this discovery.
