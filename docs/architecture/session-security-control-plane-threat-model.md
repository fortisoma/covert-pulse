# COVERT PULSE session-security control-plane threat model

**Status:** Proposed defensive threat model; not approved policy, implementation authority, penetration test or independent security audit.  
**Decision tracked:** SSEC-02, with dependencies on SSEC-03 and SSEC-04.  
**Related records:** [Control-plane architecture evaluation](./session-security-control-plane-architecture-evaluation.md); [control design proposal](./session-security-control-design-proposal.md); [decision register](./session-security-decision-register.md); [review findings](./session-security-review-findings.md).  
**Identity provider/protocol:** Deliberately undecided.  
**Implementation status:** Design only. No control-plane service, key service, session schema, migration or production integration is authorised.

## 1. Purpose and security question

This threat model tests the proposed separation of:
1. cryptographic key custody and permitted cryptographic operations;
2. authoritative key-status and session-security epoch state; and
3. session persistence.

The central security question is:

> If the security-state authority, one of its administrators, a verifier, a cloud identity, a replica, or a recovery process is compromised or rolled back, can a compromised key identifier become accepted again, can the security epoch move backwards, or can a credential invalidated by a committed security event become valid again?

The required answer is **no**. Where the architecture cannot establish that answer, authentication must remain unavailable. Availability pressure must not create a permissive fallback.

This is a design-level threat analysis. It does not claim that any proposed control has been implemented or tested against an adversary.

## 2. Assets and security properties

| Asset | Security property |
|---|---|
| Digest-key material and key-use capability | Confidentiality and narrowly scoped use; no unnecessary export |
| Key identifier status | Monotonic lifecycle; compromised and retired identifiers never reactivate |
| Current session-security epoch | Monotonic progression; no rollback or ambiguous current value |
| Session families and credential generations | Integrity of expiry, revocation, generation and replay state |
| Security-state event history | Authenticity, attributable changes, durable evidence and anti-rollback |
| Verifier process state | Fresh authority confirmation before authenticated traffic |
| Administrative identities and approval evidence | Least privilege, separation of duties and attributable high-impact actions |
| Tenant membership and role data | Current database-authoritative access; no authority derived from client claims |
| Recovery procedures and backups | Recovery without restoring permissive security state |

### 2.1 Non-negotiable invariants

- A key identifier in COMPROMISED or RETIRED state is never accepted or reactivated.
- A key-status write that has committed cannot be hidden from any verifier that is allowed to serve authenticated requests.
- A session-security epoch never decreases, including during failover, restore, disaster recovery or operator intervention.
- A session-database restore cannot roll back independently held key status or epoch state.
- A control-plane restore cannot silently roll back its own latest security state.
- No verifier accepts using an unbounded cache, stale replica or unconfirmed local snapshot.
- If the verifier cannot prove the required freshness and consistency, it does not authenticate.
- Session runtime and key-use identities cannot administer key status or epoch state.
- No single routine application identity can both change security state and use that change to authenticate.
- Raw credentials, token digests and customer business data are not placed in the security-state authority.
- Recovery does not re-sign old credentials, trial historical keys or silently reactivate prior generations.
- Tenant access and role are still rechecked from current authoritative membership data.

## 3. Trust boundaries and principals

The following are logical boundaries; physical separation (accounts, projects, regions, services and administrators) remains an open deployment decision.

