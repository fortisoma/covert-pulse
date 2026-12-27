# COVERT PULSE session architecture review findings

**Status:** Proposed review findings; not an approval, penetration test or independent security audit.
**Reviewed head:** `a5850f7a9df6ff360bf4ab8a4d0a3debb3cd39a0`
**Scope:** Provider-neutral session lifecycle contract, session security policy decision record and session-store technical design.
**Implementation status:** No session store, provider adapter, issuance flow or authenticated customer route is implemented or authorised.

## 1. Purpose

This review checks whether the three proposed session documents are sufficiently explicit to support a later implementation decision. It identifies design questions that should be closed before policy approval or implementation. It does not assert that an exploit exists, and it does not replace implementation review, PostgreSQL integration testing, operational exercises or independent security assessment.

## 2. Findings requiring resolution

### SR-01 — Emergency digest-key compromise procedure is underspecified

**Priority:** High  
**Evidence:** The lifecycle contract requires key identifiers to select one digest key and unknown/retired identifiers to fail closed. The policy record calls for emergency compromise procedures. The technical design lists active, overlap, retirement and emergency-compromise key lifecycle as items to specify, but does not define the emergency sequence.

**Risk:** An operator may know that a key is compromised without having a tested, unambiguous way to invalidate all credentials derived under it, prevent accidental fallback to that key, and restore service safely.

**Required design decision and controls:**
1. Define a key-state machine (for example: pending, active, verification-only overlap, retired, compromised) and permitted transitions.
2. Define who can declare compromise, who can authorise emergency invalidation, and how those actions are authenticated, audited and, where appropriate, subject to dual control.
3. On compromise, deny the affected key identifier immediately through an independently controlled key-state/epoch mechanism; never trial another key for the same presented token.
4. Require fresh authentication and issuance under a new key generation. Do not transparently re-sign or migrate credentials whose raw secrets are unavailable.
5. Define KMS/secret-service access separation, rotation evidence, alerting, recovery tests and how the procedure behaves when the key service is unavailable.

**Acceptance evidence:** A non-production exercise proves that a compromised key ID is rejected, unaffected keys behave as specified, no old-key fallback occurs, all affected sessions require reauthentication, and the action is auditable without exposing key material.

### SR-02 — Restore epoch needs explicit consistency and anti-rollback semantics

**Priority:** High  
**Evidence:** The technical design correctly states that a database-local counter can roll back with the database backup and proposes an independently durable authority. It does not yet define the consistency guarantees required when verifiers read that authority or how stale caches are prevented from accepting pre-restore sessions.

**Risk:** An independently stored epoch is not sufficient if an application instance can continue using a stale value after recovery, or if the authority itself can be rolled back or ambiguously restored.

**Required design decision and controls:**
1. Identify the independent trust anchor and its administrative/security boundary; document why it cannot be rolled back by restoring the session database or its ordinary backups.
2. Specify read consistency and cache semantics. Authentication must not accept an epoch value older than the latest committed invalidation. If a strongly consistent read is unavailable, define a bounded and fail-closed invalidation protocol with explicit maximum exposure.
3. Define epoch advancement as an idempotent, auditable operation with a unique recovery event identifier and a durable confirmation step.
4. Require every serving instance to fail closed when it cannot establish an acceptable current epoch or detect that its cached epoch is stale.
5. Test partial restore, region failover, delayed replication, process restart, stale cache, control-plane outage and uncertain epoch-advance outcomes.

**Acceptance evidence:** A controlled restore exercise demonstrates that no pre-restore credential is accepted by any application instance after traffic is re-enabled, including instances with pre-existing process state or stale caches.

### SR-03 — Administrative revocation authority and tenant scope need a precise model

**Priority:** High  
**Evidence:** The policy record proposes an authorised security-administrator capability to revoke sessions for a user or tenant and calls for least privilege, audit and review. The technical design lists administrative/security revocation but leaves the exact authority model open. The session family is bound to an external identity, not to a tenant.

**Risk:** “Revoke sessions for a tenant” is ambiguous when one external identity may have memberships in multiple tenants. A tenant administrator could unintentionally gain global account/session control, or an intended tenant-specific action could fail to prevent access to that tenant.

