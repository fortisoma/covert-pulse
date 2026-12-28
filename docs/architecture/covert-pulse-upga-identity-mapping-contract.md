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



## 15. PREMA migration CI coverage and explicit execution order — 2026-12-28

A direct comparison of the exact PREMA PR #597 and PR #629 heads' `.github/workflows/ci.yml`, migration directories, and test-script filenames refines the earlier migration-lineage concern.

### What the PostgreSQL 16 CI workflow actually does

The workflow does not discover and apply every migration by sorting numeric prefixes. It invokes `psql --file` against individually named migration files in an explicit, hand-authored order. That means a shared numeric prefix is not, by itself, evidence that PostgreSQL or this workflow will confuse two different filenames.

The repository already contains two distinct `0001_*.sql` files in both inspected branch migration directories. This confirms that the numeric prefix is not a globally unique migration identity in the current repository convention.

### Exact-head coverage gap

The PR #597 workflow explicitly applies:
- `0052_prema_genshi_human_authority_currentness.sql`
- `0053_prema_rail_historical_decision_revocation_lookup.sql`
- `0054_prema_rail_mandate_key_execution_currentness_lock.sql`

It does **not** invoke the PR #597 file `0051_prema_genshi_immutable_approval_material.sql` in the inspected PostgreSQL 16 CI workflow.

The PR #629 workflow explicitly applies:
- `0051_prema_rail_decision_current_function_owner.sql`
- `0053_prema_genshi_approval_writer_rail_currentness_privileges.sql`
- `0054_prema_genshi_approval_authority_registry_read_privileges.sql`

It does **not** invoke the PR #629 file `0052_prema_genshi_immutable_mission_specifications.sql` in the inspected PostgreSQL 16 CI workflow.

The PR #629 scripts directory contains a dedicated source-contract test for the 0051 RAIL ownership migration. The inspected scripts directories do not contain a correspondingly named migration test for either omitted migration (PR #597 0051 immutable approval material or PR #629 0052 immutable mission specifications). This is a test-discovery observation, not proof that no indirect test exists elsewhere.

### Consequence and correction

The confirmed issue is narrower and more actionable than saying that repeated numeric prefixes necessarily break migration execution:

1. The PostgreSQL CI workflow uses explicit filenames and explicit ordering, not a generic numeric-prefix migration runner.
2. The two branches have different explicit migration sequences and dependency context; they still require a reviewed combined sequence before integration.
3. Two branch-specific migrations are absent from their respective inspected PostgreSQL 16 CI apply steps: PR #597's 0051 and PR #629's 0052. Their SQL has therefore not been exercised by those workflow steps.
4. Add exact migration-specific source tests and include both migrations in a clean PostgreSQL 16 integration sequence, after verifying prerequisites and expected role/function ownership. Do not merely append them at the end or renumber them without dependency analysis.

No migration has been applied to a production database. The exact target-environment migration ledger and schema baseline remain unavailable. The upstream workflow failures remain separately undiagnosed; this CI coverage gap is not asserted to be their cause.

**Status:** explicit CI migration-coverage gap identified; combined ordering not reconciled; no production change authorised.



## 16. PREMA migration test-discovery correction — 2026-12-28

A follow-up inspection of the exact PR-head `package.json` files and CI commands corrects the test-discovery statement in Section 15. The distinction is between (a) a test file existing, (b) a package script including it, (c) CI invoking that package script, and (d) a real PostgreSQL migration application.

### PR #597 — immutable approval material (0051)

- The exact PR #597 head contains `lib/genshi/agents/approval-material-migration.test.mjs`, a dedicated source-contract test for `db/migrations/0051_prema_genshi_immutable_approval_material.sql`.
- The PR #597 `package.json` includes that test in `test:genshi`, but not in the default `npm test` script.
- The inspected `.github/workflows/ci.yml` invokes `npm test`; it does not invoke `npm run test:genshi`. Therefore the existence of this source test does not establish that the test runs in the inspected PR CI workflow.
- The PostgreSQL 16 CI migration sequence also omits 0051. Thus neither that source-contract test nor execution of 0051 against the workflow's PostgreSQL 16 service is established by the inspected CI commands.

### PR #597 — human-authority currentness (0052)

- A dedicated source test exists at `db/migrations/0052_prema_genshi_human_authority_currentness.test.mjs` and is included in `test:genshi`.
- It is not included in the default `npm test` script, and the workflow does not invoke `test:genshi`.
- Unlike 0051, the 0052 SQL migration itself is explicitly applied in the PostgreSQL 16 CI sequence. Its live SQL application is therefore covered by that step, while the dedicated source-contract test is not shown to run in CI.

