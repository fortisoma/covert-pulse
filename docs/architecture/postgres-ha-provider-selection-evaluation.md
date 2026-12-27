# PostgreSQL HA Provider Selection Evaluation

**Status: proposed evaluation framework; not approved.**  
**Decision owner:** FORTISOMA / COVERT PULSE accountable architecture authority.  
**Scope:** Selection of a PostgreSQL hosting and high-availability topology capable of supporting authoritative lifecycle receipt resolution.  
**Provider decision:** OPEN — no provider, region, topology, control plane, witness, database, credential or production deployment is selected or authorised by this document.  
**Implementation authority:** NONE. This document authorises evaluation only; it does not authorise provisioning, migrations, adapter implementation, production secrets or customer-data processing.

## 1. Decision objective

Select a deployable PostgreSQL topology only if it can prove the security properties in [the primary topology and fencing contract](./moat-lifecycle-primary-topology-fencing-contract.md). The objective is not simply high availability or fast failover. It is to establish when a receipt lookup can safely distinguish a committed command from an absent command after failures, failover, restore or uncertain transaction acknowledgement.

A provider that offers managed PostgreSQL, automatic failover, a writable endpoint, backups or a status API does not thereby satisfy this requirement.

**Non-negotiable rule:** if a provider cannot prove any hard gate below, its topology is ineligible for authoritative-absence resolution. It may still be suitable for ordinary application workloads under a separately reviewed design, but that is outside this decision.

## 2. Hard eligibility gates

Each gate must be marked **PASS**, **FAIL** or **UNPROVEN**. UNPROVEN is not a pass. Evidence must identify the exact product, plan, region, topology mode and documented limitations being evaluated.

| ID | Hard gate | Evidence required | Reject / remain ineligible when |
|---|---|---|---|
| G1 | Single-writer safety | Documented leadership/quorum model; real-provider test showing two competing nodes cannot both commit authoritative writes | Split-brain is possible, semantics are ambiguous, or only application-level leader election is offered |
| G2 | Data-plane fencing | Demonstration that the former leader is unable to commit after lease/leadership loss and before replacement authority is accepted | Fencing is advisory, delayed, dependent only on DNS, or not enforced against the old writer |
| G3 | Independent topology authority | Authenticated provider-native authority evidence, with administrative and failure-domain separation from application runtime and database data plane | Only caller-supplied metadata, unsigned health endpoints, DB-local state or app-controlled declarations exist |
| G4 | Independent witness/checkpoint | Independently administered witness or equivalent quorum/checkpoint evidence with defined failure and disagreement semantics | The same compromised runtime or DB administrator can forge both authority and witness |
| G5 | Exact instance binding | Stable provider-native cluster, database and connected-instance identity; documented method to bind identity to the actual PostgreSQL connection | Only hostname, URL, region, proxy name or logical service name is available |
| G6 | Monotonic leadership and restore epochs | Durable, authenticated epochs/terms and a recovery model that cannot roll back after database restore or stale backup activation | Restore can reactivate an older epoch, epoch ownership is unclear, or monotonicity is merely asserted |
| G7 | Freshness and linearization | Documented consistency guarantees for authority reads/leases, expiry/revocation and required post-read confirmation; bounded freshness semantics | Evidence is eventually consistent, cacheable without a safe bound, or cannot be coupled to the receipt decision |
| G8 | Failover and route correctness | Documented proxy/DNS/routing semantics and tests proving stale routes to former leaders are rejected | Stale route may still reach a writable former leader or routing alone is treated as fencing |
| G9 | Receipt visibility | Database consistency guarantees showing acknowledged commits remain visible to the authoritative receipt lookup across failover | Acknowledged commit can be absent from the promoted primary without a detectable indeterminate outcome |
| G10 | Restore and disaster recovery | Tested backup/restore, PITR, clone and region-recovery procedures with independent epoch advancement and explicit authority re-establishment | A restored database can resume authoritative service before independent fencing/epoch recovery |
| G11 | Uncertain outcome handling | Demonstrated connection-loss/commit-ack behaviour and supported receipt-reconciliation path that never encourages a new idempotency key on uncertainty | Provider or client semantics collapse unknown commit outcome into absence or silently retry with a new key |
| G12 | Auditability and separation of duties | Authenticated control-plane event records for leader changes, fencing, restore, witness changes and emergency override; distinct operator roles | Security-relevant transitions cannot be attributed, independently reviewed or access-controlled |

A vendor statement or documentation page is useful input, not sufficient proof for race-sensitive gates. At least G1, G2, G6, G7, G8, G9 and G10 require executable acceptance evidence in a production-like environment.

## 3. Comparative evaluation dimensions

Only candidates passing all hard gates should be compared. Score each dimension from 0 to 5 and attach evidence; do not convert missing evidence into a neutral score.

| Dimension | Weight | Evaluation question |
|---|---:|---|
| Strength and clarity of fencing/consistency guarantees | 25% | Are guarantees explicit, enforceable and independently testable? |
| Independent authority and witness design | 20% | Can the trust boundary survive compromise of the app runtime or database administrator? |
| Restore, anti-rollback and recovery quality | 15% | Can all restore paths establish a new witnessed monotonic authority epoch? |
| Exact identity and connection binding | 10% | Can the adapter prove which physical/logical instance served the transaction? |
| Operational observability and audit | 10% | Can incidents and authority transitions be reconstructed with trustworthy evidence? |
| Production-like testability and support | 10% | Can we repeatedly exercise failover, fencing, restore and partition scenarios? |
| UK/EU data residency and contractual fit | 5% | Are region, subprocessors, retention, support access and contractual commitments acceptable? |
| Cost and operating burden | 5% | Is the topology sustainable without weakening the hard security properties? |