**Required design decision and controls:**
1. Separate tenant-scoped access removal (membership suspension/removal or role change, enforced on the next protected request) from global identity/session revocation.
2. Define which actor roles may revoke a session family, all sessions for an identity, or access to one tenant. Tenant-scoped authority must not silently grant cross-tenant or global identity control.
3. Define target resolution using immutable internal identity references and verified issuer/subject binding; never target by mutable email alone.
4. Define exceptional break-glass access, dual control for high-impact global actions, reason codes, ticket/incident reference, notification, post-action review and tamper-resistant audit.
5. Require reauthentication/step-up for administrative actions and ensure the grant is bound to the exact actor, target, operation and scope.
6. Make retries idempotent and ensure a partial or uncertain result is visible to the operator without falsely reporting completion.

**Acceptance evidence:** Negative tests prove a tenant administrator cannot revoke or inspect sessions belonging to another tenant or globally revoke a multi-tenant identity unless separately authorised. Positive tests prove a security administrator can execute approved global revocation with required controls and audit.

### SR-04 — Provider-revocation event trust and reconciliation need operational detail

**Priority:** Medium  
**Evidence:** The lifecycle contract requires authenticated, replay-protected back-channel events and retry/reconciliation if used. The policy record correctly leaves provider guarantees open pending provider selection.

**Risk:** A future implementation could treat an unauthenticated, duplicated, delayed or out-of-order event as authoritative, or assume provider logout is immediate when it is not.

**Required design decision and controls:**
- In the provider ADR, specify event signature/issuer/audience validation, event-ID deduplication, timestamp/expiry checks, replay window, ordering semantics, retry and dead-letter handling, reconciliation cadence and outage behaviour.
- Define the local response to provider account disablement, credential reset, MFA reset, suspected compromise and provider-side session termination separately.
- Document the maximum revocation delay the product can actually guarantee. Local application revocation remains independently enforceable.

**Acceptance evidence:** Provider-adapter tests cover forged, replayed, duplicated, delayed and out-of-order events, plus provider outage and reconciliation.

### SR-05 — Qualifying idle activity must be defined at the server boundary

**Priority:** Medium  
**Evidence:** The policy record excludes background polling, open tabs and automated refreshes. The lifecycle contract requires monotonic server-time activity updates but leaves the write cadence open.

**Risk:** If every authenticated request updates activity, polling and background traffic can keep abandoned sessions alive. Conversely, trusting a client-side “user interacted” flag as proof of human presence would overstate what the server can know.

**Required design decision and controls:**
- Define a server-side allowlist of request classes that may count as qualifying activity; explicitly exclude health checks, polling, telemetry, prefetch, retries and background refresh.
- Treat browser interaction signals as advisory only, not as authentication assurance or proof of a human.
- Specify how navigation and user-initiated read operations are distinguished from background requests, and choose a conservative fallback where intent cannot be established.
- Define the maximum activity-write throttle and the corresponding idle-expiry precision.
- Keep the atomic condition that prevents activity from reviving expired, revoked or superseded credentials.

**Acceptance evidence:** Integration tests demonstrate that background traffic cannot extend idle lifetime, qualifying application activity can extend only idle expiry, and client-supplied activity claims cannot override server-side request classification.

## 3. Cross-document consistency checks

The reviewed documents are aligned on these important boundaries:
- Identity provider and protocol remain undecided.
- Session credentials are opaque, high entropy and digest-only at rest.
- Key identifiers select one key; historical-key trial fallback is prohibited.
- Tenant and role authority comes from current membership and database checks, not the session cookie.
- Session and business runtime roles must remain separated; broad cross-domain grants are not an acceptable atomicity shortcut.
- Step-up does not renew the session and must be bound to a scoped action.
- Store outage, ambiguous state and restore uncertainty fail closed.
- Detailed audit retention is distinct from replay-prevention retention.
- No document authorises implementation or production/customer-data use.

## 4. Gate before implementation

Before session implementation is authorised:
1. Resolve SR-01 through SR-05 in the relevant policy/technical ADRs.
2. Select the identity provider and protocol through an explicit decision record.
3. Approve session lifetime, step-up, rotation, revocation, recovery, key-management and retention policies.
4. Name accountable security and operational owners for key compromise, administrative revocation and restore recovery.
5. Convert each accepted design rule into automated unit, PostgreSQL integration, concurrency and operational recovery tests.
6. Obtain explicit approval for implementation scope. A green CI run on the current platform foundation is not evidence that these future controls exist.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