### PR #629 — RAIL current-function owner (0051)

- A dedicated source-contract test exists at `scripts/test-rail-decision-current-function-owner-migration.test.mjs`.
- It is included in the default `npm test` script, which the inspected workflow invokes.
- The SQL migration is also explicitly applied in the PostgreSQL 16 CI sequence. This migration therefore has both source-contract test inclusion in the CI test command and explicit PostgreSQL 16 application in the inspected workflow.

### PR #629 — immutable mission specifications (0052)

- The exact changed-file list contains `db/migrations/0052_prema_genshi_immutable_mission_specifications.sql`, but no dedicated migration source-contract test was found in that PR's changed-file list or package test-script references.
- The migration is omitted from the inspected PostgreSQL 16 CI apply sequence.
- The available evidence therefore establishes neither a dedicated migration source test wired into CI nor PostgreSQL 16 execution for this migration. This remains a bounded search result, not proof that no indirect test exists anywhere in the repository.

### Corrected conclusion

The exact CI coverage matrix is:

| PR / migration | Dedicated source test exists | Included in invoked `npm test` | Explicit PG16 apply in CI |
|---|---:|---:|---:|
| #597 / 0051 immutable approval material | Yes | No | No |
| #597 / 0052 human-authority currentness | Yes | No | Yes |
| #629 / 0051 RAIL current-function owner | Yes | Yes | Yes |
| #629 / 0052 immutable mission specifications | Not found | No | No |

The next safe PREMA improvement is to wire the PR #597 migration source tests into a CI-invoked test command, add a dedicated source-contract test for PR #629 0052, and then exercise the omitted SQL migrations in a reviewed clean PostgreSQL 16 sequence after prerequisite and ownership analysis. This does not authorise modifying either PREMA PR or applying any migration to a production environment.

This coverage analysis remains separate from the upstream workflow failures: unavailable PREMA job logs still prevent attribution of those failures to any migration or test gap.



## 17. PR #629 GENSHI migration prerequisite gap — 2026-12-28

A further dependency inspection of the exact PR #629 head shows why its omitted 0052 migration must not simply be appended to the existing PostgreSQL 16 sequence.

### Migration prerequisites

The SQL for `0052_prema_genshi_immutable_mission_specifications.sql` references:
- `public.prema_genshi_mission_lifecycle`;
- `public.prema_genshi_lock_approval_pending_v1(text)`;
- `public.prema_genshi_get_mission_lifecycle_v1(text)`;
- the governed `prema_genshi_approval_provisioner` capability and approval-writer principal registry.

The inspected predecessor migrations establish these dependencies:
- `0034_prema_genshi_approval_pending_projection.sql` and `0035_prema_genshi_approval_pending_privileges.sql` establish the approval-pending projection/privilege boundary.
- `0036_prema_genshi_mission_lifecycle.sql` defines the lifecycle tables and lifecycle/approval-lock functions.
- `0037_prema_genshi_mission_lifecycle_privileges.sql` grants the narrowly scoped lifecycle function capabilities to the approval provisioner.

The PR #629 PostgreSQL 16 workflow applies 0031, 0032 and 0033, but the inspected explicit sequence does not invoke 0034, 0035, 0036 or 0037. It therefore lacks the visible prerequisite chain needed by 0052. Adding 0052 alone would be an unsafe test edit and may fail on missing relations/functions or leave an incomplete privilege boundary.

### Contrast with PR #597

The PR #597 PostgreSQL 16 workflow explicitly applies 0034, 0035, 0036, 0037 and 0038 before its 0052–0054 sequence. Its omitted 0051 immutable-approval-material migration references the lifecycle table and approval-pending lock introduced in that earlier chain. This makes a reviewed insertion of 0051 after its actual prerequisites a plausible CI improvement, but it still requires execution-order and ownership verification; no change to PREMA CI is made here.

### Safe next engineering action

For PR #629, first reconcile why the workflow's GENSHI sequence stops at 0033 while the branch contains the later lifecycle migrations. Review the complete dependency graph and role/trigger ownership for 0034–0037, then decide whether those migrations belong in this workflow's canonical PG16 sequence. Only after that should 0052 be placed and tested. The sequence must be run from a clean PostgreSQL 16 database, with the relevant migration-specific source tests and live GENSHI acceptance suites.

This is a confirmed CI prerequisite-coverage gap in the inspected workflow, not a confirmed SQL defect and not an explanation for the upstream failed runs. The missing PREMA job logs still prevent diagnosis of those failures. No PREMA workflow, migration, role or production environment was changed by this investigation.
