# COVERT PULSE independent security-state trust anchor and recovery protocol proposal

**Status:** Proposed architecture; not approved, implemented or operationally verified.  
**Decision tracked:** SSEC-02, with dependencies on SSEC-03, SSEC-04 and SSEC-11.  
**Related records:** [Control-plane architecture evaluation](./session-security-control-plane-architecture-evaluation.md); [control-plane threat model](./session-security-control-plane-threat-model.md); [decision register](./session-security-decision-register.md); [control design proposal](./session-security-control-design-proposal.md).  
**Identity provider/protocol:** Deliberately undecided.  
**Implementation authority:** None. This document does not select a vendor, authorise a service, schema, migration, integration, production provisioning or customer-data processing.

## 1. Purpose and decision

The security-state authority must survive rollback of its own storage. A database-local counter, hash chain or signed snapshot is not an independent anti-rollback anchor if the database, signing authority and recovery administrators share the same compromise or restore boundary.

This proposal evaluates a **witnessed security-state checkpoint**: a second, independently administered trust domain durably records each committed security-state generation and enough authenticated recovery evidence to detect and reconcile rollback of the primary authority.

The witness is not a replacement session store and must not receive raw session credentials, token digests or customer business data.

**Proposed direction for evaluation:** the primary security-state authority remains the sole state-transition authority; a separate witness domain durably acknowledges each security-state checkpoint before the transition is considered committed for authentication. Verifiers accept only a primary state that matches the latest witnessed checkpoint. If either side is unavailable or inconsistent, authentication is fenced.

This direction is deliberately conservative. It trades availability and write latency for an explicit anti-rollback boundary. It must be compared against a consensus/quorum design and tested with the actual selected infrastructure before approval.

## 2. Threat addressed and limits

### 2.1 Threat

An attacker or failure restores the primary security-state authority to an earlier snapshot after a key was marked COMPROMISED or a session-security epoch was advanced. The restored primary database appears internally consistent and may contain valid historical signatures, but omits a later security transition.

### 2.2 Required property

The primary authority cannot declare itself current merely because its own database, event sequence, hash chain or signing key validates. It must prove that its state equals the latest checkpoint acknowledged by the independent witness.

### 2.3 Limits

The witness reduces rollback risk only if it is genuinely independent in administration, credentials, recovery and evidence retention. It does not protect against compromise of both trust domains, a common cloud/account root controlling both, colluding administrators across both domains, or malicious verifier code that bypasses the witness check. Those remain explicit residual risks.

A witness that stores only a counter but not enough authenticated recovery evidence may detect a rollback without enabling recovery. Detection and recoverability are separate requirements.

## 3. Logical components and trust boundaries

| Component | Responsibility | Must not control |
|---|---|---|
| Primary security-state authority | Validate and sequence key-status and epoch transitions; maintain authoritative state and event history | Witness administration; session credentials; customer business data |
| Independent checkpoint witness | Enforce monotonic checkpoint sequence; durably retain checkpoint evidence; attest latest accepted checkpoint | Arbitrary primary state writes; session issuance; key material; business data |
| Cryptographic key service | Protect digest keys and provide narrowly scoped cryptographic operations | Security-state checkpoint sequence or witness state |
| Session persistence | Store session families, generations, expiry, revocation and replay state | Primary authority or witness administration |
| Verifier | Obtain and compare current primary state and witness checkpoint; fail closed on mismatch | Write either authority; cache an unbounded permissive result |
| Security operator | Request authorised compromise/recovery transition | Unilateral control of both primary and witness |
| Independent witness custodian | Administer witness access/recovery and preserve evidence | Routine session runtime or primary authority administration |
| Audit/evidence custodian | Preserve and review independently exported evidence | Alter current state or approve own high-impact action |

Logical separation is insufficient if the same root identity, recovery credential, CI/CD pipeline or administrator can silently control all components. Deployment review must produce an actual privilege and dependency graph.

## 4. Checkpoint record

A checkpoint should contain only the minimum information required to establish ordering, integrity and recovery:

- immutable control-plane identifier and environment identifier;
- monotonically increasing generation number;
- unique event identifier / idempotency key;
- prior checkpoint digest;
- digest of the canonical security-state event or state snapshot;
- event class (for example, key compromise, key lifecycle transition, epoch advancement, recovery);
- event creation time as audit metadata, not as the ordering authority;
- authenticated primary-authority identity and signing-key identifier;
- witness receipt identifier, witness generation and durable acknowledgement;
- versioned canonical encoding and algorithm identifiers.