| Principal / boundary | Intended authority | Authority it must not possess |
|---|---|---|
| Session verifier workload | Read current security state; request the permitted digest operation; inspect session state | Write key status/epoch; administer key custody; grant itself stale-state exceptions |
| Session persistence runtime | Narrow session lifecycle reads/writes | Control-plane administration; broad business-table access |
| Key-use workload identity | Invoke only the required cryptographic operation for permitted key IDs | Export key material where avoidable; activate/reactivate key IDs; advance or reverse epoch |
| Key custody administrator | Provision, rotate and administer cryptographic key material under approved process | Change session epoch or session revocation state by virtue of KMS administration |
| Security-state writer | Perform specifically authorised monotonic key-status or epoch transitions | Arbitrary state mutation; session issuance; raw token/digest access |
| Security-state reader | Read authoritative state and version/consistency evidence | Write state or administer principals |
| Security approver / incident commander | Approve high-impact compromise or recovery actions under policy | Routine runtime access; unilateral bypass of mandatory controls |
| Cloud/account administrator | Administer bounded infrastructure responsibilities | Automatically inherit application security approval or key-state write authority |
| Audit/evidence custodian | Preserve and review security event evidence | Alter authoritative security state or erase independent evidence |
| Tenant administrator | Manage permitted membership/role scope for their tenant | Global identity/session revocation or control-plane administration |
| External identity provider | Authenticate an upstream identity and emit supported, verifiable events | Directly rewrite local session or epoch state without validated local processing |

**Important:** Different API endpoints or role names do not establish separation if the same person, credential, cloud account, recovery key or super-administrator can control all of them.

## 4. Threat scenarios and required treatment

### T-01 — Session runtime identity is compromised

**Attacker capability:** Control of a running application instance or its runtime credentials.

**Threat:** Read or manipulate session state within granted scope, misuse key verification, attempt to alter security-state authority, or continue operating with stale state.

**Required prevention and detection:**
- Runtime identity has read-only control-plane access and only the minimum key-use permission.
- It cannot write key status, advance/decrease epoch, administer IAM or change verifier policy.
- Session-store privileges remain separately constrained.
- Runtime credentials are short-lived where supported and revocable.
- Administrative and denied control-plane attempts are attributable and alerted.

**Fail-safe:** Revoke/fence the affected workload identity and instance. Do not trust its local cache or self-reported readiness. Re-establish current key status and epoch before replacement instances serve authenticated traffic.

**Evidence:** Negative privilege tests; compromised-instance tabletop; instance-fencing test; credential-revocation and restart test.

### T-02 — Key-use identity or cryptographic operation path is compromised

**Attacker capability:** Invoke a permitted digest operation outside intended application flow, or misuse a key-use credential.

**Threat:** Use cryptographic capability as though it conferred authority to accept a credential or reactivate a key.

**Required prevention and detection:**
- Key-use permission is distinct from key-status administration.
- The key identifier must be authorised by the independent state authority before cryptographic verification.
- Key service permissions are limited to the required operation and key scope.
- Usage is monitored for unexpected volume, principal, key identifier or context.
- Key custody recovery and key-status recovery are separately controlled.

**Fail-safe:** Disable the affected key-use identity or key as appropriate; mark affected identifiers compromised through the authorised security process; require new authentication under a new identifier. Do not treat successful cryptographic computation as proof that the key ID is currently permitted.

**Evidence:** Permission-boundary tests; key-use identity revocation exercise; compromised-ID rejection across all verifier instances.

### T-03 — Security-state writer or administrator is compromised

**Attacker capability:** Submit or approve state transitions, or administer the service that stores key status and epoch.

**Threat:** Attempt to reactivate a compromised key, reduce an epoch, suppress an invalidation, forge an administrative event, or replace the authoritative state with a permissive snapshot.

**Required prevention and detection:**
- No generic arbitrary-state-write interface.
- Explicit transition allowlists; COMPROMISED and RETIRED are terminal states for an identifier.
- Epoch advancement only; no decrement, reset or delete operation.
- Distinct permissions for key-status and epoch operations.
- Strong authentication, step-up, reason code, incident/recovery reference and dual approval for high-impact actions, subject to approved policy.
- Independent audit export and alerting for every state transition, denied transition, policy change and administrator change.
- Recovery authority and trust anchor are not controlled solely by the same administrator or restorable store.
- No routine runtime principal can grant or assume the writer role.

**Fail-safe:** Treat suspected writer compromise as a control-plane security incident. Fence authentication if state integrity cannot be established. Preserve independent evidence, invalidate affected administrative credentials, reconcile from a trustworthy anchor and require explicit reauthorisation before traffic resumes.