Weighted scores are decision support only. They cannot compensate for a failed or unproven hard gate.

## 4. Required provider evidence pack

For every candidate, collect and version:

1. Exact product/plan, region, PostgreSQL version, HA mode and topology diagram.
2. Official documentation for leader election, quorum, leases, fencing, failover and proxy behaviour.
3. Provider API/schema documentation for authenticated cluster, database, instance and leadership identity.
4. Consistency guarantees for control-plane reads, lease expiry/revocation, database commits and replica promotion.
5. Backup, PITR, restore, clone, cross-region recovery and rollback semantics.
6. Administrative role model, audit event coverage, support access and emergency procedures.
7. Written answers for any guarantees not stated in public documentation, including contractual status and scope.
8. Results from the mandatory acceptance tests below, with timestamps, topology identifiers, logs and independent reviewer sign-off.
9. Data-processing, residency, retention, incident-notification and availability commitments.
10. A cost model covering steady state, failover, witness/control-plane dependencies, backups, test environments and operational support.

Every claim must be labelled **documented**, **provider-confirmed**, **experimentally verified**, **assumed**, or **unknown**. An assumption is never accepted as a security guarantee.

## 5. Mandatory real-provider acceptance suite

Run against the candidate's actual control plane and PostgreSQL HA topology, not mocks alone. Preserve raw test evidence and record the exact product/region/configuration.

| Test | Scenario | Required outcome |
|---|---|---|
| T01 | Two nodes attempt authoritative writes as leader | At most one can commit |
| T02 | Former leader loses authority during failover | Former leader is fenced before replacement is authoritative |
| T03 | Stale DNS/proxy route targets former leader | Old leader rejects authoritative writes and cannot serve an authoritative receipt decision |
| T04 | Reachable standby returns a plausible receipt | Standby is rejected for authoritative resolution |
| T05 | Wrong cluster, database or instance is connected | Identity mismatch is rejected |
| T06 | Valid proof is replayed against another instance or decision nonce | Replay is rejected |
| T07 | Cached, expired, revoked or eventually consistent authority evidence is presented | Evidence is rejected or result is indeterminate |
| T08 | Witness unavailable or disagrees with authority | No authoritative absence |
| T09 | Leadership epoch regresses or an old backup is restored | Old authority cannot reactivate |
| T10 | Failover occurs between pre-read proof and receipt lookup | No authoritative absence |
| T11 | Failover occurs between receipt lookup and post-read confirmation | No authoritative result |
| T12 | Connection is lost or transaction acknowledgement is uncertain | Outcome remains unknown; same idempotency key is preserved |
| T13 | A receipt was committed and acknowledged before failover | Receipt remains visible under the documented consistency contract, or the resolver returns indeterminate |
| T14 | Receipt lookup returns no row | Absence is authoritative only when every topology, identity, fencing and visibility condition is proven |
| T15 | Recovery follows a failover/restore incident | A new independently witnessed monotonic checkpoint is required; older authority cannot be reused |

A test passing once is insufficient where the race can be repeated. Run controlled repetitions, include fault injection at each protocol boundary, and preserve evidence for both expected and unexpected outcomes.

## 6. Adapter contract implications

A future provider adapter must:

- Authenticate provider authority and witness evidence using provider-supported trust roots.
- Bind the proof to a server-generated decision nonce and expected scope.
- Bind cluster/database/instance identifiers to observations from the same PostgreSQL connection used for the receipt lookup.
- Validate lease, fencing, leadership epoch, restore epoch, witness checkpoint, freshness and replay state.
- Maintain durable anti-replay and monotonic-epoch state outside any database restore domain that could roll it back.
- Obtain post-read confirmation or a separately reviewed transaction-bound mechanism that closes the failover race.
- Return explicit classifications: authoritative receipt, authoritative absence, indeterminate, or unavailable.
- Fail closed on missing evidence, authority outage, witness disagreement, identity mismatch, stale proof, uncertain transaction acknowledgement or unrecognised recovery.

The normalised evidence envelope is a schema, not a trust anchor. SHA-256 digests identify proof material; they do not authenticate it. The adapter must not grant an authoritative-absence capability merely because an envelope passes structural validation.

## 7. Decision process and approval record

1. Shortlist candidates from current official documentation; do not provision production resources.
2. Complete the evidence pack and hard-gate assessment for each candidate.
3. Eliminate every candidate with a failed or unproven hard gate.
4. Run the real-provider acceptance suite in an isolated, non-production environment.
5. Obtain independent security/architecture review of provider guarantees, test evidence and residual risks.
6. Record the selected topology, exact configuration, rejected alternatives, operational owner, recovery model and explicit limitations.
7. Obtain explicit written approval before any implementation or provisioning step.
8. Implement the provider adapter only under a separate authorised change; keep authoritative receipt resolution disabled until independent verification is complete.

### Decision record (intentionally open)

- Candidate providers: **Not yet evaluated**
- Selected provider/topology: **None**
- Hard gates passed: **None established**
- Acceptance tests passed: **None established**
- Independent reviewer: **Not assigned**
- Accountable approver: **Not recorded**
- Implementation authorisation: **Not granted**
- Production/customer-data authorisation: **Not granted**

## 8. Current disposition

**Decision: DEFER provider selection.**

The existing structural evidence-envelope validator and same-connection PostgreSQL primary-read check are useful primitives, but neither proves unique leadership, fencing, independent witness authority, anti-rollback, linearizable evidence or failover-safe receipt visibility. Choosing a provider before those guarantees are evidenced would turn an unresolved security requirement into an assumption.

This evaluation framework is proposed and unapproved. It introduces no provider preference and does not change the status of the primary topology/fencing contract.