Do not put raw session tokens, token digests, cryptographic key material, personal data or business payloads in the witness record.

The canonical event must be independently retained in a recovery-capable evidence store or replicated under a separate trust boundary. A hash without the corresponding authenticated event is useful for detection but may be insufficient to reconstruct state. Retention and privacy requirements for that evidence remain subject to SSEC-10.

## 5. Proposed commit protocol

The following is a protocol proposal, not implementation code. The exact transaction and API semantics must be proven for the selected services.

### 5.1 Normal state transition

1. An authorised operator or approved automation submits a transition with a stable unique event ID and required approval evidence.
2. The primary authority validates identity, capability, policy, current state and legal monotonic transition.
3. The primary authority constructs a canonical event referencing the latest witnessed checkpoint and allocates the next generation. It records the event as **PENDING_WITNESS**, not committed.
4. The primary authority sends the canonical event digest and required recovery metadata to the independent witness using an authenticated, idempotent request.
5. The witness verifies the caller, previous checkpoint, next generation, event ID uniqueness and permitted event class. It durably records the checkpoint and returns an authenticated receipt.
6. The primary authority verifies the witness receipt and atomically marks the event **COMMITTED** in its own state/event ledger.
7. Only after both durable records are reconciled may the transition be treated as committed for authentication. The verifier's acceptance rule is based on the latest witnessed checkpoint, not merely the primary database's local COMMITTED flag.
8. The result is returned with the stable event ID and witness receipt reference. The audit trail records actor, approvals, primary commit and witness acknowledgement.

**Critical ordering rule:** no state transition may become effective for authentication before the witness has durably acknowledged its checkpoint. A primary write without a witness receipt is pending and must not authorise authentication based on the new state.

### 5.2 Failure and uncertain outcomes

| Failure point | Required treatment |
|---|---|
| Before primary PENDING_WITNESS record | No transition exists; retry under the same event ID |
| Primary pending record committed, request to witness not sent | Remain pending; retry same event ID |
| Witness may have committed but response is lost | Query/retry witness with same event ID; never create a new logical event |
| Witness confirms, primary final commit fails or response is lost | Reconcile using witness receipt and primary event; complete idempotently or keep authentication fenced |
| Primary reports committed but witness has no matching receipt | Treat as invariant violation; fence authentication and investigate |
| Witness has a newer checkpoint than primary | Primary is stale; fence authentication and recover forward |
| Same generation has conflicting event digests | Fence authentication; do not choose a side automatically |
| Witness unavailable | No new security transition can be committed; existing authentication may continue only if the freshness/read contract independently proves the latest checkpoint and policy permits it. If that cannot be proven, fail closed |
| Primary unavailable | No state-changing operation; verifier availability follows the explicit read/freshness contract, never stale local fallback |

A timeout is not proof of failure. Every transition must be resolvable by stable event ID and authoritative reconciliation.

### 5.3 Important concurrency constraint

The witness must serialize or otherwise safely order checkpoint updates. Two primary writers must not both commit different events against the same prior generation. The primary authority also needs a concurrency lock or compare-and-swap against the latest witnessed generation. The witness must reject duplicate generation with a different event digest and duplicate event ID with different content.

## 5A. Required witness-side policy enforcement

A witness that merely stores a hash, counter or signed receipt is not sufficient protection against a compromised primary writer. A compromised primary authority could otherwise ask the witness to acknowledge a semantically invalid but correctly sequenced state.

The witness must independently enforce a small, explicit security-state transition policy before acknowledging a checkpoint:

- reject any transition from COMPROMISED or RETIRED to another state;
- reject key-ID reuse and environment/key binding changes;
- reject epoch decrement, reset, reuse or gaps not explained by the approved recovery protocol;
- reject duplicate event IDs with different canonical content;
- reject a generation already occupied by a different event digest;
- require the approved signer/approval evidence for high-impact transitions;
- bind the receipt to the exact environment, authority identity, prior checkpoint, next generation, event ID, canonical event digest and policy version;
- preserve the complete minimum canonical event record needed for independent replay/reconstruction, not only its digest;
- reject unknown event classes and policy versions rather than interpreting them permissively.

The witness policy should be intentionally small and independently reviewed. It must not become a second general-purpose session authority or accept arbitrary state snapshots from the primary. For key lifecycle and epoch changes, it must validate the transition against its own witnessed state, not trust the primary's assertion of the prior state.

A primary writer compromise must therefore be unable to use its valid service identity to reactivate a terminal key ID, reuse an identifier or lower the epoch. If the witness cannot independently validate a requested transition, it rejects the request and authentication remains fenced while the incident is investigated.