**Evidence:** Attempted terminal-state reactivation is rejected; epoch decrement/reset is impossible; dual-control tests; administrator compromise tabletop; independent audit reconciliation.

**Residual risk:** If an attacker controls every administrator, approval channel and independent trust anchor, software-level monotonic rules alone cannot guarantee integrity. The architecture must identify this ultimate trust boundary and define external recovery and governance.

### T-04 — Security-state read path is stale, partitioned or manipulated

**Attacker capability:** Cause a verifier to receive stale data, isolate it from the authority, interfere with routing, or exploit a cache/replica that has not observed a committed write.

**Threat:** A verifier accepts a compromised key or old epoch after invalidation.

**Required prevention and detection:**
- Define the consistency contract for reads and writes in precise, testable terms.
- Do not treat a successful response from an arbitrary replica as authoritative unless the selected consistency model proves freshness.
- No time-based cache as sole proof of current key status or epoch.
- Any lease/fencing design must bound validity and prove that a partitioned instance cannot continue after its authority expires.
- Read results carry verifiable version/generation evidence where supported.
- Read failures, stale-version responses and readiness loss are monitored.

**Fail-safe:** Verifier rejects authentication and is removed from authenticated traffic when freshness cannot be proven. It must not fall back to last-known-good state.

**Evidence:** Delayed replication, stale cache, regional partition, failover and long-disconnected process tests; prove no stale acceptance after a committed invalidation.

### T-05 — Session database is restored from an older backup

**Attacker capability:** Trigger or exploit restore of a session-store snapshot predating revocation, rotation or epoch advancement.

**Threat:** Previously revoked sessions or old credential generations reappear.

**Required prevention and detection:**
- Epoch and key status are outside the session database's restore boundary.
- Authentication is fenced before restore.
- Recovery advances the independent epoch with a unique idempotency identifier.
- Restored session data is isolated and reconciled against the current epoch.
- No instance serves authenticated traffic until it confirms current authority state and recovery readiness.

**Fail-safe:** All sessions from prior epochs remain invalid. Keep authentication disabled until reconciliation and approval complete.

**Evidence:** Restore a deliberately old non-production snapshot; demonstrate old credentials remain rejected across restart and failover.

### T-06 — Security-state authority itself is restored or rolled back

**Attacker capability:** Restore an old authority backup, replace its data store, or recover into an environment whose state is older than the latest committed security event.

**Threat:** A previously compromised key appears ACTIVE again or an earlier epoch becomes current.

**Required prevention and detection:**
- The authority must not rely only on a counter stored inside its own restorable database.
- Define an independently durable trust anchor or recovery witness that records the latest committed security generation.
- Protect the anchor under separate administrative and recovery authority.
- Recovered authority state must be reconciled against that anchor before it is trusted.
- Signed snapshots or append-only event history are useful only if signing authority, signing-key lifecycle, ordering and external anchoring are themselves protected.
- Preserve independently exported audit evidence and verify continuity/gaps during recovery.

**Fail-safe:** Keep authentication disabled if the latest committed state cannot be established. Never choose the older of two conflicting states for availability.

**Evidence:** Control-plane rollback exercise; anchor unavailable/ambiguous test; signed snapshot tampering test; recovery with missing or conflicting events.

**Residual risk:** An independent anchor reduces common-mode rollback risk but does not eliminate compromise of the anchor, its administrators or the cloud/account root. Those dependencies must be explicit and separately governed.

### T-07 — Split-brain, regional partition or delayed replication

**Attacker capability:** Exploit inconsistent views between regions or service replicas, intentionally or through infrastructure failure.

**Threat:** One region accepts an identifier another region has already marked compromised, or accepts an older epoch.

