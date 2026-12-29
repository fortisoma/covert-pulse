# COVERT PULSE session security control design proposal

**Status:** Proposed controls for architecture and security review; not approved policy or implementation authority.  
**Related records:** [Review findings](./session-security-review-findings.md); [session-store technical design](./session-store-technical-design.md); [session security policy decision record](./session-security-policy-decision-record.md).  
**Identity provider/protocol:** Deliberately undecided.  
**Implementation status:** Design only. No schema, provider adapter, session store, key service integration, authenticated route or production control is implemented by this proposal.

## 1. Purpose and decision boundary

This proposal translates SR-01 through SR-05 into concrete control requirements, state transitions and acceptance evidence. It is intended to make later decisions reviewable and testable without prematurely selecting a vendor or authorising implementation.

The controls below are recommendations, not approved policy. Where a provider, key-management service, control plane, deployment topology or legal obligation materially affects the answer, the choice remains open until an explicit decision record is approved.

## 2. SR-01 — Digest-key lifecycle and emergency compromise

### 2.1 Key states

A key identifier should have exactly one authoritative state:

- **PENDING:** provisioned and tested but not permitted for issuance or verification.
- **ACTIVE:** permitted for new credential issuance and verification.
- **VERIFY_ONLY:** permitted to verify existing credentials but not issue new ones; use only during an approved, bounded rotation overlap.
- **RETIRED:** no longer permitted for verification or issuance.
- **COMPROMISED:** immediately denied for all verification and issuance; terminal state for that key identifier.

Permitted transitions:

- PENDING → ACTIVE
- ACTIVE → VERIFY_ONLY
- ACTIVE → COMPROMISED
- VERIFY_ONLY → RETIRED
- VERIFY_ONLY → COMPROMISED

A retired or compromised identifier must never be reactivated. A replacement key receives a new identifier. The verifier selects exactly one key by the parsed identifier; it must not try another key after a lookup, state or digest failure.

### 2.2 Emergency sequence

Proposed sequence for suspected or confirmed compromise:

1. Open a security incident and identify the affected key identifier without copying key material into tickets or chat.
2. An authorised security incident commander declares the identifier compromised. The declaration is authenticated, reason-coded and recorded with an incident reference.
3. Commit a deny decision to the independently controlled key-status authority. The decision must be monotonic and idempotent.
4. Verifiers must reject the compromised identifier before attempting digest verification. If a verifier cannot establish authoritative key status, it fails closed.
5. Revoke affected session families where the store is available; do not rely on this step as a substitute for rejecting the compromised key identifier.
6. Require fresh authentication and issue credentials under a newly provisioned key identifier. Never re-sign existing credentials or silently migrate them.
7. Verify rejection across every serving instance, region and relevant recovery environment; retain evidence of the propagation and incident actions.
8. Complete post-incident review before any change to the key-state control or recovery process.

### 2.3 Authority and availability

Separate key material access from key-state administration. A service that can use a digest key should not automatically be able to reactivate a compromised identifier or change the authoritative key-status policy. Emergency compromise should be available to a narrowly authorised security role with strong authentication, auditable reason capture and dual control where operationally feasible.

The key-status authority must not be restorable to an earlier state by restoring the session database. Its exact service and consistency model remain open. If the authority is unavailable or returns an ambiguous result, new issuance and verification using affected or unconfirmed identifiers must fail closed. Availability pressure is not grounds for a local permissive cache or fallback to an older key state.

### 2.4 Acceptance evidence

- State-transition tests reject every unlisted transition.
- A compromised identifier is rejected by all verifier instances, including after restart and regional failover.
- An unavailable or ambiguous key-status authority causes a safe authentication failure, not acceptance from stale local state.
- No historical-key trial or transparent credential migration occurs.
- Key-state changes are attributable and auditable; key material never appears in logs or audit events.
- A tabletop and non-production exercise demonstrates the full emergency sequence and recovery.

## 3. SR-02 — Restore fencing and anti-rollback

### 3.1 Required invariant

After a declared security restore or suspected rollback, no credential created under the pre-recovery security state may be accepted until the recovery authority has explicitly re-enabled authentication. A restored database value alone must never prove that the restored state is current.

### 3.2 Proposed protocol

Use an independently durable security control plane with a monotonically increasing epoch and a unique recovery-event identifier. The control plane must be outside the backup/restore rollback boundary of the session database and protected by separate administrative authority.

Proposed recovery sequence:

1. Disable or fence authentication traffic before restoring session data.
2. Create a unique recovery-event identifier and record the incident/restore scope.
3. Advance the authoritative epoch using an idempotent compare-and-set or equivalent monotonic operation. An uncertain response must be resolved by reading the authoritative event/epoch; do not blindly decrement or retry with a new event identifier.
4. Restore session data into an isolated environment.
5. Reconcile the restored store against the new epoch. Sessions from prior epochs are invalid, even if present in the restored snapshot.
6. Verify key-status authority, session-store integrity, revocation state, role separation, backups and application configuration.
7. Require every serving instance to establish the current epoch and recovery-ready state before it can receive authenticated traffic.
8. Obtain explicit operational/security approval, then re-enable traffic. Record the evidence and approver.

### 3.3 Verifier consistency

The exact control plane is an open vendor and architecture decision. The selected design must provide a consistency guarantee strong enough that a committed epoch advance cannot be hidden from an authentication decision.

A verifier may not accept based solely on an indefinitely cached epoch. If caching is proposed to manage latency or availability, the design must quantify and explicitly approve the maximum stale-acceptance window; the safer default recommendation is an authoritative check on each authentication decision or a fencing protocol that provides an equivalent guarantee. When freshness cannot be proven, the instance must fail closed and be removed from authenticated traffic.

The design must also cover control-plane failover, replication lag, split-brain, clock skew, process restart, instance replacement and uncertain commit outcomes. An epoch number without these semantics is not an adequate restore control.

### 3.4 Acceptance evidence

- Pre-recovery credentials are rejected on every instance after epoch advancement.
- Stale process memory, stale caches, delayed replicas and regional failover cannot restore acceptance.
- Partial restore and uncertain epoch-advance outcomes are recoverable without guessing.
- No instance becomes authentication-ready until it has independently confirmed the current recovery state.
- The restore exercise is recorded, reviewed and repeatable.

## 4. SR-03 — Administrative revocation authority and scope

### 4.1 Separate operations

The system must distinguish these operations; they are not interchangeable:

1. **Tenant access removal or suspension:** change the user's membership state for one tenant. Existing protected requests must fail the current-membership check for that tenant. This does not revoke the user's identity or sessions in other tenants.
2. **Tenant role downgrade:** update the authoritative membership role. The next protected request uses the database role, not a stale session claim.
3. **Session-family revocation:** revoke one authenticated browser session lineage.
4. **Identity-wide session revocation:** revoke all local session families for one immutable internal identity reference.
5. **Identity disablement:** prevent new local sessions and protected access for the identity according to a separately approved account-status policy.

A tenant administrator must not gain global identity/session control merely by administering a tenant. A tenant-scoped action must not be represented as a global logout.

### 4.2 Proposed capability matrix

| Capability | Tenant administrator | Security administrator |
|---|---|---|
| Suspend/remove membership in own tenant | Allowed, subject to tenant policy | Allowed only under separately granted security authority |
| Change role in own tenant | Allowed within role ceiling | Allowed under security policy |
| Revoke a session family | Not by default | Allowed with reason and audit |
| Revoke all sessions for an identity | Not allowed | Allowed with elevated authentication and reason |
| Disable an identity globally | Not allowed | Separate explicit capability and approval |
| View session metadata | Own-tenant scoped, minimal and only if operationally necessary | Minimum metadata needed for security operations |
| Read raw credentials or token digests | Never | Never |

This matrix is a proposal. Final roles, role ceilings and separation of duties require explicit approval. Session metadata access should be minimised; administrative interfaces should not expose token digests, key material or unnecessary cross-tenant information.

### 4.3 Targeting and authorisation

Targets must resolve through immutable internal identity and session-family identifiers. Email address, display name or other mutable attributes must not be sufficient target keys. External identity references must retain their verified issuer/subject binding.

Every administrative action must validate the actor's current authority at execution time, not rely on a role copied into a browser or stale session claim. High-impact global actions should require recent step-up, a reason code and incident/ticket reference. Break-glass access, if approved, must be time-limited, separately authenticated, alerted and subject to mandatory post-action review. Dual control is recommended for global identity disablement and exceptional recovery, with a documented emergency exception process.

Retries must be idempotent. If an operation has an uncertain outcome, the interface must show it as unresolved until the authoritative state is read back; it must not report success based only on a request being sent.

### 4.4 Acceptance evidence

- A tenant administrator cannot inspect or revoke another tenant's sessions.
- A tenant administrator cannot globally revoke a multi-tenant identity.
- Removing one tenant membership blocks that tenant's next protected request without silently affecting unrelated tenant memberships.
- Security-admin global revocation requires approved authority, step-up, reason capture and audit.
- Duplicate requests are idempotent; uncertain outcomes are reported as unresolved until reconciled.
- No administrative path can retrieve raw credentials or digests.

## 5. SR-04 — Provider-revocation event trust and reconciliation

Provider-specific semantics cannot be finalised before provider and protocol selection. The following are minimum adapter requirements, not a claim that every provider supports every capability.

### 5.1 Event acceptance