**Residual risk:** compromise of both primary and witness policy/administrative domains, or a common root capable of changing witness code and policy, remains outside this protection boundary and requires global fencing and controlled trust-anchor re-establishment.

## 5B. Witness read freshness contract

A signed witness receipt proves authenticity and integrity of a checkpoint; it does not prove that the receipt is the latest checkpoint. A verifier must not accept an old, validly signed receipt as current.

**Proposed conservative default:** every authentication decision obtains a fresh, authoritative witness read (or a response from a formally specified linearizable read endpoint) and verifies that the primary checkpoint exactly matches the latest witness checkpoint. No process-local or regional cache is authoritative. If the witness is unavailable, stale, partitioned or ambiguous, authentication fails closed.

A future bounded lease/cache optimisation is a separate design decision. It would require a cryptographically authenticated lease with explicit expiry, fencing of partitioned instances, trustworthy clock assumptions, proof that no committed invalidation can be hidden during the lease, and acceptance tests under clock skew, delayed delivery, region partition and long process suspension. It is not part of this proposed baseline.

This means the witness is on the authentication availability path. That cost is deliberate in the conservative proposal and must be reflected in availability objectives and load/latency testing rather than bypassed with an implicit cache.


## 5C. Independent approval and separation of duties

Witness-side transition validation must include approval authority, not only state-machine legality. A valid primary service identity or a syntactically valid approval claim supplied by the primary is not sufficient evidence that a high-impact transition was authorised.

The proposed approval model distinguishes protective actions from actions that could weaken or replace the trust boundary:

| Transition class | Proposed approval rule | Rationale |
|---|---|---|
| Mark a key COMPROMISED; deny a key; raise the session-security epoch to invalidate sessions | One separately authenticated, explicitly authorised emergency security actor may initiate immediately; independent review and evidence preservation follow | Delaying containment to obtain a second approver can prolong exposure. These transitions are restrictive and must not be reversible |
| Activate or introduce a new key; change accepted key bindings or algorithms | Two distinct authorised approvers, neither being the sole executor | These changes can affect which credentials are trusted |
| Change witness policy, signer trust, identity bindings, recovery configuration, retention controls or administrative roles | Two distinct approvers from separately governed roles; at least one must be outside primary-authority administration | These changes can weaken the witness boundary itself |
| Restore or re-establish the witness, replace its trust root, or declare a control-plane recovery complete | Two-person approval across security and independent operations/witness custody, with separately preserved evidence | Recovery is a high-risk opportunity to legitimise rolled-back or attacker-controlled state |
| Routine monotonic checkpoint append under an already approved policy | Automated witness policy validation; no fresh human approval per event unless the event class requires it | Avoid turning ordinary verification into an impractical manual bottleneck |

These are proposed control classes, not approved role names or final policy. Emergency restrictive actions must never provide a path to reactivate a compromised key, lower an epoch or weaken witness policy. A later corrective action uses new identifiers and a separately approved forward transition.

For every approval that is required, the witness must independently verify:

- each approver's immutable identity, current authorisation, role and approval validity through a trust path not administered solely by the primary authority;
- separation of duties: requester, approvers, executor and witness-policy administrator cannot collapse into one person or one compromised credential for a high-impact change;
- distinct human principals, not merely two API keys or two sessions belonging to the same principal;
- approval freshness, expiry, revocation and replay protection;
- cryptographic binding of each approval to the exact environment, event ID, canonical event digest, transition class, policy version and requested action;
- that no approver is approving their own request or an action outside their scope;
- dual-control evidence and the witness receipt are independently retained and auditable.

Approval must be collected before the witness commits the checkpoint. A primary administrator must not be able to manufacture, substitute, replay or downgrade approval evidence. If the independent approval identity source is unavailable or its status is ambiguous, high-impact permissive or trust-boundary-changing transitions are rejected. Emergency restrictive transitions may proceed only under a narrowly pre-authorised emergency capability whose use is immediately alerted and independently reviewed.

The witness's own policy/configuration changes require a separate administrative path from checkpoint append. A checkpoint writer must not be able to change the policy that authorises its own writes. Changes to that policy require independent approval, versioned policy activation, immutable audit and a tested rollback-safe recovery procedure. Rollback to a weaker policy version is prohibited; recovery must move forward to a newly approved version.

**Acceptance evidence to add:** test a compromised primary administrator attempting to submit fabricated, self-approved, replayed, expired, cross-environment or digest-mismatched approvals; test colluding or common-identity approvers; test emergency key invalidation during approval-service outage; and test witness-policy change attempted by a checkpoint-writer identity. All must produce the defined fail-closed or narrowly restrictive outcome.