**Required prevention and detection:**
- One unambiguous authority for each security decision, or a formally specified quorum/consensus protocol.
- No independently writable regional copies of security state.
- Failover must preserve committed transitions and documented consistency.
- Region-local caches cannot override authority versions.
- Recovery procedure handles partial commits and divergent audit histories.

**Fail-safe:** A region unable to establish authoritative current state stops authenticated traffic. It must not elect its own permissive state.

**Evidence:** Multi-region partition and failover tests; delayed-replica tests; prove all serving regions reject after a committed compromise/epoch event.

### T-08 — State-changing request has an uncertain commit outcome

**Attacker capability / failure condition:** Network timeout or connection loss occurs while a key compromise or epoch advancement may have committed.

**Threat:** Operator retries with a new event ID, assumes failure and reopens traffic, or creates divergent duplicate transitions.

**Required prevention and detection:**
- Every high-impact transition has a stable unique event/idempotency identifier.
- State transition and event record are atomic within the authority's supported transaction model.
- Retry uses the same identifier.
- API distinguishes confirmed commit, confirmed rejection and unresolved outcome.
- Audit and read-back reconcile the result.

**Fail-safe:** Keep affected authentication scope fenced until authoritative state is resolved. Never infer success or failure from timeout alone.

**Evidence:** Inject response loss before/after commit; retry same event ID; verify exactly one durable transition and no premature readiness.

### T-09 — Long-disconnected or malicious application instance returns

**Attacker capability:** A previously valid instance resumes after a long partition, restart, snapshot restore or credential exposure.

**Threat:** It uses old in-memory key status, old epoch, old policy or stale runtime credentials.

**Required prevention and detection:**
- Authenticated readiness is distinct from process liveness.
- Each instance must re-establish authoritative state after startup, reconnect, credential rotation and relevant control-plane events.
- No durable local cache can grant readiness.
- Instance identity and deployment generation are checked against current workload policy.
- Fencing prevents an instance that lost its authority lease or freshness proof from serving authenticated requests.

**Fail-safe:** Keep instance out of authenticated traffic until it revalidates; if the authority is unavailable, remain unready.

**Evidence:** Suspend instance, advance epoch and compromise a key, then resume the instance; prove it cannot authenticate until it obtains current state and rejects old credentials.

### T-10 — Administrative collusion or common-mode cloud identity compromise

**Attacker capability:** Control of a shared cloud root, identity provider, privileged administrator account, CI/CD secret, recovery account or multiple colluding operators.

**Threat:** Defeat nominal service separation by controlling all underlying trust boundaries, deploying altered verifier code, changing policy or suppressing evidence.

**Required prevention and detection:**
- Separate cloud/account or equivalent administrative domains where justified by risk.
- Separate human approvers and service principals for key custody, security-state administration, deployment and audit.
- Protect CI/CD deployment authority and production workload identity independently from control-plane writer authority.
- Require reviewed, attributable changes to verifier policy and infrastructure.
- Independent audit export, alert routing and incident escalation.
- Break-glass is time-limited, narrowly scoped, strongly authenticated and reviewed after use.
- Explicitly identify unavoidable root-of-trust principals and their recovery controls.

**Fail-safe:** If the common root or independent trust boundary is suspected compromised, fence authentication, preserve evidence externally, rotate/revoke affected credentials and rebuild/reconcile from a trusted baseline. Do not claim that separation survives compromise of every shared root.

**Evidence:** Access-path review; privilege graph; dual-control and break-glass exercise; deployment identity separation tests; audit continuity exercise.

### T-11 — Key status is reactivated or a replacement key is misbound

**Attacker capability:** Attempt an invalid lifecycle transition, reuse an identifier, or cause a new key to be interpreted as an old identifier.

**Threat:** Old credentials become valid under an identifier previously revoked, or a key ID selects unintended material.

**Required prevention and detection:**
- Key IDs are immutable, unique and never reused.
- COMPROMISED and RETIRED are terminal.
- Replacement keys receive new IDs and independently verified metadata.
- The verifier selects exactly one key by the parsed ID; it does not trial fallback keys.
- Key material, key ID, status and environment binding are validated as a coherent record.

