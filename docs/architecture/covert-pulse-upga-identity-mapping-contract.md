# COVERT PULSE ↔ UPGA Identity Mapping Contract

**Status:** Proposed integration contract — not approved or implemented  
**Scope:** COVERT PULSE tenant/user/membership identity to PREMA UPGA trusted identity  
**Applies to:** COVERT PULSE PR #4 (draft, open, unmerged)  
**Authority:** No identity-provider, database, migration, broker-role or production integration authority is granted by this document.

## 1. Purpose

Define the missing identity translation boundary required before COVERT PULSE can consume PREMA authenticated database sessions.

The integration must not manufacture PREMA references from superficially similar COVERT PULSE fields. It must resolve a canonical identity through a trusted server-side authority and preserve the provenance of the mapping.

## 2. Source contracts inspected

### COVERT PULSE

The current `createTenantPrincipalResolver` returns a frozen, in-process verified principal with:

- `tenantId`: selected tenant, confirmed by the active-membership lookup;
- `userId`: internal COVERT PULSE user UUID, returned by the membership directory;
- `role`: one of the COVERT PULSE membership roles.

The principal is marked in a module-local `WeakSet` and can be checked with `isVerifiedTenantPrincipal`. It currently contains no `actorRef`, `actorType`, `ownerRef`, `principalRef`, `authorityRef` or `scopeRef`.

The membership directory resolves an authenticated `(issuer, subject, tenantId)` tuple to `(userId, tenantId, role)`. The external issuer/subject pair is not itself a PREMA principal reference.

### PREMA / UPGA

The inspected UPGA trusted identity contract requires exactly six references:

- `tenantId`
- `ownerRef`
- `principalRef`
- `actorRef`
- `authorityRef`
- `scopeRef`

The canonical UPGA request-context boundary validates these values and issues an unforgeable in-process context marker. The PREMA authenticated database session currently binds and compares the first four identity dimensions: tenant, owner, principal and actor. Authority and scope remain part of the wider UPGA identity context and must not be silently discarded by the integration.

The PREMA binder requires a `READ COMMITTED` transaction, binds the short-lived token on the checked-out client, then resolves and compares the four database identity dimensions on that same client before protected SQL.

## 3. Explicit non-equivalences

The following mappings are **not approved** and must not be assumed:

| COVERT PULSE field | Tempting PREMA field | Why direct mapping is not established |
|---|---|---|
| `tenantId` | `tenantId` | Both are tenant identifiers, but namespace ownership, canonical value, lifecycle and cross-system uniqueness have not been agreed. |
| `userId` | `principalRef` | An application user record is not necessarily the canonical UPGA principal identity. Account linking, shared identities and lifecycle semantics are undefined. |
| `userId` | `ownerRef` | A human user and an owning organisation/account are different concepts. |
| `role` | `authorityRef` | A product membership role is not a canonical authority grant or authority-version reference. |
| `role` | `scopeRef` | A role label does not describe the full resource/operation scope. |
| `actorType` | `actorRef` | Actor category is not a stable actor identity. The current COVERT principal does not even carry a trusted actor type. |
| external `issuer/subject` | `principalRef` | External identifiers are provider-scoped; mapping and account-linking policy are not defined by their string shape. |

No UUID formatting, string conversion or deterministic concatenation makes any of these equivalences trustworthy.

## 4. Required canonical mapping output

A trusted server-side integration resolver must produce an immutable mapping record containing at least:

- COVERT PULSE tenant UUID and user UUID;
- authenticated external issuer and subject reference (or a non-reversible, governed reference to that identity pair);
- canonical UPGA `tenantId`, `ownerRef`, `principalRef`, `actorRef`, `authorityRef` and `scopeRef`;
- actor kind and whether the actor is a human, agent or service;
- active COVERT PULSE membership role and the canonical authority/scope decision that permits the requested operation;
- mapping record/version, provenance source, validity state and effective time;
- the exact policy or approved mapping version used.

The resolver must fail closed for missing, ambiguous, stale, revoked, conflicting or cross-tenant mappings. It must not accept any of these values from request headers, query parameters, body fields, browser storage or caller-supplied principal objects.

The output must be produced only after verifying the COVERT PULSE principal with `isVerifiedTenantPrincipal` and resolving the canonical UPGA identity through an approved server-side authority. A caller cannot create a trusted result by copying the expected object shape.

## 5. Actor semantics

The current COVERT PULSE principal does not distinguish human, agent and service actors. That distinction cannot be inferred from a membership role.

Before retention governance can use the integration, the identity authority must state whether the operation is performed by:

- a human user acting through an authenticated COVERT PULSE membership;
- an explicitly delegated agent acting for a named human/organisation under a bounded authority; or
- a service actor operating under a separately granted machine authority.