For any provider back-channel event, validate the provider-defined cryptographic signature or equivalent authenticated transport, trusted issuer, intended audience/recipient, event type, token/event identifier, timestamps and expiry according to the selected protocol. Reject malformed, unknown or unauthenticated event types. Deduplicate using a provider-scoped stable event identifier and retain replay-prevention state for the approved replay window.

Do not assume events arrive once, in order or within a guaranteed time. Define handling for duplicates, delayed events, out-of-order events, retries, dead-letter events and key/signing-certificate rotation. An event must not be allowed to revoke an unrelated identity through mutable email or unverified subject data.

### 5.2 Reconciliation and local guarantees

Define a reconciliation mechanism for missed or delayed provider events where the provider offers a suitable API or authoritative status source. Specify cadence, rate limits, outage behaviour and the maximum achievable detection delay. If no reliable provider signal exists, state that limitation and rely on local expiry, local revocation and fresh authentication rather than implying immediate upstream revocation.

Keep separate event semantics for account disablement, credential reset, MFA-factor reset, account recovery and provider-side browser-session termination. The provider ADR must map each supported event to a specific local action and document what cannot be inferred.

Local application revocation remains authoritative for COVERT PULSE sessions and must not depend on a logout redirect or successful provider event delivery.

### 5.3 Acceptance evidence

- Forged, wrong-issuer, wrong-audience, expired and malformed events are rejected.
- Replayed and duplicate events are idempotently handled.
- Delayed and out-of-order events cannot re-enable a revoked session.
- Provider outage and missed-event reconciliation are exercised.
- Documentation states the actual provider-specific revocation delay and limitations; no unsupported immediacy claim is made.

## 6. SR-05 — Server-defined qualifying activity

### 6.1 Activity classification

The server, not the browser, determines whether a request class may update idle activity. A client-side interaction flag, JavaScript timer, open tab, visibility state or claimed user action is advisory only and cannot itself establish qualifying activity.

Proposed initial allowlist, subject to product threat-model review:

- An authenticated, user-initiated navigation to a protected application page may qualify.
- An authenticated, user-initiated read of a business resource may qualify.
- An authenticated, user-initiated business mutation may qualify after normal authorisation and validation.

Proposed exclusions:

- Health checks, readiness/liveness probes and monitoring.
- Polling, long-polling, server-sent events keepalives and background refresh.
- Prefetch, speculative navigation and service-worker background activity.
- Telemetry, analytics, error reporting and static asset requests.
- Automated retries, queue workers, webhooks and scheduled tasks.
- Silent token refresh or provider back-channel activity.
- Requests whose user-initiation cannot be established by a trusted server-side route classification.

The precise endpoint and method classification must be maintained server-side and reviewed when routes are added. A request must not become qualifying merely because a client supplies a header or query parameter claiming user activity.

### 6.2 Time and write semantics

Use a trusted server-side time source for idle and absolute expiry. The activity update must be atomic with validity checks and conditional on the credential still being current, active and unexpired. Activity must never extend absolute expiry or revive an expired, revoked or superseded credential.

Throttle writes only through an explicit, measured policy. The chosen maximum write interval determines the maximum idle-expiry precision and must be documented. If a throttled update cannot be safely committed, the system must not infer a later activity timestamp than was durably recorded.

### 6.3 Acceptance evidence

- Excluded request classes do not update last qualifying activity.
- A qualifying request updates idle expiry only, subject to the approved throttle.
- Client-supplied activity claims cannot override server classification.
- Activity racing with logout, expiry or rotation cannot revive the old credential.
- Absolute expiry remains fixed for the session family.
- Tests cover boundary times, clock behaviour and concurrent activity updates.

## 7. Cross-control dependencies and implementation gates

These controls depend on each other:

- Key compromise and restore fencing both require independently controlled, anti-rollback security state.
- Administrative revocation requires immutable identity references and current-authority checks.
- Provider events are signals into local revocation; they do not replace local session state.
- Activity accounting is part of atomic session verification and must not become an alternate credential-renewal mechanism.

Before implementation is authorised:

1. Review and approve or amend each control in this proposal.
2. Select the identity provider and protocol in a separate ADR.
3. Select the key-status and restore-control-plane architecture with explicit consistency, availability and administrative-boundary analysis.
4. Approve the administrative capability matrix and break-glass model.
5. Approve the endpoint activity classification and write-throttle precision.
6. Convert every accepted invariant into unit, PostgreSQL integration, concurrency, fault-injection and operational recovery tests.
7. Complete threat modelling and independent security review of the implementation plan.
8. Record named security and operational owners, escalation paths and approval evidence.

This proposal does not authorise schema creation, migrations, session implementation, provider integration, authenticated routes, production provisioning or customer-data processing.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
