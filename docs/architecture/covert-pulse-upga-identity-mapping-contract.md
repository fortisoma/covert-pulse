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


## 13. PREMA migration-lineage collision — 2026-12-28

A further source-level comparison was performed against the live heads and base refs of PREMA PR #597 and PR #629.

### Observed branch lineage

- PR #597 base: `engineering/genshi-approval-writer-principal-isolation`, at `b629941ae87447eb9e1bce3e4b7f7e5c5aa3d076`.
- PR #597 head: `7c7242a996f5a4146a0dfd88ed8f84130efc2a2c`, 2,219 commits ahead of its base in the GitHub compare result.
- PR #629 base: `engineering/rail-currentness-function-owner-2026-12-24`, at `86e1d4d0e9d2a024f418a317576ce00e4ce8df86`.
- PR #629 head: `8c64b2780f67436050fa08fb12c9756eb7556fea`; its compare against its declared base reports 365 commits ahead and 55 behind, with merge base `86e1d4d0e9d2a024f418a317576ce00e4ce8df86`.
- The PR #629 base descends from the PR #597 base, but PR #629's head is not a simple linear continuation of its declared base. The two PR heads therefore cannot be treated as a safe parent/child sequence.

### Confirmed migration-number collisions

The changed-file lists and exact migration source at each PR head show:

| Sequence | PR #597 | PR #629 |
|---|---|---|
| 0051 | `prema_genshi_immutable_approval_material.sql` | `prema_rail_decision_current_function_owner.sql` |
| 0052 | `prema_genshi_human_authority_currentness.sql` | `prema_genshi_immutable_mission_specifications.sql` |
| 0053 | `prema_rail_historical_decision_revocation_lookup.sql` | `prema_genshi_approval_writer_rail_currentness_privileges.sql` |
| 0054 | `prema_rail_mandate_key_execution_currentness_lock.sql` | `prema_genshi_approval_authority_registry_read_privileges.sql` |

These are distinct SQL changes sharing the same four migration sequence numbers. The collision is confirmed by fetching the exact files from each PR head; it is not inferred from filenames alone.

### Integration consequence

Do not merge the PR branches directly, apply both migration directories as-is, or mechanically renumber either branch. A safe reconciliation requires:

1. Establish the authoritative applied-migration ledger and deployed schema baseline for every target environment.
2. Identify which migrations from each branch are already present in the canonical target lineage, using exact migration checksums and source definitions.
3. Reconcile dependencies and object ownership across both branches, including the RAIL currentness function, human-authority verifier, GENSHI writer privilege triggers and immutable mission-specification/material tables.
4. Produce one reviewed canonical migration sequence with immutable historical entries preserved and new forward-only migrations for any required corrections.
5. Run the full migration sequence from a clean PostgreSQL 16 database and from each supported prior schema baseline, then execute the relevant RAIL and GENSHI live acceptance suites.

The repository evidence available in this inspection does not include a verified production migration ledger or environment schema baseline. No claim is made about which of these migrations have been applied anywhere.

### Workflow evidence limitation

The six PREMA workflow runs associated with the inspected heads are completed with failure. GitHub returned `BlobNotFound` when the corresponding job logs were requested, so exact failing steps remain unknown. This source-level migration collision is independently established; it must not be presented as the cause of those workflow failures.

**Status:** confirmed migration sequence collision; canonical migration reconciliation not implemented; no migrations applied; no merge or production change authorised.



## 13. Exact-head CI refresh — 2026-12-28 22:58 UTC

The previous snapshot above is superseded for COVERT PULSE by the exact-head verification below.

### COVERT PULSE PR #4