## 6. Verifier acceptance rule

A verifier must not infer freshness from a primary response alone.

For an authentication decision, the verifier must establish:
1. the primary authority is authentic and its reported generation/digest is valid;
2. the independent witness confirms the latest generation/digest under the approved freshness and consistency contract;
3. the primary state and witness checkpoint match exactly;
4. the relevant key identifier is in a permitted state at that checkpoint;
5. the session's epoch is current under that checkpoint;
6. session family/generation, expiry, revocation and current tenant membership checks also pass.

If any check is unavailable, stale, conflicting or ambiguous, the verifier rejects authentication and reports only a generic service failure to the caller. The instance must not remain authenticated-ready using a cached checkpoint beyond any explicitly approved fencing lease.

A read from a stale replica is not sufficient merely because it is signed. Signature authenticity proves who produced a value, not that it is the latest value.

## 7. Recovery protocol

### 7.1 Fence first

Before restoring or replacing either authority:
- disable authenticated traffic at the serving boundary;
- revoke or fence affected verifier/workload credentials where compromise is suspected;
- preserve relevant audit and incident evidence;
- prevent automated failover from selecting a stale permissive replica;
- record the recovery incident and accountable operators.

### 7.2 Reconcile from the witness

1. Restore the primary authority into an isolated recovery environment.
2. Authenticate to the independent witness using a separately controlled recovery identity.
3. Retrieve the latest witnessed checkpoint and the authenticated event evidence needed to reconstruct it.
4. Validate checkpoint ordering, signatures, event IDs, hash linkage, algorithm versions and environment binding.
5. Compare restored primary state with the witnessed checkpoint.
6. If primary state is behind, replay verified events forward or rebuild from an independently verified snapshot plus the event history.
7. If primary state is ahead without a corresponding witness receipt, treat those events as uncommitted. Do not apply them automatically.
8. If there are gaps, conflicting digests, missing events, compromised signing keys or uncertain witness integrity, remain fenced and escalate to the independent recovery authority.
9. Perform state-transition, key-status, epoch and verifier-consistency checks in isolation.
10. Require independent security and operations approval before making the recovered authority available.
11. Start verifier instances without trusted local cache; require fresh primary/witness reconciliation before authenticated readiness.
12. Conduct controlled negative tests proving compromised key IDs and pre-recovery sessions remain rejected.

### 7.3 Epoch handling

A database restore must not lower the session-security epoch. The recovery process may advance the epoch using a new witnessed recovery event. It must never reuse an earlier epoch or infer a new value from the restored database alone.

If the witness proves that a newer epoch was already committed, the restored primary must recover to at least that exact generation before traffic resumes. If policy requires invalidating all sessions after a restore, the recovery event advances the epoch again under the same witnessed protocol.

### 7.4 Key compromise handling

A key ID marked COMPROMISED in a witnessed checkpoint is terminal. Recovery cannot reactivate it. If the key material or key-use identity is compromised, the response must use a new key identifier and separately approved reauthentication/session recovery. A key service's own restored metadata cannot override the witnessed terminal status.

## 8. Trust-anchor protection requirements

The witness itself needs a recovery and anti-rollback model. Minimum requirements for evaluation:

- independent administrative identity and recovery credentials;
- separate permission to append a checkpoint from permission to administer witness configuration or recover its storage;
- monotonic append-only checkpoint sequence with no normal delete, overwrite or reset operation;
- independent audit export or tamper-evident evidence retention;
- protected backup/restore procedure that cannot silently lower the witness generation;
- authenticated receipts bound to environment, sequence, event ID and digest;
- key rotation and compromise procedures for witness signing/receipt keys;
- strong authentication, dual approval and time-limited break-glass for destructive or recovery operations;
- alerting for denied writes, administrative changes, backup/restore, audit gaps and checkpoint divergence;
- explicit mapping of cloud roots, identity providers, CI/CD and human administrators that remain common to both domains.

If the witness is restored from its own old backup, its state must be reconciled against an additional independently controlled recovery anchor or external evidence source. This creates a hierarchy of trust; the design must state the ultimate root rather than imply that adding one more database makes rollback impossible.

**Do not create an unbounded chain of nominal witnesses.** Select an explicit ultimate trust anchor and govern it as a high-impact security dependency. Its compromise may require global authentication shutdown and controlled re-establishment, not an automatic software fallback.

## 9. Alternatives and trade-offs