**Fail-safe:** Reject unknown, conflicting, reused or terminal identifiers; require fresh authentication using a new identifier.

**Evidence:** State-machine property tests; duplicate-ID and misbinding tests; cross-environment key confusion tests.

### T-12 — Session generation or credential replay after revocation

**Attacker capability:** Present a previously valid credential or replay a request after rotation, logout, family revocation or restore.

**Threat:** A superseded generation or revoked session is accepted because session persistence and control-plane state disagree.

**Required prevention and detection:**
- Credential generation, family status, expiry, revocation and epoch are checked against authoritative session state.
- Rotation and revocation are atomic/idempotent under the approved store model.
- Uncertain commits are reconciled, not guessed.
- Step-up grants are action/resource/session-generation bound and single-use; step-up does not reset idle or absolute session expiry.
- Replay-prevention state retention is independent from detailed audit retention.

**Fail-safe:** Reject superseded or revoked credentials; unresolved state results in authentication failure.

**Evidence:** Concurrent rotation/replay, logout race, restore, uncertain commit and single-use step-up tests.

## 5. Attack trees (defensive objectives)

### Objective A — Make a compromised key identifier acceptable again

Potential paths to test:
- alter the authoritative key-status state;
- roll back the authority or its recovery source;
- cause a verifier to read stale status;
- restore an old verifier process with cached state;
- exploit a shared administrator or cloud root;
- cause a key identifier to be reused or misbound.

**Required breakpoints:** terminal key states; independent anti-rollback evidence; fresh authoritative read/fencing; immutable IDs; separate key-use and key-status permissions; fail-closed recovery.

### Objective B — Make a pre-recovery session acceptable again

Potential paths to test:
- restore an old session database snapshot;
- roll back the epoch authority;
- create split-brain regional state;
- return a disconnected verifier with stale memory;
- resolve an uncertain epoch write incorrectly;
- bypass the current-epoch check on one route or deployment.

**Required breakpoints:** independently durable monotonic epoch; restore isolation; current-state readiness gate; consistent authority; route-wide verifier boundary; unresolved outcomes remain fenced.

### Objective C — Defeat administrative separation

Potential paths to test:
- shared credentials or inherited role membership;
- one cloud root controls all nominally separate services;
- CI/CD can deploy code that bypasses verifier checks;
- break-glass lacks expiry or review;
- audit evidence can be altered by the same administrator;
- tenant administrator receives global session authority.

**Required breakpoints:** privilege graph review; independent principals and approvers; protected deployment path; external audit evidence; capability matrix and scoped authorization.

## 6. Cross-cutting failure and recovery rules

1. **Fail closed on uncertainty.** Timeout, stale response, split-brain, missing audit continuity or unknown commit outcome never authorises acceptance.
2. **No permissive local fallback.** Cached state may improve performance only if a separately reviewed fencing protocol proves it cannot accept after invalidation.
3. **No rollback transition.** Key state and epoch are monotonic. Correct an error with a new, explicitly authorised event; never erase history or reverse a terminal state.
4. **Stable idempotency.** Retry the same logical event with the same event ID and reconcile by authoritative read.
5. **Separate recovery domains.** Session database restore, key-service recovery and security-state authority recovery are distinct procedures with distinct approval evidence.
6. **Authentication readiness is a security decision.** Liveness does not imply readiness to authenticate.
7. **No self-approval.** A workload or administrator must not be able to create, approve and rely on the same high-impact security transition without the required separation.
8. **Evidence survives the system being recovered.** Preserve high-impact audit evidence outside the primary rollback boundary.
9. **Re-enable only after reconciliation.** Require explicit accountable security and operations approval under a future approved runbook.
10. **No production exception by undocumented override.** Any exception requires a separately approved risk decision with scope, expiry, owner and compensating controls.

## 7. Required test and exercise programme

The following are acceptance targets for a future implementation. They are not claims that tests currently exist.

