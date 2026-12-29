# COVERT PULSE independent session security control-plane architecture evaluation

**Status:** Proposed architecture evaluation; no option approved.
**Decision tracked:** SSEC-02.
**Related findings:** SR-01 (key compromise), SR-02 (restore anti-rollback).
**Related records:** [Decision register](./session-security-decision-register.md); [control design proposal](./session-security-control-design-proposal.md); [session-store technical design](./session-store-technical-design.md).
**Identity provider/protocol:** Deliberately undecided.
**Implementation authority:** None. This evaluation does not select a vendor or authorise integration, schema, migrations, production provisioning or customer-data processing.

## 1. Executive conclusion

The security architecture should distinguish three capabilities:

1. **Cryptographic key custody and cryptographic operations** — protect digest keys and constrain which service identities may use them.
2. **Authoritative security state** — decide whether a key identifier is permitted and which session-security epoch is current.
3. **Session persistence** — store session families, credential generations, expiry, revocation and replay-prevention state.

These capabilities should have separate privilege and administrative boundaries. In particular, access to cryptographic operations must not grant authority to reactivate a compromised key identifier or roll back the current session-security epoch.

**Proposed baseline for further review:** use a managed cryptographic key service for non-exportable digest keys, plus a separately administered, strongly consistent security-state authority for key-ID status and the monotonic session-security epoch. Keep session persistence in its own boundary. The security-state authority must be independent of session-database backups and ordinary session-database administrators.

This is a logical architecture recommendation, not a vendor selection or approval. A single security-state authority for both key status and restore epoch reduces coordination complexity but creates a shared availability and compromise domain. Separate key-status and epoch authorities reduce some common-mode risk but increase operational and consistency complexity. That trade-off remains open for accountable review.

## 2. Security invariants

Any acceptable option must satisfy all of the following:

- A session-database restore cannot roll back key compromise status or the current session-security epoch.
- A verifier must establish current key-ID status before using that key to verify a presented credential.
- A verifier must establish the current security epoch before accepting a session.
- A committed invalidation must not be hidden from a verifier by stale process memory, local cache, delayed replica or regional failover.
- If freshness, authority availability or commit outcome cannot be established, authentication fails closed.
- The session runtime cannot alter key status, advance or reverse the security epoch, or administer the control plane.
- The key-using workload cannot reactivate a compromised key ID.
- Ordinary session-database administrators cannot administer the independent security authority.
- Control-plane administrative actions are authenticated, attributable, reason-coded and auditable.
- Recovery of the control plane itself must not silently restore an older permissive state.
- No single operational shortcut may bypass both key-status and epoch checks.
- Control-plane state must not contain raw session credentials, token digests or customer business data.

## 3. Capability and trust boundaries

| Component | Required capability | Explicitly prohibited capability |
|---|---|---|
| Cryptographic key service | Protect digest keys; permit narrowly scoped cryptographic use; expose key version/status metadata as supported | Session revocation administration; epoch rollback; general session/business database access |
| Security-state authority | Read authoritative key-ID status and current epoch; accept authorised monotonic state transitions | Read raw session tokens/digests; issue sessions; perform business operations |
| Session store | Persist session families, generations, expiry, revocation and replay state | Administer key status or restore epoch; bypass tenant/business boundaries |
| Session verifier | Read current security state; invoke permitted cryptographic verification; verify session-store state | Change key status/epoch; use stale state after freshness is lost |
| Security operations identity | Perform specifically authorised compromise/recovery transitions with strong authentication and audit | Routine application traffic; unrestricted access to session or customer data |
| Session runtime identity | Verify sessions and perform narrowly scoped session lifecycle operations | Control-plane writes; key administration; business-table access outside approved interfaces |

These are logical identities and trust boundaries. Whether they are separate cloud accounts, projects, subscriptions, services or administrative domains is a deployment decision that must be evidenced.

## 4. Architecture options

### Option A — One shared control authority for key status and restore epoch

A strongly consistent, independently administered service stores both:
- key identifier state and its monotonic transitions; and
- current session-security epoch and recovery-event history.

Cryptographic key material remains in a separate managed key service. Session persistence remains separate.

**Advantages**
- One authoritative read boundary for each authentication decision.
- Fewer cross-authority consistency and recovery protocols.
- One place to audit emergency invalidation and restore fencing.
- Simpler verifier state machine and operational runbooks.

**Risks**
- A compromise of the control authority may affect both key invalidation and restore fencing.
- An outage can block all authentication.
- Administrative separation must be enforced inside the authority and its surrounding identity/control plane, not assumed from separate API endpoints.
- The authority's own backup/restore and anti-rollback model becomes critical.