| Pattern | Rollback protection | Complexity | Main concern |
|---|---|---|---|
| Primary authority with local hash chain/counter | Detects internal tampering only if history survives; does not independently prevent backup rollback | Low | Same restore/admin boundary |
| Primary authority plus independent monotonic witness | Can detect rollback and support forward reconciliation if event evidence is recoverable | High | Witness becomes critical availability and trust dependency |
| Consensus/quorum across independent failure/admin domains | Can provide a single ordered state if quorum and membership are correctly governed | Very high | Quorum governance, split-brain, membership changes and recovery |
| Managed provider metadata as witness | Potentially useful if immutable ordering, consistency, retention and independent administration are proven | Variable | Product feature may not provide required semantics |
| External immutable audit export only | Strong evidence of prior events; may detect rollback | Medium | Often not a synchronous commit witness; evidence may not support safe automatic recovery |

A write-once archive or immutable log is not automatically a synchronous authority. If its receipt is delayed or merely asynchronous, it cannot be described as the commit witness in this protocol.

## 10. Required acceptance evidence

| ID | Test | Pass condition |
|---|---|---|
| TA-01 | Primary authority restored to pre-compromise backup | Latest witnessed compromised key state is reconstructed; old key rejected |
| TA-02 | Witness response lost after durable append | Same event ID resolves to one checkpoint; no duplicate or ambiguous commit |
| TA-03 | Primary final commit fails after witness acknowledgement | Authentication remains fenced until primary is reconciled to witnessed event |
| TA-04 | Primary reports a commit without witness receipt | Invariant violation detected; no authentication based on that state |
| TA-05 | Witness restored from older backup | Witness cannot declare old state current without external recovery reconciliation |
| TA-06 | Two concurrent writers use same prior generation | At most one ordered next checkpoint succeeds |
| TA-07 | Same generation, different digest | Rejected and alerted |
| TA-08 | Duplicate event ID, changed payload | Rejected and alerted |
| TA-09 | Stale regional witness read | Verifier does not accept stale checkpoint |
| TA-10 | Witness unavailable | No new state transition commits; authentication follows only a proven freshness policy, otherwise fails closed |
| TA-11 | Long-disconnected verifier returns | It must obtain current witnessed checkpoint before authenticated readiness |
| TA-12 | Compromise of primary administrator | Primary administrator cannot alter witness history or approve own recovery |
| TA-13 | Compromise of witness administrator | Witness administrator cannot change primary state or silently erase independent evidence |
| TA-14 | Common cloud/account root compromise tabletop | Common-mode limits and global-fencing/re-establishment process are demonstrated |
| TA-15 | Witness receipt-signing key rotation/compromise | Old receipts cannot be forged into current state; recovery and key rollover are evidenced |
| TA-16 | Missing recovery event evidence | Authentication remains disabled; no guessed reconstruction |
| TA-17 | Recovery epoch advancement | New epoch is durably witnessed and all prior-epoch sessions are rejected |
| TA-18 | Audit export gap or tampering | Gap is detected and blocks approval where evidence continuity is required |

Tests must include real service consistency settings, identities, region topology, backup policies and failure injection. Mocks alone are insufficient for SSEC-02 approval.

## 11. Open decisions

1. Is a synchronously acknowledged independent witness acceptable despite its impact on availability and write latency?
2. Can the selected witness provide monotonic append, idempotent receipts, required read consistency and protected recovery?
3. Is a single witness domain enough, or does the threat model require a quorum across independently administered domains?
4. What is the ultimate trust anchor, and which administrators/cloud roots can control it?
5. What evidence must be retained to reconstruct state after a primary rollback?
6. What is the approved behaviour during witness outage: global authentication outage or a formally proven, bounded fencing lease?
7. Who approves and executes primary recovery, witness recovery and trust-anchor re-establishment?
8. What recovery objectives and availability budget follow from fail-closed operation?

SSEC-02, SSEC-03, SSEC-04 and SSEC-11 remain OPEN. No infrastructure vendor, provider or protocol is selected.

## 12. Approval gates and non-goals

Before approval:
- complete independent security review of this protocol and its assumptions;
- compare the witnessed protocol against a quorum/consensus alternative;
- map the actual cloud/account/identity/CI/CD common roots;
- prove commit ordering, idempotency, read consistency and restore recovery in a non-production prototype;
- define witness and evidence retention with privacy/legal review;
- name accountable primary, witness and recovery custodians;
- approve availability and recovery objectives;
- obtain explicit written architecture and implementation authority.

This proposal does not approve a vendor, service, key algorithm, identity provider, session policy or production deployment. It creates no schema or code and does not authorise customer-data processing.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