Retention review currently requires independent human review. The integration must therefore supply a canonical human actor identity for reviewer actions and must reject agent/service identities from that path. The actor reference must identify the actual accountable actor; it must not be a generic actor-kind label.

## 6. Recommended composition boundary

Keep the translation in a dedicated server-only composition module. Do not add PREMA fields directly to the generic COVERT PULSE browser/request contract.

The future composition should conceptually perform this sequence:

1. Verify the session and resolve the active COVERT PULSE membership using the existing trusted request boundary.
2. Verify that the returned COVERT PULSE principal carries the module-local verified marker.
3. Resolve the canonical UPGA identity from the approved server-side identity/membership authority; validate all six references and actor semantics.
4. Check that the UPGA tenant/owner/principal/actor relationship is consistent with the COVERT PULSE tenant/user membership under the approved mapping version.
5. Obtain a short-lived PREMA database session through the canonical UPGA issuer. The raw token must remain server-side.
6. Check out one PostgreSQL client and begin a `READ COMMITTED` transaction.
7. Bind the token and compare tenant, owner, principal and actor with the canonical UPGA context on that same client.
8. Only then run retention source/policy/taxonomy/hold/restriction verification and persistence work, all through that same transaction.
9. Commit or roll back atomically. If COMMIT acknowledgement is indeterminate, destroy the connection and recover through stable idempotency on a new connection; never return an uncertain connection to the healthy pool.

The PREMA token is a database bearer capability, not proof that the human was authenticated or authorised. Those decisions remain the responsibility of the upstream identity and authority boundaries.

## 7. Unresolved architecture decisions

These decisions require evidence and the appropriate authority; this document does not choose them:

1. **Tenant canonicalisation:** whether COVERT PULSE tenant UUIDs are canonical UPGA tenant references, or require an explicit cross-system tenant mapping.
2. **Owner semantics:** which authoritative entity owns the COVERT PULSE workspace and how owner lifecycle/transfer is governed.
3. **Principal semantics:** whether COVERT PULSE users map to existing UPGA principals, require account-linking, or require a distinct principal registration lifecycle.
4. **Actor semantics:** canonical actor identity for human, agent and service execution, including delegation and revocation.
5. **Authority semantics:** how COVERT PULSE membership roles and product permissions map to UPGA authority grants and versions.
6. **Scope semantics:** how operation/resource scope is represented and constrained; role names alone are insufficient.
7. **Revocation ordering:** how membership removal, role downgrade, tenant suspension and UPGA authority revocation are made visible to in-flight database transactions.
8. **Lifecycle ownership:** which system is authoritative for creating, linking, suspending, transferring and deleting each identity mapping.

## 8. Acceptance evidence required

Before implementation can be marked verified, provide:

- Approved definitions and ownership for all six UPGA identity references.
- A reviewed mapping matrix for each supported COVERT PULSE actor class.
- Positive and negative tests for missing, ambiguous, stale, revoked and cross-tenant mappings.
- Tests proving browser-supplied identity fields cannot influence the mapping.
- Tests proving an ordinary COVERT PULSE principal cannot mint or select a different UPGA identity.
- Tests for membership downgrade/suspension racing with an in-flight protected transaction.
- PREMA PostgreSQL 16 live tests for migrations 0028/0029, token issuance, binding, RLS, expiry and revocation.
- Verified issuer/broker role membership and least-privilege runtime grants, provisioned only after separate approval.
- Same-client transaction tests for session binding, source verification, review decision and event persistence.
- Independent security review and documented operational recovery.

## 9. Current status and safe next step

- COVERT PULSE principal and membership resolver: implemented as provider-neutral contracts; no production identity provider or authenticated route is configured.
- UPGA six-reference identity contract: implemented as a server-side composition boundary; its injected trusted resolver remains a deployment dependency.
- PREMA four-dimension database session binding: implemented as gated migrations and runtime code; not approved for production application, with live PostgreSQL acceptance not yet evidenced in this engineering session.
- COVERT PULSE ↔ UPGA mapping: not designed beyond this proposed contract; not implemented or verified.
- Retention PostgreSQL adapter: not implemented.
- Production retention schema/migrations and destructive execution: not authorised.

The next permissible increment is an architecture decision on the canonical identity authority and mapping ownership, followed by a synthetic, non-production contract test. Do not create a mapping table, infer reference values, issue production tokens, provision roles or alter production database state until those decisions and approvals exist.


## 10. UPGA resolver deployment dependency — additional source finding