**Minimum conditions**
- Independent administration and recovery from the session database.
- Strongly consistent read-after-write semantics for security decisions.
- Separate permissions for key-status transition and epoch advancement.
- Monotonic, idempotent transitions; no decrement or reactivation.
- Explicit control-plane disaster recovery and anti-rollback tests.

### Option B — Separate key-status and restore-epoch authorities

A key-status authority controls permitted key identifiers; a distinct epoch authority controls recovery generations. Both remain separate from session persistence and cryptographic key custody.

**Advantages**
- Reduced shared blast radius between key compromise and restore fencing.
- Separate administrators and recovery procedures can be enforced.
- A defect or compromise in one authority need not automatically compromise the other.

**Risks**
- More dependencies and more complex verifier behaviour.
- Authentication requires acceptable state from both authorities.
- Recovery and incident response must coordinate two independent monotonic systems.
- Partial outages and uncertain commits create more combinations to test.
- Operational complexity may exceed the benefit for an early-stage platform.

**Minimum conditions**
- Both authorities independently satisfy consistency and anti-rollback requirements.
- The verifier fails closed if either authority is unavailable or stale.
- Each authority has separate administration, audit and recovery.
- Cross-authority recovery sequencing is explicit and tested.

### Option C — Managed key service metadata used as the sole security-state authority

The verifier relies on key-service key/version status for compromise handling and also attempts to derive restore fencing from key versions or rotation generations.

**Advantages**
- Fewer infrastructure components.
- Key lifecycle and key material may be administered through one managed service.
- Some services provide strong access controls and audit facilities.

**Risks**
- Key disablement propagation and read consistency may not satisfy immediate invalidation semantics.
- Key version lifecycle does not automatically provide a globally monotonic restore epoch.
- Restore recovery and key compromise are different security events.
- Service APIs may not expose the read-after-write guarantees needed by every verifier.
- Treating a key version as a restore epoch can conflate unrelated lifecycles.

**Assessment**
Not acceptable unless the selected service demonstrably provides the required semantics for both distinct invariants. Product documentation or a generic "managed KMS" label is not sufficient evidence.

### Option D — Application database or cache stores authoritative security state

The session database, a replica, Redis/cache, environment variable or process-local configuration stores key status and/or the current epoch.

**Advantages**
- Low implementation complexity.
- Fast local reads.
- Fewer external dependencies.

**Risks**
- The same backup/restore event can roll back the supposedly protective state.
- Stale replicas, caches and process memory can continue accepting invalidated credentials.
- Application/database operators may have excessive authority over both sessions and the control state.
- A local cache cannot prove that no newer invalidation has committed elsewhere.

**Assessment**
Reject as the sole authority for SR-01/SR-02. Such systems may cache non-authoritative data only if a separately verified fencing protocol proves that stale data cannot be used to accept authentication.

## 5. Proposed verifier decision sequence

The following is a target logical sequence, not implementation code:

1. Parse the opaque token strictly and extract its non-secret key identifier.
2. Obtain authoritative, sufficiently fresh key-ID state. Reject unknown, retired or compromised identifiers. Do not try another key.
3. Obtain authoritative, sufficiently fresh current session-security epoch.
4. If either authority is unavailable, stale, inconsistent or ambiguous, fail closed.
5. Invoke the permitted cryptographic operation for the single selected key identifier.
6. Verify the credential against the session store, including family/generation status, issuer/subject binding, expiry, revocation and stored epoch.
7. Confirm current tenant membership and database-authoritative role for the protected operation.
8. Return a verified principal only after all required checks succeed.

A successful key-status read followed by a stale epoch read, or vice versa, must not create a time-of-check/time-of-use gap that permits acceptance after a committed global invalidation. The selected architecture must define a consistent snapshot or a fencing/version protocol that makes the combined decision safe. If it cannot, it must fail closed.

## 6. Consistency, caching and availability requirements

### 6.1 Strong consistency is a contract to prove

The design must state:
- whether reads are linearizable, serializable or provide another documented guarantee;
- what read-after-write means after key compromise or epoch advancement;
- how failover behaves during and after a committed write;
- whether a read can return an older value from a replica or regional cache;
- how the client distinguishes a committed write from an uncertain timeout;
- how every verifier instance establishes that its state is current.

A vendor's consistency terminology must be mapped to these concrete properties.

### 6.2 Caching

**Proposed default:** do not use a time-based local cache as the sole proof of current key status or current restore epoch for an authentication decision.

If a cache or lease is later proposed, its design must identify:
- the invalidation/fencing mechanism;
- the maximum possible stale acceptance window;
- how invalidation reaches every region and instance;
- how instances are fenced during partition or control-plane outage;
- how a restarted or long-disconnected instance re-establishes freshness;
- how tests prove that stale values cannot accept credentials after a committed invalidation.