- Current head: `7748838c1f49cdc169649b5e3ad267ffc93e2292`.
- Pull request remains open, draft and unmerged.
- Pull-request workflow [52403396777](https://github.com/fortisoma/covert-pulse/actions/runs/52403396777) completed successfully.
- `build-and-test` job `162097288341`: success. The website production build, platform typecheck/lint/domain-repository tests/build and website browser checks all completed successfully.
- `postgres-tenant-isolation` job `162097288645`: success. The schema/tenant-isolation and append-only audit checks, plus the explicitly labelled disposable PostgreSQL identity/revocation prototypes and diagnostic negative controls, completed successfully.

This is green branch CI at the exact current head. The PostgreSQL job explicitly labels several exercises as prototypes/diagnostics, not a production design or security pass. It does not prove a canonical UPGA mapping, PREMA production session issuer, production broker grants, or a COVERT PULSE retention adapter.

### PREMA PR #597

- Inspected head: `7c7242a996f5a4146a0dfd88ed8f84130efc2a2c`.
- PR remains open, draft and unmerged.
- Pull-request runs `52394051053` (PREMA quality gates), `52394051071` (BRUTALIS Foundation Checks), and `52394051073` (GENSHI control-plane/mission-runtime validation) completed with failure.
- Their latest job records contain empty step arrays. Log retrieval returned GitHub/Azure `BlobNotFound`; no runner output is available to identify the cause.

The latest source-audit discussion on this PR (2026-12-27) separately records unresolved Evidence Brief/RAIL integration contracts: the production policy service and durable original decision-plus-mandate recovery are not established; archive decisions G-01–G-10 remain proposed; and graph deployment still has an injected execution-permit composition dependency. These are source/governance findings, not proven causes of the empty-step CI failures.

### PREMA PR #629

- Inspected head: `8c64b2780f67436050fa08fb12c9756eb7556fea`.
- PR remains open, draft and unmerged.
- Pull-request runs `51676968567` (PREMA quality gates), `51676968593` (RAIL issuer lifecycle writer), and `51676968595` (GENSHI control-plane/mission-runtime validation) completed with failure.
- Their job records expose no steps (`steps: null`). A later push-triggered quality-gates run `52402516393` also failed with no usable step/log evidence.

Earlier source comments on #629 document that the migration-0054 ordering issue was corrected and the four dedicated PostgreSQL login identity variables were added, with fail-closed checks against partial identity configuration. Those changes are source-level corrections only; the current failed CI records do not establish whether the live PostgreSQL identity paths passed.

### Integration consequence

COVERT PULSE's own exact-head CI is now green. PREMA's upstream PRs remain unverified because their workflow failures expose no executable step evidence. Do not attribute those failures to source code, migrations or PostgreSQL until logs or a reproducible local/CI run identify the cause.

The production integration block remains unchanged: canonical UPGA identity authority/mapping is not approved or configured; PREMA's authenticated database boundary has not been accepted through the required live PostgreSQL evidence; and the COVERT PULSE retention PostgreSQL adapter is not implemented. No migration, role, grant, production credential, production data path or destructive action is authorised by this update.



## 14. PREMA migration-lineage integration risk — 2026-12-28

A separate comparison of the changed migration filenames in PREMA PRs #597 and #629 found four shared numeric prefixes with different migration identities:

| Prefix | PR #597 | PR #629 |
|---|---|---|
| `0051` | `prema_genshi_immutable_approval_material` | `prema_rail_decision_current_function_owner` |
| `0052` | `prema_genshi_human_authority_currentness` | `prema_genshi_immutable_mission_specifications` |
| `0053` | `prema_rail_historical_decision_revocation_lookup` | `prema_genshi_approval_writer_rail_currentness_privileges` |
| `0054` | `prema_rail_mandate_key_execution_currentness_lock` | `prema_genshi_approval_authority_registry_read_privileges` |

The filenames are distinct; this inspection does **not** establish that PostgreSQL itself rejects them or that either individual PR has a migration defect. It does establish that the two PR branches cannot be treated as one already-reconciled sequential migration line. Their CI workflows explicitly apply different files and dependency sequences, and their PR bases are different.

Before the branches are combined or a shared deployment sequence is approved, PREMA needs a single migration-lineage reconciliation: identify the intended ancestry, allocate globally unambiguous sequence identifiers (or document a different canonical migration identity mechanism), order all prerequisites, and run the complete combined migration set from a clean PostgreSQL 16 database. Do not renumber or reorder either branch speculatively, and do not apply either migration set to production from this comparison.

This is an additional integration-review gate, not an explanation for the current empty-step CI failures. The latter remain undiagnosed because the workflow logs are unavailable.



## 15. Reconciled PREMA migration CI coverage — 2026-12-28

A complete workflow audit supersedes the narrower conclusions in the earlier versions of Sections 15–17. The first pass inspected `.github/workflows/ci.yml` but did not include the separate `.github/workflows/genshi-validation.yml` workflow or the migrations applied inside its PostgreSQL live-test harnesses.

### The two workflow layers

- `.github/workflows/ci.yml` contains an explicit PostgreSQL 16 migration sequence and general quality/integration checks.
- `.github/workflows/genshi-validation.yml` is a separate GENSHI-specific workflow. It runs a dedicated `scripts/test-genshi-mission-lifecycle-postgres-live.test.mjs` suite. That suite creates an isolated PostgreSQL database, applies its own explicit migration list, and exercises the resulting database behaviour.

Therefore, absence from the general `ci.yml` migration list alone does not establish absence from PostgreSQL CI coverage.

### Exact-head migration coverage

| PR / migration | Dedicated source-contract test | Source test wired into CI | PG16 execution wired into CI |
|---|---|---|---|
| #597 / 0051 immutable approval material | Yes | Yes, GENSHI validation command | Yes, isolated mission-lifecycle live test |
| #597 / 0052 human-authority currentness | Yes | Yes, GENSHI validation command | Yes, explicit general CI sequence |
| #629 / 0051 RAIL current-function owner | Yes | Yes, GENSHI validation command | Yes, explicit general CI sequence |
| #629 / 0052 immutable mission specifications | No dedicated migration source test found | No dedicated source test found | Yes, isolated mission-lifecycle live test |

Supporting exact-head evidence:

- PR #597's `genshi-validation.yml` invokes the GENSHI test command containing `approval-material-migration.test.mjs` and `approval-material-postgres.test.mjs`, and separately runs `scripts/test-genshi-mission-lifecycle-postgres-live.test.mjs`.
- At PR #597's exact head, that live test applies `0051_prema_genshi_immutable_approval_material.sql` and then exercises approval-material registration, retrieval, idempotency conflict, scope binding, and immutability against PostgreSQL 16.
- PR #629's `genshi-validation.yml` runs the same isolated mission-lifecycle live test. At its exact head, that test applies `0052_prema_genshi_immutable_mission_specifications.sql` and exercises mission-specification creation and retrieval, including rejection of UPDATE and DELETE attempts.
- PR #629's general `ci.yml` explicitly applies the 0034–0038 GENSHI projection/lifecycle sequence in its PostgreSQL 16 job. The dedicated live test also applies the subset it needs in its own isolated database.
- PR #597's general `ci.yml` explicitly applies its 0052 human-authority currentness migration. The GENSHI workflow also invokes the dedicated human-authority currentness PostgreSQL integration.

### Corrected conclusion

The previously reported absence of PostgreSQL 16 test coverage for PR #597's 0051 and PR #629's 0052 was incorrect. Both migrations are included in the separate GENSHI-specific PostgreSQL live-test harness. PR #629's 0052 does not have a separately named source-contract test in the inspected tree, but its configured live PostgreSQL integration exercises the installed functions and immutable-row behaviour.

Important qualification: the associated upstream PREMA workflows were reported as failed, and their job logs/step details were unavailable. The source proves that the PG16 tests are wired into the workflows and that the harnesses contain the migration-application and assertions; it does **not** prove those particular CI executions reached or passed those test steps. Treat this as configured coverage, not verified green CI.

The genuine remaining distinction is between **each branch passing its own targeted tests** and **both PR branches being reconciled and tested together as one canonical migration lineage**. The latter is not established by the separate branch workflows.

## 16. PR #629 immutable mission-specification live-test evidence — 2026-12-28

The exact PR #629 head's `scripts/test-genshi-mission-lifecycle-postgres-live.test.mjs` creates a disposable PostgreSQL database and applies, among other prerequisites:

- `0020_prema_genshi_mission_resume_state.sql`;
- `0021_prema_genshi_checkpoint_write_fence.sql`;
- `0034_prema_genshi_approval_pending_projection.sql`;
- `0036_prema_genshi_mission_lifecycle.sql`;
- `0037_prema_genshi_mission_lifecycle_privileges.sql`;
- `0038_prema_genshi_cancelled_mission_resume_fence.sql`;
- `0052_prema_genshi_immutable_mission_specifications.sql`.

The live test then creates and retrieves an immutable mission specification through the migration-installed database functions and verifies that direct UPDATE and DELETE attempts fail with the expected immutable-contract error.

This confirms that 0052 is not merely listed in a workflow path filter: the invoked test harness reads it from the checked-out branch and executes it against a fresh PostgreSQL 16 database when that test step runs. Because the upstream workflow result is failed and its step logs are unavailable, completion and success of that CI execution remain unverified.

The test fixture deliberately provisions prerequisite registry tables/roles and a narrow authenticated-session lock contract for its isolated test. It is a controlled integration test, not proof that a production deployment has the same role grants, authenticated session broker, applied migration ledger or runtime composition.

## 17. Remaining PREMA cross-branch migration-lineage risk — 2026-12-28

The two PRs still contain different migration files sharing the same numeric prefixes:

| Prefix | PR #597 | PR #629 |
|---|---|---|
| `0051` | `prema_genshi_immutable_approval_material` | `prema_rail_decision_current_function_owner` |
| `0052` | `prema_genshi_human_authority_currentness` | `prema_genshi_immutable_mission_specifications` |
| `0053` | `prema_rail_historical_decision_revocation_lookup` | `prema_genshi_approval_writer_rail_currentness_privileges` |
| `0054` | `prema_rail_mandate_key_execution_currentness_lock` | `prema_genshi_approval_authority_registry_read_privileges` |

The repository workflows use explicit filenames and explicit execution order; repeated prefixes alone do not establish a PostgreSQL or CI collision. Each PR's branch-specific GENSHI/RAIL tests provide meaningful PostgreSQL coverage for the relevant individual migrations.

What remains unverified is the **combined** migration history after the two branches are reconciled. Their bases differ, their branch-specific workflows test different sequences, and no evidence in this audit establishes a single clean PostgreSQL 16 run containing the complete intended combined history in canonical order.

Before combining or deploying the PRs, PREMA still needs:
1. An authoritative migration ancestry and identity convention for the combined branch.
2. A reviewed order for all RAIL and GENSHI dependencies, including ownership and grant transitions.
3. A clean PostgreSQL 16 run of the complete combined sequence and relevant live acceptance suites.
4. A target-environment migration ledger and schema baseline before any production migration plan is approved.

Do not mechanically renumber, reorder, merge or apply either branch's migrations based solely on the shared prefixes. The upstream PREMA workflow failures also remain separately undiagnosed because their job logs were unavailable; this lineage risk is not asserted to be their cause.

**Status:** individual migration coverage confirmed for the four inspected branch-specific migrations; combined cross-branch migration lineage not reconciled; no production migration, merge or deployment authorised.


### Exact branch divergence evidence

A direct GitHub comparison of the two inspected PR heads reports:

- PR #597 head: `7c7242a996f5a4146a0dfd88ed8f84130efc2a2c`.
- PR #629 head: `8c64b2780f67436050fa08fb12c9756eb7556fea`.
- Merge base: `6484ce065bc2e921b6ada642865e16fff07be836`.
- Comparing #597 head to #629 head reports `diverged`, with 856 commits ahead and 1,068 behind (the reverse comparison reports the same divergence in the opposite direction).

This is not a small linear migration follow-up. The branch-specific green path cannot be inferred by stacking one PR head directly on the other. The integration owner must select the intended canonical base and reconcile the intervening branch history before preparing a combined migration test. These comparison counts are repository-history metadata, not a measure of migration risk by themselves.


### Shared-file integration surface

The PR changed-file inventories contain 215 paths for #597 and 83 for #629, with 53 paths changed by both PRs. The overlap includes both CI workflow files and shared implementation/test surfaces: Evidence Brief approval runtime, writer and RAIL policy; human-authority lifecycle and registry repositories; authenticated database-session and issuer modules; RAIL revocation-ledger adapters; mission-lifecycle repositories; the UPGA PREMA session runtime; and the mission-lifecycle PostgreSQL live test.

This means the cross-branch integration review must reconcile shared application code and test harnesses as well as SQL migration filenames. A clean migration sequence alone would not establish a safe merge. Use a three-way review from the common ancestor, preserve the intended authority/transaction boundaries, and run the combined suites on the selected canonical branch before considering readiness.


## 18. High-impact shared-file divergence sample — 2026-12-28

To test whether the 53 overlapping changed paths are merely identical copies, ten high-impact shared files were fetched independently from both exact PR heads and their Git blob SHAs compared. All ten have different blob SHAs and different byte lengths:

| Shared path | PR #597 bytes | PR #629 bytes | Same blob? |
|---|---:|---:|---:|
| `.github/workflows/ci.yml` | 33,864 | 32,539 | No |
| `.github/workflows/genshi-validation.yml` | 25,811 | 20,713 | No |
| `lib/genshi/agents/evidence-brief-approval-runtime.ts` | 7,052 | 4,911 | No |
| `lib/genshi/agents/evidence-brief-approval-writer.mjs` | 21,096 | 20,177 | No |
| `lib/genshi/agents/evidence-brief-rail-approval-policy.mjs` | 18,356 | 17,340 | No |
| `lib/genshi/agents/prema-authenticated-database-session-issuer-postgres.mjs` | 6,362 | 12,178 | No |
| `lib/genshi/agents/prema-authenticated-database-session.mjs` | 2,572 | 3,972 | No |
| `lib/genshi/agents/prema-rail-decision-revocation-ledger-postgres.mjs` | 10,732 | 8,261 | No |
| `lib/genshi/agents/mission-lifecycle-postgres.mjs` | 29,665 | 31,826 | No |
| `lib/upga/prema-authenticated-database-session-runtime.ts` | 3,815 | 4,050 | No |

This is not proof that every differing line is incompatible, but it confirms that both branches independently modify important shared contracts and runtime implementations. A blind merge, cherry-pick of one branch onto the other, or migration-only reconciliation would be inadequate. The integration needs a deliberate three-way semantic review of the shared identity/session, approval, RAIL authority, mission lifecycle and CI contracts, followed by the combined PostgreSQL and application suites.

No source from either PREMA branch was changed during this comparison. This section records evidence only; it does not authorise merge, migration, production role changes or deployment.



## 19. PREMA approval/session/RAIL semantic review — 2026-12-28

The next review pass compared the exact PR #597 head `7c7242a996f5a4146a0dfd88ed8f84130efc2a2c` with PR #629 head `8c64b2780f67436050fa08fb12c9756eb7556fea` across the authenticated-session issuer, RAIL revocation adapter, Evidence Brief RAIL policy and approval writer.

### Findings to preserve from PR #629

1. **Database issuer identity:** PR #629 requires an explicit expected database identity and verifies both the connected login identity and the effective issuer role. PR #597 checks only that `current_user` is the dedicated issuer capability role. The additional login identity check must not be lost during integration.
2. **Revocation actor binding:** PR #629 validates the supplied UPGA context-session token against its SHA-256 digest, inserts its hash-only session record inside the revocation transaction, binds the token through PREMA's authenticated-session binder on that same client, and compares the database-derived tenant/owner/principal/actor context before calling the exact-target revocation authorizer. It then revokes the temporary context session before commit. PR #629 tests cover database-login mismatch, failed binding and a mismatched resolved actor.
3. **RAIL transaction boundary:** PR #597's RAIL service exposes standalone `isRevoked` and historical lookup methods in addition to transaction-bound operations. Its approval policy can perform an initial standalone revocation preflight and permits an `assertCurrent` fallback without a transaction client. PR #629 removes those standalone methods from the service facade and requires a caller-owned transaction for initial authorization, original-decision resolution and authoritative currentness.
4. **Exact transaction identity:** PR #629's RAIL approval policy captures the original transaction client and rejects currentness checks supplied with a different client. Its decision verifier is a separately authenticated verifier dependency; the approval writer does not receive verifier-table access.
5. **Approval writer session lifecycle:** PR #629 binds the issued UPGA session before scoped reads and policy authorization, passes the same transaction client into RAIL authorization, and explicitly rebinds after rollback before the idempotency-conflict retry. This is a material correction to preserve alongside the RAIL API change.

### Integration consequences

- The #597 and #629 RAIL policy/service interfaces are not drop-in compatible. Any consumer of `isRevoked`, `isHistoricallyRevoked`, or `authorize(input)` must be inventoried and migrated to the transaction-bound contract before combining the branches.
- Preserve the PR #629 expected database identity checks and same-client session binding; do not weaken them to a role-name-only check or a separate pool-level preflight.
- Preserve the exact transaction client from session binding through mission/lifecycle locking, RAIL currentness, authority currentness and commit. Rollback/retry paths must rebind before any authenticated scoped lookup.
- Reconcile the RAIL decision lock and mission lock order across approval, revocation and lifecycle mutation paths. A single consistent lock order and PostgreSQL concurrency tests are required to exclude deadlocks and revocation races.
- The inspected issuer tests use mocked PostgreSQL clients. They establish expected query ordering and fail-closed behavior at the adapter boundary, not real PostgreSQL role, function-grant, transaction-isolation or concurrent-revocation behavior.
- The source-level design is stronger in #629, but no combined branch or full integration suite has been run. The upstream PR workflow failures remain unexplained because their job logs were unavailable.

### COVERT PULSE documentation CI refresh

For COVERT PULSE commit `eec6845c7cc05d1a5d5207f289e01eae172e4d4d`, both GitHub Actions runs completed successfully:
- Push run [52405913236](https://github.com/fortisoma/covert-pulse/actions/runs/52405913236): `build-and-test` and `postgres-tenant-isolation` passed.
- Pull-request run [52405923307](https://github.com/fortisoma/covert-pulse/actions/runs/52405923307): `build-and-test` and `postgres-tenant-isolation` passed.

This verifies the COVERT PULSE branch checks at that commit only. It does not verify the PREMA PRs, establish a combined PREMA integration, or approve production identity, migrations or deployment.

No PREMA source, PR state, migration or production configuration was changed during this review.



## 20. Immutable mission specification and lifecycle integration review — 2026-12-28

A further three-way semantic pass inspected `mission-lifecycle-postgres.mjs`, PR #629 migration `0052_prema_genshi_immutable_mission_specifications.sql`, its unit tests and its PostgreSQL 16 live-test harness.

### Material PR #629 capability

PR #629 extends mission creation with an optional, bounded Evidence Brief specification:
- It validates schema version `GENSHI_EVIDENCE_BRIEF_MISSION_SPEC_V1`, exact mission binding, non-empty bounded objective, approved classification and a 32 KiB canonical JSON ceiling.
- It computes a tenant/owner/mission-bound SHA-256 digest and incorporates that digest into the lifecycle creation request and event digests.
- It calls `prema_genshi_create_mission_specification_v1` on the same PostgreSQL client and within the same transaction as lifecycle creation. A persistence mismatch throws before commit, so lifecycle and specification cannot be intentionally committed as separate application transactions.
- On an exact lifecycle idempotency replay, the repository still submits the specification. The SQL function accepts only an exact match to the existing immutable record and rejects semantic drift; this preserves retry safety rather than silently replacing the original specification.

The #629 migration adds a tenant/owner/mission composite primary key and foreign key to the lifecycle row, forced RLS using the authenticated database scope, immutable UPDATE/DELETE/TRUNCATE triggers, a narrow SECURITY DEFINER creation/read API, and capability-owned function privileges. It dynamically grants or revokes those functions as approval-writer principals are activated, expired or changed.

PR #597's inspected mission lifecycle repository does not include this specification persistence path. Therefore this is a real schema and API capability difference, not a textual refactor.

### Test evidence and limits

- PR #629's mission lifecycle unit test file contains 33 tests; the specification-specific test checks that the specification function is called from the creation transaction and receives the calculated digest and exact specification.
- The PostgreSQL 16 live harness explicitly applies migration 0052, creates and reads an immutable specification, and asserts that UPDATE and DELETE are rejected.
- The live harness is configured in GENSHI validation. As already recorded, the upstream workflow runs failed and their downloadable job logs return `BlobNotFound`; configured coverage must not be reported as a successful execution.
- The inspected live assertions establish the SQL immutability/RLS path in the harness. They do not independently prove every application-level uncertain-commit and cross-instance retry interleaving against PostgreSQL; the repository unit tests use a simulated client for those paths.

### Integration requirements

1. Preserve the mission specification table, its RLS and immutability controls, the provisioner-owned functions and the active-writer privilege synchronisation as one coherent capability.
2. Keep lifecycle creation and specification creation on the same transaction client and under the same canonical mission lock.
3. Preserve exact replay comparison: a reused mission ID/idempotency key with a changed specification must fail closed, not overwrite or return the earlier digest as if the new request matched.
4. Reconcile the migration's dependency on the lifecycle table, authenticated scope function, approval-pending lock and approval-writer principal registry with PR #597's human-authority and approval-material migrations. The selected combined order must be proven on a clean PostgreSQL 16 database.
5. Add combined PostgreSQL tests for concurrent duplicate creation, conflicting specification retries, rollback between lifecycle/specification calls, uncertain commit recovery, cross-tenant reads and expired/revoked writer privileges.

No migration was applied and no PREMA source or branch was changed.



## 21. Mission repository database identity and live-test boundary — 2026-12-28

A follow-on source review of PR #629's `mission-lifecycle-postgres.mjs`, its shared authenticated-session helper and the PostgreSQL 16 live harness identified two additional integration facts.

### Repository-level database identity

PR #629 adds `expectedDatabaseIdentity` to `createGenshiMissionLifecyclePostgresRepository`. Construction fails before a pool connection is acquired if the expected `sessionUser` and `currentUser` are absent or malformed. At the start of every repository transaction, the shared binder queries PostgreSQL's `session_user` and `current_user` and compares both with the configured values before it binds the UPGA bearer session. The repository also requires READ COMMITTED and checks the resolved tenant/owner/principal/actor context on the same client.

The #629 unit tests explicitly cover missing expected identity and a substituted login being rejected before `prema_bind_authenticated_session` is called. The inspected #597 repository version accepts no expected database identity parameter and invokes the binder without this explicit identity argument.

**Integration requirement:** migrate every consumer and repository factory to supply the exact expected login/effective role pair. Do not make this optional for compatibility or replace it with a role-name-only check. Verify the actual connection pool role configuration and PostgreSQL role-inheritance behavior in live tests.

### What the PostgreSQL 16 mission-specification live test proves — and does not prove

The inspected live harness applies migration 0052, provisions its isolated database fixtures, creates a lifecycle mission, then calls `prema_genshi_create_mission_specification_v1` directly through `pool.query`. It reads the specification through the scoped function and asserts UPDATE and DELETE rejection.

This is useful real-PostgreSQL evidence for the migration's SQL API and immutability triggers. However, the inspected live test does **not** call `createGenshiMissionLifecyclePostgresRepository.createMission({ specification })`; its lifecycle creation and specification insertion are separate direct pool calls. It therefore does not establish the repository-level same-client/same-transaction composition or rollback atomicity.

The PR #629 repository unit test does assert that the lifecycle creation query precedes the specification query and that both use the repository's transaction client, but its fixture is a simulated PostgreSQL client. This is not a substitute for a real PostgreSQL integration test.

### Required combined acceptance test

Add a PostgreSQL 16 test that:
1. Creates the repository with a dedicated pool and explicit expected `session_user`/`current_user` pair.
2. Supplies a real authenticated UPGA session token and trusted four-reference scope.
3. Calls the repository's `createMission` with a specification, proving both SQL operations use the same checked-out client and transaction.
4. Forces the specification function to fail and proves the lifecycle row/event also roll back.
5. Retries the exact request and verifies one lifecycle event and one immutable specification.
6. Reuses the same mission/idempotency identity with a changed specification and proves a conflict, without changing the original record.
7. Tests wrong login, wrong effective role, wrong UPGA context, cross-tenant reads, and the actual role grants against PostgreSQL.

Until this test exists and passes in a combined clean PostgreSQL 16 migration sequence, report the application-level atomicity as unit-tested but not PostgreSQL-live-verified.

No PREMA source, migration, branch or production configuration was changed.



## 22. Shared mission serialization lock — 2026-12-28

The next review checked the PostgreSQL advisory-lock contract across PR #629's approval writer, mission lifecycle repository, immutable specification function and RAIL revocation adapter.

### Confirmed common lock

The approval-pending lock function derives its transaction advisory key from the namespace `GENSHI_APPROVAL_PENDING_V1` plus the authenticated database scope's tenant, owner and mission identifiers. It acquires `pg_advisory_xact_lock`, so the lock is held until the surrounding transaction commits or rolls back.

The inspected PR #629 paths use this common lock as follows:
- Mission lifecycle repository transactions acquire it before the protected operation when the operation requires lifecycle serialization; mission creation uses that locked path.
- The Evidence Brief approval writer binds its authenticated session, acquires the same mission lock before the idempotency lookup and mission/pending-projection reads, and retains it through decision persistence, approval-pending transition, final currentness checks and commit.
- The immutable mission-specification SQL function acquires the same lock before checking the lifecycle row and inserting or replaying the immutable specification.
- Approval-pending registration and transition SQL functions also acquire the same lock before mutating their projection/event rows.

This gives the intended serialisation boundary for mission creation/specification, approval decisions and lifecycle changes, provided the combined deployed migration and all writers preserve the same lock function and key derivation.

### RAIL revocation remains a separate lock domain

The RAIL revocation ledger uses the shared `GENSHI_APPROVAL_REVOCATION_LOCK_V1` key derivation and acquires the exact decision's transaction advisory lock before changing its revocation row. The approval writer acquires the authority and RAIL-decision revocation locks for final currentness checks and retains them through commit. The RAIL ledger itself requires the caller's transaction client and does not begin or commit a transaction.

The mission lock and authority/RAIL revocation locks therefore protect distinct state domains. The reviewed source establishes the intended acquisition sequence in the approval writer, but the two PR branches have not been run together under PostgreSQL contention. Do not claim deadlock freedom or race-free combined operation from source inspection alone.

### Required concurrency acceptance

The combined PostgreSQL 16 suite should run concurrent lifecycle transition, approval submission, specification replay and RAIL revocation operations for the same mission/decision, as well as independent sibling missions and decisions. It must assert:
- one consistent mission lock serializes same-mission lifecycle/specification/approval operations;
- unrelated tenant/owner/mission keys do not acquire the same logical lock;
- no approval commits after the exact RAIL decision or human authority has been revoked;
- rollback and uncertain-commit paths release or discard connections safely;
- no deadlocks occur under repeated mixed-order contention, with bounded lock/statement timeouts and a captured PostgreSQL deadlock report on failure.

This is a source-level lock-contract finding and test requirement, not a combined PostgreSQL concurrency result. No PREMA code or migration was changed.



## 23. Conditional mission-lock / execution-permit lock-order risk — 2026-12-28

The prior version of this section incorrectly described the lock-order inversion as confirmed. The reviewed source establishes the two acquisition orders at the controller/writer boundary, but does **not** establish that the injected resume-claim adapter actually takes the mission advisory lock. The deadlock is therefore a credible, high-priority integration risk, not yet a reproduced or fully proven defect.

### Established source facts

**Approval submission/replay path — `evidence-brief-approval-writer.mjs`:**
1. Begin transaction and bind the authenticated PREMA session.
2. Acquire `prema_genshi_lock_approval_pending_v1(mission_id)`.
3. Read idempotency and mission/approval state; resolve and persist the approval decision and pending transition.
4. Acquire canonical exclusive AUTHORITY and RAIL_DECISION advisory transaction locks.
5. Revalidate authority and RAIL currentness, then commit.

**Human-approved resume path — `langgraph-mission-resume.mjs` plus `evidence-brief-approval-execution-permit-postgres.mjs`:**
1. Acquire canonical shared session-level advisory locks for AUTHORITY and RAIL_DECISION on a dedicated checked-out PostgreSQL client.
2. Revalidate approval currentness while those shared locks are held.
3. Call the injected `claimMissionResume` adapter.
4. Keep the shared execution permit locks through graph execution and durable settlement.

The execution-permit helper uses `pg_try_advisory_lock_shared` (session-level shared locks); the approval writer uses `pg_advisory_xact_lock` (transaction-level exclusive locks). They intentionally conflict on the same canonical keys.

The mission lifecycle migration states that mission writes must acquire `prema_genshi_lock_approval_pending_v1(mission_id)` first. However, PR #629's resume controller accepts `claimMissionResume` as an injected dependency, and the inspected PR files do not include a concrete PostgreSQL claim adapter proving that it calls this lock function. The lifecycle repository's own transaction wrapper does acquire the mission lock for its implemented mutation paths, but that does not prove the separately injected resume-claim adapter uses that repository or wrapper.

### Conditional wait cycle

If the production `claimMissionResume` adapter mutates mission lifecycle/approval state under the required mission advisory lock, this interleaving is possible:

- Resume path holds shared AUTHORITY/RAIL execution locks, then waits for the mission lock.
- Approval writer holds the mission lock, then waits for exclusive AUTHORITY/RAIL locks.
- Each waits for a lock held by the other.

If the claim adapter does not acquire the mission lock, this particular cycle is not established; that would instead raise a separate lifecycle-serialization and contract-compliance question. A short claim transaction releasing its mission lock before graph execution does **not** by itself eliminate the cycle: the wait can occur during the claim call while the shared execution permit remains held.

### Required evidence before classifying or closing the risk

1. Identify the concrete production `claimMissionResume` implementation and trace its full transaction, lock, row-lock and commit sequence.
2. Confirm whether it calls `prema_genshi_lock_approval_pending_v1`, directly or through the lifecycle repository.
3. Inspect all authority and RAIL revocation paths for any reverse acquisition involving mission locks.
4. Add a real PostgreSQL 16 two-session test. Force resume to hold the shared execution permit while claim waits on the mission lock; concurrently force approval submission/replay to hold the mission lock and wait for the exclusive revocation lock. Assert bounded completion or capture a deterministic deadlock report and prove the selected remediation removes the cycle.
5. Cover approval replay, competing resume claims, authority revocation, RAIL decision revocation, rollback, connection loss and lease recovery.

### Resume-claim implementation and test evidence

- `langgraph-mission-resume.mjs` receives `claimMissionResume` as a required injected function; it does not implement its SQL or transaction.
- The PR #629 resume-controller unit tests use in-memory/fake `claimMissionResume` callbacks. They verify claim ordering relative to graph invocation and fail-closed behavior, but cannot establish PostgreSQL advisory-lock use or lock ordering.
- The inspected `mission-lifecycle-postgres.mjs` implements its own transaction wrapper and mission-lock path for repository mutations, but exposes no `claimMissionResume` implementation in the inspected file.
- GitHub code search on the repository default branch did not locate a concrete `claimMissionResume` implementation. This is not proof that no external composition adapter exists; the production composition root and deployment wiring still need inspection.
- Therefore the immediate integration gate is to identify and review the exact adapter passed to `createGenshiLangGraphResumeController`, including the same PostgreSQL database/pool used by the permit and revocation writers.

### Runtime composition trace — additional evidence

The PR #629 changed-file inventory includes `lib/genshi/agents/evidence-brief-runtime.ts`, `lib/genshi/langgraph-mission-resume.mjs`, and composition/controller tests, but no concrete PostgreSQL `claimMissionResume` adapter or deployment composition root for that dependency.

The runtime factory's input contract requires callers to supply `claimMissionResume`, `settleMissionResume`, and `acquireHumanApprovalExecutionPermit` as functions. It forwards those dependencies into the resume controller; it does not construct them from a PostgreSQL pool or repository itself.

The composition test `scripts/test-genshi-evidence-brief-runtime-composition.cjs` supplies:
- `claimMissionResume = async () => ({ claimed: true })`
- `settleMissionResume = async () => ({ settled: true })`
- `acquireHumanApprovalExecutionPermit = async () => ({ assertValid, release, signal })`, with no database interaction.

The test verifies dependency forwarding and guarded runtime composition. It does not prove that a production composition root supplies PostgreSQL-backed implementations, uses the same database/pool as the approval writer, or follows a common lock order. The separate resume-controller tests exercise the controller with injected callbacks; they do not close this adapter gap.

**Engineering conclusion:** the PR #629 runtime is a governed composition boundary, not a complete operational resume persistence implementation. The next required artifact is a concrete adapter contract/implementation (or an explicit external integration reference) for atomic claim, fenced settlement, and execution permit acquisition, together with a single-database identity/lock-order proof. Do not infer operational readiness from the factory's mandatory dependency checks.

### Candidate ordering to evaluate

A promising design is to make resume claim and approval mutation follow the same outer order: **mission lock, then authority/RAIL lock(s)**. For resume, this may mean acquiring the mission lock in the claim transaction before acquiring the shared execution permit, completing the fenced claim only after permit validation, then committing before graph execution. The implementation must avoid holding a database transaction for the graph runtime, must safely roll back or recover the claim if permit acquisition fails, and must retain the permit through execution and settlement. This is a design candidate, not an approved implementation.

**Status:** conditional lock-order risk identified; concrete claim-adapter lock path not yet verified; no PostgreSQL reproduction; no remediation implemented. Do not describe this as a confirmed deadlock or as deadlock-free.

No PREMA source, migration or PR was modified.



### Exact resume-controller ordering — 2026-12-28

A further read of PR #629's exact head confirms the resume-side ordering directly in `lib/genshi/langgraph-mission-resume.mjs`:

1. When human approval is required, call `acquireHumanApprovalExecutionPermit(...)`.
2. Validate the returned permit with `approvalPermit.assertValid()`.
3. Only after permit acquisition, call `claimMissionResume(...)`.
4. Retain the permit through checkpoint inspection, graph invocation and durable settlement; release it after confirmed settlement (or through the relevant failure/recovery path).

The permit implementation in `lib/genshi/agents/evidence-brief-approval-execution-permit-postgres.mjs` obtains shared session-level advisory locks for the authority and RAIL decision before returning. The approval writer's exclusive transaction locks conflict with those same keys.

This removes ambiguity about the controller's order: **execution permit precedes the injected claim**. It does not remove the remaining uncertainty about the claim adapter. If that adapter acquires the mission lock, the conditional wait cycle described above is directly applicable. If it does not, the cycle is not proven, but the adapter still needs to demonstrate the required mission serialization and atomic claim semantics.

The runtime composition contract in `lib/genshi/agents/evidence-brief-runtime.ts` declares the three functions as mandatory caller-supplied dependencies and forwards them to the resume controller. The composition test supplies in-memory callbacks. The PR #629 changed-file inventory contains no concrete PostgreSQL resume-claim or settlement adapter and no production composition root wiring those dependencies.

**Updated conclusion:** controller lock ordering is source-confirmed; production adapter identity, transaction and mission-lock behaviour remain unverified. No deadlock reproduction has been run, and no remediation is implemented. The next gate remains identification of the exact production adapters and their shared pool/database identity, followed by a real PostgreSQL 16 concurrency test.


## 24. Resume persistence adapter and execution-permit composition — 2026-12-28

### What the exact PR #629 source now establishes

The PR #629 changed-file inventory contains the GENSHI runtime, resume controller, resume-controller tests, composition test, mission lifecycle repository, and the cancellation/resume-fence migration. It does not contain a PostgreSQL `claimMissionResume` or `settleMissionResume` adapter, nor a production deployment composition root wiring those dependencies.

The runtime factory `createGenshiEvidenceBriefRuntime` declares `claimMissionResume`, `settleMissionResume`, and `acquireHumanApprovalExecutionPermit` as mandatory caller-supplied functions. It validates that they are functions and forwards them to the resume controller; it does not construct the claim or settlement adapters from a pool or repository.

The composition test supplies in-memory callbacks for all three dependencies. Its assertions prove that the same callbacks are forwarded to the resume controller. They do not establish PostgreSQL persistence, pool identity, database-role identity, or deployment wiring.

### Existing PostgreSQL permit provider is real source, but still externally composed

PR #629 includes `evidence-brief-approval-execution-permit-postgres.mjs`, which implements shared session-level advisory locks for the exact human authority and RAIL decision. It:
- accepts a caller-supplied PostgreSQL pool and checks out a dedicated client;
- derives canonical authority and RAIL lock keys;
- acquires the shared locks in sorted key order;
- verifies current approval state while both locks are held;
- retains the locks until explicit release, destroying an uncertain connection rather than returning it to the pool.

The provider does not acquire the mission approval-pending lock. Its pool is an injected dependency, so the runtime factory alone does not prove it is the same database/pool identity used by the mission claim and approval writer.

### Resume migration boundary

The inspected PR #629 migration `0038_prema_genshi_cancelled_mission_resume_fence.sql` adds cancellation fencing and the transaction-bound `prema_genshi_revoke_mission_resume_v1` function. That function acquires the canonical mission approval-pending lock before locking/updating the resume-state row. The migration does not define the injected JavaScript `claimMissionResume` or `settleMissionResume` adapters.

The lifecycle repository's own `runTransaction` path and mission-lock behaviour cover its implemented lifecycle mutation methods. They do not, by themselves, prove that the separately injected resume claim/settlement functions use that repository.

### Refined integration conclusion

- PostgreSQL execution-permit provider: **implemented as a reusable adapter**, with its pool and production composition still externally supplied.
- PostgreSQL resume claim adapter: **not present in the reviewed PR #629 changed-file set or composition test**.
- PostgreSQL durable settlement adapter: **not present in the reviewed PR #629 changed-file set or composition test**.
- Production composition and common database identity: **not verified**.
- Lock-order risk: **conditional and not reproduced**. The controller acquires the shared authority/RAIL permit before calling the injected claim. If that claim then takes the mission lock, it can wait while holding the permit, while approval submission holds the mission lock and waits for the exclusive authority/RAIL lock. The concrete claim adapter is still required to determine whether this cycle exists.

### Required next implementation gate

1. Locate the actual production composition root or explicitly establish that it does not yet exist.
2. Define the claim and settlement adapters against the existing PREMA resume-state schema and lifecycle lock contract; do not create a second COVERT PULSE or GENSHI-specific ledger.
3. Ensure both adapters validate the expected PostgreSQL login/effective role and authenticated tenant/owner/principal/actor scope on the same transaction client used for state changes.
4. Resolve a single lock order across mission serialization and authority/RAIL revocation. Do not simply move lock acquisition without analysing permit expiry, rollback, claim recovery, and revocation races.
5. Add PostgreSQL 16 tests for atomic claim, fencing token monotonicity, exact replay, competing claims, stale settlement rejection, cancellation/revocation, connection loss, pool hygiene, and the contested two-session approval/resume interleaving.
6. Verify the production runtime supplies the PostgreSQL claim, settlement and permit adapters from the intended database boundary before assigning an operational status.

No PREMA source, migration, production configuration, or deployment was changed by this documentation review.


## 25. Correction — existing PostgreSQL resume repository located — 2026-12-28

The previous Section 24 conclusion that the PostgreSQL resume claim and settlement adapters were absent was too broad. A repository implementation already exists at `lib/genshi/langgraph-mission-resume-postgres.mjs` on the reviewed PR #629 head. It is not listed among PR #629's changed files because it is pre-existing source, not newly added by that PR. Section 24 should be read with this correction.

### Existing implementation

`createGenshiPostgresMissionResumeRepository({ pool, leaseMs, createLeaseRef })` exposes:
- `claimMissionResume`;
- `settleMissionResume`;
- `markMissionPaused` and caller-transaction `markMissionPausedInTransaction`;
- expired-lease listing and `recoverExpiredMissionResume`.

The claim and settlement paths use the supplied pool, open their own transactions, acquire `prema_genshi_lock_approval_pending_v1(mission_id)` before resume-state operations, and update the approval-pending projection in the same transaction. Claim generates an opaque lease token, stores only domain-separated hashes through the SQL API, and returns a monotonically increasing generation as the fence token. Settlement checks the exact persisted approval decision, uses the lease/correlation fence, and rejects stale or expired workers. Recovery reclaims an expired lease, inspects the checkpoint outside the SQL transaction, then reacquires the mission lock for settlement.

The repository therefore **does** implement the PostgreSQL claim/settlement adapter contract. It must be reused and reviewed, not duplicated.

### What its existing tests prove — and do not prove

`lib/genshi/langgraph-mission-resume-postgres.test.mjs` is included in the GENSHI validation workflow. It imports the repository implementation and exercises claim, settlement, idempotency, recovery, mission locking and checkpoint fencing through a hand-written `fakePool`/fake client. Its migration checks read SQL source and assert expected constructs.

This is useful repository-level adapter testing, but it is **not a live PostgreSQL test**: the test constructs no `pg.Pool`, opens no real database connection and executes no migration. The reviewed workflow runs this test with Node's test runner, but no dedicated resume-repository PostgreSQL 16 live test was found in the inspected PR #629 changed-file inventory or the inspected GENSHI workflow command.

### Remaining authenticated database boundary

The repository module's documented contract says its supplied pool must already be a PREMA-authenticated, tenant/owner-scoped runtime pool. The implementation accepts that pool and trusted `checkpointScope` as injected inputs. It does not itself:
- require or verify an explicit expected PostgreSQL `session_user` / `current_user` pair;
- bind a UPGA bearer token on the checked-out transaction client;
- compare the database-derived tenant/owner/principal/actor identity with the supplied trusted scope;
- prove that the pool is the same database identity used by the approval writer and execution-permit provider.

The SQL functions and RLS policies derive tenant/owner scope from authenticated PREMA database context, which is the correct direction, but the JavaScript adapter's trust boundary depends on the composition supplying a correctly authenticated and appropriately restricted pool. That deployment composition is not present in the reviewed PR #629 changed-file set and has not been verified here.

### Updated engineering conclusion

- PostgreSQL resume claim/settlement repository: **implemented in existing source**.
- Adapter-level fake-client tests: **implemented and included in GENSHI validation**.
- Real PostgreSQL 16 execution of this repository's claim/settlement/recovery paths: **not established by the inspected test**.
- Explicit database login/effective-role verification and UPGA session binding on each claim/settlement transaction: **not implemented inside this repository adapter; required from a trusted wrapper/composition or a narrowly designed adapter enhancement**.
- Production composition and shared database/pool identity with the approval writer and execution permit: **not verified**.
- Conditional lock-order risk: **now more concrete**. The existing claim repository explicitly acquires the mission lock. The resume controller acquires the shared authority/RAIL execution permit before invoking this repository. Therefore the previously described wait cycle is source-supported if the production runtime composes these existing adapters with the existing PostgreSQL permit provider against the same database and conflicting keys. A real two-session PostgreSQL reproduction is still required before calling it a reproduced deadlock. Do not label the system deadlock-free.

### Correct next engineering step

Do not write another claim/settlement adapter. Establish the canonical composition boundary and database identity first, then resolve the lock order across the existing repository, execution-permit provider and approval writer. Add real PostgreSQL 16 integration tests using dedicated expected login/effective-role identities and authenticated UPGA session binding. The test must reproduce the resume-permit → mission-lock and approval mission-lock → exclusive-authority/RAIL-lock interleaving with bounded timeouts, then prove the chosen ordering avoids the cycle without weakening revocation guarantees or fencing.

No PREMA source, migration, runtime composition, production configuration or deployment was changed by this correction.


## 26. Lock-order source trace and remediation constraints — 2026-12-29

The exact PR #629 source was traced across the resume controller, PostgreSQL resume repository, execution-permit provider, approval writer and RAIL revocation ledger.

### Confirmed source acquisition order

**Human-approved resume path**
1. `createGenshiLangGraphResumeController` calls `acquireHumanApprovalExecutionPermit` before `claimMissionResume`.
2. The PostgreSQL execution-permit provider checks out a dedicated pool client and obtains shared session-level advisory locks for the canonical AUTHORITY and RAIL_DECISION keys (sorted numerically).
3. It validates current approval state while holding those shared locks and retains the client/locks through graph execution and durable settlement.
4. The existing `createGenshiPostgresMissionResumeRepository` claim path opens a separate pool transaction, then calls `prema_genshi_lock_approval_pending_v1(mission_id)` before the claim SQL function.

**Approval submission path**
1. The approval writer begins its transaction and binds the authenticated PREMA session.
2. It obtains `prema_genshi_lock_approval_pending_v1(mission_id)`.
3. It performs idempotency and mission/projection reads and writes.
4. Its final authority-currentness check calls `acquireGenshiHumanApprovalRevocationLocks`, obtaining exclusive transaction-level AUTHORITY and RAIL_DECISION locks in sorted numeric order, retained through COMMIT.

The shared execution locks and exclusive approval locks use the same canonical keys and PostgreSQL advisory lock conflict domain. The mission lock is a distinct transaction advisory lock.

### Deadlock cycle supported by source

If the resume controller is composed with these existing PostgreSQL providers against the same PostgreSQL lock domain, the following wait cycle is possible:

- Resume session holds shared AUTHORITY/RAIL lock and its claim transaction waits for the mission lock.
- Approval transaction holds the mission lock and waits for exclusive AUTHORITY/RAIL lock.

This is no longer merely a hypothetical missing-adapter concern: the repository claim implementation and both sides of the conflicting acquisition order exist in reviewed source. However, the production composition and common database/pool identity remain unverified, and no two-session PostgreSQL reproduction has been run. Therefore classify it as a **source-confirmed conditional deadlock cycle; production occurrence and runtime composition unverified**. Do not state that a deadlock was observed or that the deployed system is affected.

### Remediation constraints — no code change authorised by this review

A simple reordering is not yet safe to implement:
- Moving the approval writer's exclusive locks before the mission lock could align it with resume's AUTHORITY/RAIL-before-mission order, but every authority and RAIL revocation writer must be audited for cycles with mission/lifecycle locks and for consistent multi-key ordering.
- Moving the resume claim before permit acquisition would remove the direct wait cycle, but creates a claimed RESUMING lease while authority/RAIL currentness is not yet protected. Permit acquisition failure then requires a safe, atomic release/rollback path that cannot overwrite cancellation, expiry, revocation or a competing recovery claim.
- Holding a PostgreSQL transaction/mission lock across graph execution is not acceptable; the graph runtime must not keep a database transaction open.
- Any fix must preserve the permit through execution and durable settlement, exact authority/RAIL revocation exclusion, lease-generation fencing, cancellation, uncertain-commit recovery, bounded waits and pool hygiene.

### Required evidence before selecting the fix

1. Identify the production composition root and prove whether claim, settlement, permit and approval writer share the same database and lock-key domain.
2. Audit every call site of `acquireGenshiHumanApprovalRevocationLocks`, `prema_genshi_lock_approval_pending_v1`, and the RAIL decision lock helper, including authority revocation, RAIL revocation, approval, cancellation, recovery and lifecycle writers.
3. Add a real PostgreSQL 16 two-session test with deterministic barriers: resume acquires shared execution locks; approval acquires mission lock; resume attempts mission lock; approval attempts exclusive execution lock. Assert bounded completion after the selected remediation and preserve a negative-control deadlock reproduction in an isolated disposable schema if PostgreSQL's deadlock detector is expected to report it.
4. Add permutations for same and different missions, shared authority/different RAIL decisions, same RAIL decision/different missions, authority revocation, RAIL revocation, cancellation, lease expiry/recovery, rollback, connection loss and uncertain commit.
5. Run the complete GENSHI validation and PostgreSQL 16 integration workflow on the exact combined head; inspect job logs and test assertions, not merely workflow wiring.

The existing `langgraph-mission-resume-postgres.test.mjs` is a fake-client test. The GENSHI workflow runs it as a Node test, but the inspected workflow contains no dedicated live PostgreSQL resume-claim/settlement contention test. Existing live RAIL and authority lifecycle suites are relevant but do not prove this cross-domain lock-order interleaving.

No PREMA source, SQL migration, runtime composition, production configuration or deployment was changed by this source trace.


## 27. PostgreSQL 16 live-test coverage correction and revocation lock-order audit — 2026-12-29

### Correction: the resume repository has a real PostgreSQL 16 live test, and CI wires it

The earlier statement that no live PostgreSQL resume repository test existed was incorrect. The exact PR #629 tree contains `scripts/test-genshi-mission-resume-postgres-live.test.mjs`. The exact PR #629 `.github/workflows/ci.yml` runs it in the step named `GENSHI durable mission-resume leases and crash reconciliation against PostgreSQL 16`, supplying both `PREMA_GENSHI_RESUME_POSTGRES_RUNTIME_URL` and `PREMA_GENSHI_RESUME_POSTGRES_OWNER_OTHER_URL`.

The live test uses actual `pg.Pool` connections and verifies: claim succeeds with fence generation 1; a competing unexpired claim fails; same mission identifier is hidden from another owner; expiry is discovered; ordinary claim cannot bypass checkpoint reconciliation; recovery advances generation and restores PAUSED/INTERRUPTED projection; the next claim advances generation again; stale worker settlement is rejected; exact settlement succeeds; changed-checkpoint replay is rejected; exact replay is idempotent; terminal approval projection retains original decision/checkpoint identity.

This is genuine PostgreSQL 16 adapter and lease/recovery coverage, not a fake-client-only test. It does **not** orchestrate the execution-permit shared advisory locks against the approval writer's mission lock and exclusive advisory locks. It therefore does not settle the cross-path lock-order question.

### Existing live revocation coverage

The exact PR #629 tree also contains live PostgreSQL 16 tests for RAIL decision revocation and human-authority lifecycle. The RAIL live test verifies permit/revocation serialization on the canonical RAIL advisory key, both ordering outcomes, lock timeout, rollback and connection loss. The human-authority live test verifies that a permit blocks authority revocation, and a combined permit blocks both authority and RAIL revocation until release. It also tests final RAIL revalidation and rollback.

These tests prove the individual revocation/permit boundaries and are wired into `.github/workflows/genshi-validation.yml`. They do not combine the resume repository's mission lock with the approval writer's mission-lock-then-exclusive-authority/RAIL sequence.

### Authority revocation ordering refinement

The PostgreSQL human-authority lifecycle repository acquires the canonical exclusive AUTHORITY and RAIL_DECISION revocation locks immediately after beginning/binding its transaction, before its idempotency row lock and authority projection `FOR UPDATE`. Its lifecycle path does not acquire the GENSHI mission approval-pending lock. The RAIL ledger acquires its exclusive RAIL_DECISION advisory transaction lock before updating the RAIL ledger row; it does not acquire the mission lock.

Thus, the direct source-supported wait cycle currently identified is specifically between:
- resume: shared AUTHORITY/RAIL execution permit → mission approval-pending lock; and
- approval submission: mission approval-pending lock → exclusive AUTHORITY/RAIL currentness locks.

The reviewed authority and RAIL revocation writers acquire the execution-domain locks first and do not then request the mission lock. No reverse mission-lock dependency was found in these reviewed revocation paths. This narrows the known cycle; it does not prove that every other lifecycle, cancellation, checkpoint or external composition path is free of a reverse dependency.

### Updated evidence classification

- PostgreSQL 16 resume claim/settlement/recovery test: **implemented and wired in CI**.
- PostgreSQL 16 authority and RAIL revocation/permit tests: **implemented and wired in GENSHI validation**.
- Combined resume-permit ↔ approval-writer mission-lock interleaving: **not yet tested**.
- Production runtime composition using the same database and canonical lock keys: **not verified**.
- Potential deadlock: **source-confirmed conditional cycle; live reproduction not yet established**.
- CI execution result: workflow wiring is verified from source; this review has not established that the exact PR #629 workflow run completed green.

### Next test should close the actual remaining gap

Add a focused PostgreSQL 16 two-session integration test using deterministic barriers and the existing canonical lock helpers. It should force the resume permit to hold the shared authority/RAIL locks, have the approval transaction hold the mission lock, let the resume claim wait for the mission lock, and then have approval request the exclusive authority/RAIL locks. Capture the PostgreSQL deadlock outcome under a bounded timeout. After selecting and implementing the safe lock order, convert this into a regression test asserting bounded completion, preserved revocation exclusion, lease fencing and no transaction held across graph execution.

Do not duplicate the existing resume or revocation test suites. Extend their real database fixture/role setup where practical, and retain all existing coverage.

No PREMA source, SQL migration, workflow, production configuration or deployment was changed by this documentation update.