The inspected PREMA `lib/upga/request-runtime.ts` composes the canonical request boundary, but its `resolveTrustedIdentity` dependency is injected. `createUpgaLifecycleRequestContext` validates the six-reference result and issues an in-process context marker; it does not authenticate the request or determine how the six references are obtained. The PREMA source comments explicitly leave authentication to the injected trusted identity resolver.

Consequently, the UPGA runtime code is not itself a configured identity provider, account-linking service or COVERT PULSE mapping authority. The integration needs a separately selected and verified resolver implementation that:
- authenticates the incoming server request;
- resolves a canonical identity from an authoritative source;
- applies the approved COVERT PULSE ↔ UPGA account and tenant mapping;
- derives authority and scope under the approved policy;
- emits the exact six-reference identity only after those checks.

Until that dependency is named, configured and independently tested, neither the UPGA context marker nor PREMA database token proves the correctness of the upstream human identity. The context marker proves only that the object passed through the injected resolver boundary in that process.


## 11. Synthetic resolver contract gate and revocation freshness

A server-side composition gate now exists at `apps/platform/src/infrastructure/upga-identity-contract.mjs`. It accepts only the module-verified COVERT PULSE principal, delegates canonical mapping and authority resolution to an injected trusted resolver, validates the six UPGA references, actor kind, mapping/provenance references, mapping validity window, and operation-specific authority/scope decision, and issues a module-local verified context marker.

The gate requires versioned `mappingVersion`, `membershipVersion`, and `authorityVersion` values, plus a `checkedAt` timestamp. Preflight evidence older than the configured freshness window is rejected.

**Preflight is not sufficient for a protected operation.** The gate also exposes `revalidateInTransaction({ principal, context, tx })`. A protected service must call this only after opening its active tenant transaction and before performing the protected read/write. The trusted resolver must implement `revalidateInTransaction` and read the authoritative mapping, membership and authority records through that exact transaction. It must compare-and-swap or lock the relevant records, or use an equivalent database-enforced version protocol, so a membership downgrade, suspension, mapping revocation or authority change cannot commit concurrently between revalidation and the protected write.

Transaction revalidation compares all six identity references, actor kind, mapping/provenance version, membership version, authority version and operation with the preflight context. Any change fails closed. A missing transaction, copied context, absent transaction-bound resolver method, stale check or unavailable authority is rejected.

Synthetic tests exercise successful transaction-bound revalidation, revocation between preflight and transaction, membership/mapping/authority version drift, missing transaction/context and missing transaction-bound resolver support.

This remains a **synthetic composition contract**, not a production identity authority or database implementation. The repository currently has no selected canonical mapping authority, no transaction-bound UPGA resolver, no approved COVERT↔UPGA mapping, and no live PostgreSQL proof that membership/authority locks or version guards serialize revocation against protected writes. The existing COVERT membership directory's pool-level lookup is not transaction-bound to later protected operations. Therefore this increment does not close the production revocation race; it defines and tests the required fail-closed boundary. Production identity and retention integration remain blocked.



## 12. Upstream verification snapshot — 2026-12-28

The upstream dependency status was rechecked against the live GitHub pull-request heads and their associated Actions runs.

| Dependency | Inspected head | Observed verification |
|---|---|---|
| PREMA PR #597 | `7c7242a996f5a4146a0dfd88ed8f84130efc2a2c` | The PREMA LATTICE quality gates, BRUTALIS Foundation Checks, and GENSHI control-plane/mission-runtime validation workflows completed with failure. |
| PREMA PR #629 | `8c64b2780f67436050fa08fb12c9756eb7556fea` | The PREMA LATTICE quality gates, RAIL issuer lifecycle writer, and GENSHI control-plane/mission-runtime validation workflows completed with failure. |

Both pull requests remain open, draft and unmerged. The available workflow-job log artifacts could not be retrieved during this inspection, so the precise failing steps and causes are **not established here**. A failed aggregate workflow is not evidence that a particular migration, RLS policy or live PostgreSQL assertion failed; those causes must be taken from the actual job logs or fresh reproducible test output.

The COVERT PULSE PR #4 head `a44e6e7ab856db1c56e5bcdde02003242491daa4` has a completed green workflow run `52402708253`, including both `build-and-test` and `postgres-tenant-isolation`. That verifies COVERT PULSE's current branch checks only. It does not promote PREMA's gated migrations to production-ready status and does not establish a COVERT PULSE ↔ UPGA identity mapping.

**Integration decision:** continue to block production identity/session integration and the retention PostgreSQL adapter. Do not infer the upstream failure cause, merge either PREMA pull request, apply migrations, provision issuer/broker roles, or create a production mapping from this evidence. Resume integration only after the PREMA failures are diagnosed and the required PostgreSQL 16 live acceptance evidence is available, with the canonical UPGA resolver and COVERT PULSE mapping separately approved.