| ID | Exercise | Pass condition |
|---|---|---|
| CP-T01 | Compromised key ID after committed invalidation | Every serving verifier rejects it |
| CP-T02 | Attempt to reactivate COMPROMISED or RETIRED ID | Authority rejects transition; audit records attempt |
| CP-T03 | Attempt to decrement/reset epoch | No permitted API or administrator path can perform it |
| CP-T04 | Stale replica/cache after invalidation | No stale verifier accepts |
| CP-T05 | Session database rollback | Pre-recovery sessions remain invalid |
| CP-T06 | Control-plane backup rollback | Authentication stays fenced until independent anchor reconciliation |
| CP-T07 | Authority unavailable or ambiguous | Authentication fails closed; instance not ready |
| CP-T08 | Lost response after committed transition | Same event ID reconciles to one durable result |
| CP-T09 | Regional partition and failover | Partitioned/stale region cannot authenticate |
| CP-T10 | Long-disconnected instance resumes | Must revalidate before authenticated readiness |
| CP-T11 | Runtime identity privilege escalation attempt | Cannot write state, alter IAM or administer key custody |
| CP-T12 | Key-use identity compromise | Cryptographic capability alone cannot authorise terminal key ID |
| CP-T13 | Common cloud root / admin compromise tabletop | Trust dependencies, containment and residual risks are explicitly demonstrated |
| CP-T14 | Dual-control and break-glass exercise | Approval, expiry, alerting and post-action review are evidenced |
| CP-T15 | Audit export tampering or interruption | Gap/tampering is detected; independent evidence remains available |
| CP-T16 | Session generation replay after logout/rotation | Old generation is rejected under concurrency |
| CP-T17 | Verifier deployment regression | No route or deployment can bypass current key/epoch checks |
| CP-T18 | Recovery with conflicting state sources | Authentication remains disabled until conflict is resolved by approved authority |

Test evidence must include configuration and identity context, not only successful HTTP responses. Include negative privilege tests, concurrency, fault injection, restart/failover and operator tabletop evidence.

## 8. Residual risks and explicit limits

- A fully compromised common root of trust may defeat multiple nominally separate services. The architecture must identify that root and avoid overstating isolation.
- Strong consistency and anti-rollback guarantees depend on the actual selected service, configuration, region topology, IAM and recovery process. Product labels are not evidence.
- Independent anchors can themselves be unavailable, compromised or misconfigured; their own recovery and governance must be modelled.
- Dual control reduces unilateral misuse but does not eliminate collusion, coercion or compromised approver devices.
- Fail-closed behaviour protects integrity but can create authentication outages. Availability objectives and incident response must be approved rather than bypassed.
- Provider-side identity/session revocation remains provider-specific and does not replace local session revocation.
- CI success, architecture documentation and unit tests do not constitute penetration testing, independent security audit, operational verification or production readiness.

## 9. Decisions and approval gates

This threat model informs:
- **SSEC-02:** security-state authority and anti-rollback trust anchor;
- **SSEC-03:** key lifecycle, custody, compromise and emergency invalidation;
- **SSEC-04:** restore epoch, consistency, anti-rollback and verifier fencing;
- **SSEC-11:** operational ownership, alerting, incident response and recovery objectives.

Before any implementation authority is considered:
1. Resolve the ultimate trust anchor and control-plane recovery model.
2. Choose one or separate key-status and epoch authorities with explicit common-mode analysis.
3. Define consistency, fencing, cache and failover semantics in measurable terms.
4. Approve administrative identities, dual control, break-glass and independent audit custody.
5. Name accountable security, platform and operations owners.
6. Approve the threat model and convert applicable cases into testable acceptance criteria.
7. Select identity provider/protocol in a separate decision; this threat model does not select one.
8. Obtain explicit implementation approval after independent review.

No schema, migration, provider integration, session-store implementation, authenticated route, production provisioning or customer-data processing is authorised by this document.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