Any non-zero stale acceptance window requires explicit threat-model analysis and risk approval. An unbounded stale window is unacceptable.

### 6.3 Availability

Fail-closed behaviour means that an authority outage may make authentication unavailable. This is an intentional security trade-off, not a reason to add a permissive local fallback.

The architecture must separately define:
- user-facing generic failure response;
- alerting and incident severity;
- recovery-time objective for restoring the authority;
- emergency access for operators that does not bypass end-user session validation;
- how authentication remains disabled during uncertain recovery.

## 7. Control-plane administration and anti-rollback

The authority must support narrowly scoped operations such as:
- mark one key identifier compromised;
- move an eligible key identifier through an approved lifecycle transition;
- advance the session-security epoch for a unique recovery event;
- record the result and actor identity;
- read current state and audit evidence.

It must not expose generic arbitrary state writes to application runtimes.

Proposed administrative safeguards:
- separate runtime, security-operations and recovery identities;
- strong authentication and phishing-resistant MFA where supported;
- dual approval for global recovery or other high-impact transitions where feasible;
- immutable event identifiers and idempotent retries;
- monotonic state transitions with no rollback operation;
- alerting on every compromise/epoch transition and denied administrative attempt;
- independent audit export or equivalent evidence preservation;
- no shared credentials between session database administration and security-state administration.

The control authority's own recovery must be designed before production. If it is restored from backup, a separate trust anchor or recovery procedure must establish the latest committed security generation. A counter stored only inside the authority's own restorable database is not, by itself, proof against rollback of that authority.

## 8. Failure-mode matrix

| Failure or uncertainty | Required verifier/operational behaviour |
|---|---|
| Key-status authority timeout | Reject authentication; alert; no stale permissive fallback |
| Epoch authority timeout | Reject authentication; keep instance out of authenticated traffic |
| Authority returns stale/ambiguous version | Reject authentication and mark instance not ready |
| Key compromise write times out | Resolve by authoritative read using the same event ID; do not assume success or failure |
| Epoch advance write times out | Resolve by authoritative read using the same recovery-event ID; do not restore traffic until confirmed |
| Session database restored to older snapshot | Reject old epoch sessions; remain isolated until reconciliation and approval |
| Control authority failover | Accept only after documented consistency/fencing guarantees are re-established |
| Region partition | Partitioned verifiers fail closed unless a proven fencing lease protocol remains valid |
| Process restarts with cached old state | Re-establish authoritative freshness before serving authenticated requests |
| Control authority itself requires restore | Use independent anti-rollback recovery procedure; keep authentication disabled while uncertain |
| Key service available but status authority unavailable | Reject authentication; possession/use of key material is not permission to accept its identifier |
| Status authority available but key service unavailable | Reject verification; do not bypass cryptographic verification |

## 9. Required evidence before SSEC-02 can be approved

1. Threat model covering control-plane compromise, malicious/compromised operators, stale state, backup rollback, split-brain, region partition and service outage.
2. Concrete deployment/trust-boundary diagram with administrative identities and permissions.
3. Consistency contract for every state read and write used in authentication.
4. Evidence that key invalidation and epoch advancement cannot be rolled back by session database restore.
5. Defined anti-rollback recovery process for the control authority itself.
6. Multi-instance tests for committed invalidation, stale cache, process restart, regional failover and delayed replication.
7. Fault-injection tests for timeout, uncertain commit, partial response and authority outage.
8. Negative privilege tests proving application/session roles cannot administer the control plane.
9. Auditable emergency key-compromise and restore exercises in a non-production environment.
10. Named security and platform-operations owners, alerting and recovery objectives.
11. Explicit review of the common-mode risk if key status and restore epoch share one authority.

## 10. Decision recommendation and unresolved points

**Recommendation for evaluation, not approval:** prefer a managed, non-exportable cryptographic key service plus an independently administered, strongly consistent security-state authority; keep session persistence separate. Initially evaluate a single logical state authority with distinct permissions for key status and restore epoch, but compare it directly against two independent authorities for common-mode compromise and recovery risk.

Do not select a provider until the deployment topology, required consistency semantics, operational capabilities, cost, regional behaviour, audit access and recovery guarantees have been verified against the requirements above.

SSEC-02 remains **OPEN**. The following questions require accountable decision:
- One state authority or separate key-status and epoch authorities?
- What independent trust anchor protects the state authority from its own backup rollback?
- What exact read consistency and failover guarantees are required and available?
- Is every authentication decision permitted to fail closed during a control-plane outage, and what availability objective follows?
- What administrative separation and dual-control requirements apply?
- What measurable evidence is required before approval?

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
