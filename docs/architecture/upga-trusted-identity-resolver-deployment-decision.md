# UPGA trusted identity resolver deployment decision

**Status:** Proposed decision record; no authority owner or provider selected.
**Scope:** COVERT PULSE integration with PREMA LATTICE UPGA and the authenticated PostgreSQL session boundary.
**Change class:** Documentation only. This record authorises no identity mapping, schema, migration, credential, role, route, or production integration.

## 1. Decision required

COVERT PULSE currently resolves an authenticated external issuer/subject and active tenant membership into an application principal containing `tenantId`, `userId`, and `role`. PREMA UPGA requires a trusted six-reference identity:

- `tenantId`
- `ownerRef`
- `principalRef`
- `actorRef`
- `authorityRef`
- `scopeRef`

PREMA's authenticated database-session binder compares the first four references on the checked-out PostgreSQL client. The UPGA request-runtime validates all six references and marks the resulting request context as issued by its in-process boundary.

The missing deployment dependency is the implementation supplied to UPGA's `resolveTrustedIdentity(request)` injection. The inspected UPGA request-runtime composes and validates this dependency; it does not authenticate the request or determine the canonical identity mapping. The authenticated-session issuer similarly consumes the issued UPGA context; it does not supply an upstream identity authority.

A deployment must therefore select and govern the resolver's authentication source, canonical identity authority, COVERT-to-UPGA mapping semantics, authority derivation, and scope derivation before COVERT can use PREMA authenticated database sessions for protected retention operations.

## 2. Verified source constraints

1. The COVERT PULSE tenant-principal boundary returns application `tenantId`, `userId`, and `role`; it does not establish UPGA owner, principal, actor, authority, or scope references.
2. An application tenant ID is not automatically the canonical UPGA tenant reference. An application user ID is not automatically an UPGA principal or owner reference. A role string is not an authority or scope reference.
3. UPGA's `createUpgaRequestRuntime` requires an injected `resolveTrustedIdentity` and `getPostgresPool`. Its lifecycle boundary validates the exact six-field output but does not authenticate the request.
4. The UPGA lifecycle context's in-process marker proves that the context passed through that composition boundary. It does not independently prove that the injected resolver authenticated the correct person or selected the correct mapping.
5. PREMA's database-session binder compares tenant, owner, principal, and actor on the same checked-out database client. The six-field UPGA identity remains necessary even though the current binder compares four dimensions.
6. PREMA PR #597 and PR #629 remain draft and unmerged in the inspected repository state. The authenticated database-session design is gated and not approved for production use. Their source contracts are not operational deployment evidence.

## 3. Candidate ownership models

No option is selected by this record.

### Option A — UPGA-owned canonical identity authority

UPGA owns canonical tenant, owner, principal, actor, authority, and scope identity semantics. A deployment-owned adapter authenticates the incoming request using an approved identity provider and resolves the authenticated subject through UPGA's governed identity and membership records.

**Advantages:** One canonical identity model for PREMA consumers; consistent actor and scope semantics; avoids each product inventing cross-platform identity rules.

**Questions:** Who governs canonical identity records and account linking? What is the authoritative authentication proof? Which service may create, link, suspend, revoke, or transfer mappings? How are migrations and recovery handled?

### Option B — External identity-provider-backed mapping authority

A separately governed identity/mapping service owns provider-subject linking and resolves provider-authenticated subjects to canonical UPGA references. UPGA consumes a signed or otherwise authenticated resolver result under a narrowly defined contract.

**Advantages:** Clear separation between authentication and canonical platform identity; potentially supports multiple providers without coupling UPGA to provider-specific APIs.

**Questions:** Which component owns the canonical records? How are signed results, key rotation, revocation, freshness, tenant switching, and account recovery governed? How is the mapping service prevented from asserting authority or scope beyond its mandate?

### Option C — Product-owned identity registry with canonical UPGA translation

COVERT PULSE owns its product membership and user lifecycle. A governed translation service maps those product identities to canonical UPGA references, without treating product IDs or roles as canonical identity.

**Advantages:** Preserves product autonomy and customer-specific membership lifecycle.

**Questions:** Who approves cross-product identity linking? How are duplicate people, tenant transfers, owner semantics, delegated access, actor type, and revocation synchronised? How is authority kept separate from product roles?

## 4. Mandatory decision criteria

Any selected model must demonstrate:

- An identified authentication protocol and trusted server-side proof; no identity or authority from browser-controlled headers, query parameters, or request bodies.
- A single accountable owner for each canonical identity dimension and its lifecycle.
- Explicit, versioned mapping semantics for product tenant/user to canonical tenant/owner/principal/actor references.
- Explicit actor classification and controls preventing agents or services from being represented as human reviewers.
- Authority and scope derived from governed records or policy, never inferred from a product role string.
- Fail-closed handling of missing, ambiguous, stale, revoked, conflicting, cross-tenant, or not-yet-effective mappings.
- Defined account linking, unlinking, tenant transfer, suspension, revocation, recovery, and audit semantics.
- Concurrency-safe membership and authority changes, including downgrade/revocation races with protected actions.
- A resolver result bound to the authenticated request and suitable for the UPGA issued-context boundary.
- Independent tests proving callers cannot select or forge canonical references and cannot obtain another tenant's context.
- Security/privacy review and explicit approval by the accountable identity and platform owners.

## 5. Required decisions and accountable approvals

Before implementation, record named accountable roles (not merely engineering implementers) for:

1. Canonical identity authority and ownership.
2. Authentication provider/protocol and proof validation.
3. Product-to-platform account-linking policy.
4. Owner, principal, and actor semantics.
5. Authority and scope derivation and policy ownership.
6. Membership/authority revocation ordering and freshness.
7. Operational custody of resolver credentials, signing keys, and database issuer credentials.
8. Incident response, recovery, audit, and data-protection review.

The approving authority must select one ownership model, or explicitly approve a hybrid with non-overlapping responsibilities. Engineering must not infer approval from an existing interface, a successful unit test, or a merged code change in an unrelated PR.

## 6. COVERT PULSE retention integration gate

Until the decisions above are approved and the selected resolver is implemented and independently verified:

- Do not map COVERT `tenantId`, `userId`, or `role` directly onto UPGA references.
- Do not create a mapping table or production identity migration.
- Do not provision broker logins, role memberships, issuer credentials, or production database pools.
- Do not implement or connect the retention PostgreSQL adapter.
- Do not mount customer-facing authenticated routes or process real customer data through this boundary.
- Continue only with synthetic, non-production contract tests and documentation that cannot grant authority or access.

After approval, the implementation sequence is: resolver adapter and mapping contract; synthetic positive/negative and revocation-race tests; PREMA authenticated-session integration on a non-production PostgreSQL 16 environment; retention repository adapter; RA-01–RA-12 conformance and recovery tests; independent security/privacy review. Production migrations and deployment remain separate explicit approvals.

## 7. Current disposition

**Unresolved:** identity ownership model, authentication provider/protocol, canonical mapping source, owner/principal/actor semantics, authority/scope derivation, revocation ordering, deployment configuration.

**Implemented elsewhere as contracts:** COVERT application principal resolution; UPGA six-reference request-context validation; PREMA four-reference authenticated database-session binding; UPGA-to-PREMA issuer composition.

**Not established:** a production trusted identity resolver, COVERT-to-UPGA mapping, production issuer login, production authenticated database session, retention PostgreSQL adapter, or live PostgreSQL 16 acceptance.

This record preserves the gap explicitly. It does not select an owner or authorise implementation of a privileged identity boundary.
