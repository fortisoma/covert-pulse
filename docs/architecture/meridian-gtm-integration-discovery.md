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

## Authenticated database-session reconciliation (28 December 2026)

The COVERT PULSE repository's current tenant principal resolver verifies a provider-issued session through an injected `sessionVerifier`, then resolves an active membership through an injected `membershipDirectory`. It issues an immutable in-process principal marked by a module-private `WeakSet`. The PostgreSQL repository accepts only that marked principal, starts a transaction, sets `app.tenant_id` and `app.user_id` with transaction-local `set_config`, then rechecks membership, role and tenant status.

This is useful application-layer defence in depth, but it is not equivalent to PREMA's candidate authenticated database-session boundary. COVERT PULSE's initial RLS policies read the custom `app.tenant_id` and `app.user_id` settings. The repository's `WeakSet` prevents ordinary callers from fabricating an accepted in-process principal, but it does not cryptographically bind PostgreSQL's RLS context to an independently authenticated database session. A database caller able to issue arbitrary SQL under the runtime connection can set custom GUC values; the current schema must therefore not describe those settings alone as database authentication.

PREMA LATTICE PR #597 at source head `db5e8822bf3a6103379c4a04a5383ccccc3d56af` contains the candidate alternative: a short-lived high-entropy bearer token, persisted only as a SHA-256 digest in a private mapping; a transaction-local binder; and SECURITY DEFINER context resolution used by RLS. Its engineering contract requires READ COMMITTED for revocation visibility, separates issuer and context-reader capabilities, and explicitly leaves the broker LOGIN/membership, UPGA trust-source integration, deployment logging controls and production governance as gates. The PREMA design document labels the boundary implemented as a gated migration contract, **not approved for production application**. PR #597 is still open and draft.

### Required COVERT PULSE decision

Do not copy PREMA's session tables, functions, token format or migrations into COVERT PULSE. Do not add a second tenant-authentication system. COVERT PULSE should consume the canonical PREMA-issued authenticated database-session contract once its dependencies are approved and available through a supported shared adapter/package.

Until then:
- Keep the current principal resolver as an application-layer boundary only; do not claim its custom GUC values independently authenticate PostgreSQL callers.
- Keep production database access disabled unless a separately reviewed deployment boundary provides equivalent protection.
- Require a dedicated non-superuser, NOBYPASSRLS runtime LOGIN, separate migration identity, verified grants, pool transaction binding, token redaction, expiry/revocation handling and exact tenant/actor context comparison before operational use.
- Add negative integration tests that attempt forged custom-GUC context through the actual runtime database role, plus cross-tenant reads/writes, pooled-connection reuse, rollback, expiry and revocation.
- Treat PREMA PR #597/#629 and the MERIDIAN PR #637/#643 dependency chain as draft contracts until merged, versioned and explicitly approved for consumption.

## Exact-head verification checkpoint

COVERT PULSE PR #4 head `0d184881aca7366b9e099d4d6ed67e39c93972ae` completed both GitHub workflow events successfully on 28 December 2026:
- `build-and-test`: success, including production website build, platform typecheck/lint/domain-repository tests, platform build and browser checks.
- `postgres-tenant-isolation`: success, including disposable PostgreSQL tenant-isolation and diagnostic/prototype steps.

This is exact-head CI evidence for the draft branch, not production security approval. The PR remains open and draft; no merge, production migration, database activation or deployment is authorised.
