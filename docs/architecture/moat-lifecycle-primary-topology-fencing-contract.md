# PostgreSQL Primary Topology and Fencing Contract

**Status: proposed architecture contract; not approved or implemented.**

## 1. Purpose

Define the evidence required before the lifecycle command resolver may treat an absent idempotency receipt as authoritative. The contract supplements the primary-read transaction boundary; it does not replace it.

The existing `pg_is_in_recovery() = false` check establishes only that the connected PostgreSQL server reported that it was not in recovery at the time of the query. It does not establish unique leadership, split-brain prevention, quorum, fencing, failover routing correctness, or restore-epoch continuity. A database name, DNS name, proxy endpoint, writable connection, or successful query is not sufficient proof of authoritative-primary status.

Until every mandatory requirement below is satisfied by a selected and independently reviewed topology implementation, receipt absence MUST NOT resolve to `an authoritative-absence capability`.

## 2. Security properties

A conforming deployment MUST provide all of the following:

1. **Single-writer authority:** at most one database instance can accept authoritative writes for a cluster and topology epoch.
2. **Enforced fencing:** a former leader is prevented from committing writes after its authority expires or a newer leader epoch is issued. A control-plane declaration without enforcement at the data plane is insufficient.
3. **Monotonic epochs:** leadership epochs and restore epochs are strictly monotonic within their authority scope. Restoring an old database backup MUST NOT restore authority to an old epoch.
4. **Independent authority:** the topology authority and its witness/checkpoint mechanism are separated from the application runtime and database data plane sufficiently to resist a single compromised runtime or database administrator asserting a false current leader.
5. **Instance binding:** topology evidence identifies the exact database cluster and instance, not merely a hostname, URL, region, or logical service name.
6. **Freshness and linearizability:** the authority can establish that the lease/epoch used for the decision is current at the required consistency point. Cached or eventually consistent status is not authoritative.
7. **Fail-closed behaviour:** loss of quorum, witness, control plane, fencing state, or proof freshness prevents an authoritative absence result.

## 3. Required topology evidence

The provider-neutral normalised envelope and current schema-validation boundary are specified in [the PostgreSQL Primary Topology Evidence Envelope](./postgres-primary-topology-evidence-envelope.md). The schema validator does not authenticate the provider or witness proofs.


A provider-specific adapter MUST translate its independently authenticated topology authority into a validated, immutable evidence object containing at least:

- stable cluster identity;
- expected database identity;
- exact connected instance identity;
- current leader/lease identifier;
- monotonic leadership epoch or term;
- monotonic restore/recovery epoch;
- fencing generation/token identifier;
- authority and witness/checkpoint identity;
- proof issue time, expiry time, and request/decision nonce;
- a canonical digest binding the complete evidence object.

The adapter MUST authenticate the source of this evidence using a provider-supported mechanism and a trust root that is not supplied by the application request. The evidence MUST be bound to the same cluster and instance observed by the PostgreSQL connection. A caller-supplied identity, environment variable, DNS answer, proxy header, or unsigned health response MUST NOT satisfy this requirement.

The exact fields, signatures, and proof mechanism are provider-specific and remain undecided until a provider and its documented consistency/fencing semantics are reviewed. This contract does not prescribe a vendor or assume that a provider offers the required guarantees.

## 4. Decision protocol

A future authoritative receipt-resolution operation MUST execute one bounded protocol:

1. Create a unique decision nonce and obtain fresh, authenticated topology evidence from the independent authority.
2. Verify the authority identity, witness/checkpoint status, lease validity, monotonic leadership epoch, restore epoch, and fencing generation. Reject stale, expired, replayed, ambiguous, or inconsistent evidence.
3. Open a connection through the approved primary route and begin a read-only transaction.
4. In that transaction, verify the PostgreSQL server identity, cluster/database binding, and `pg_is_in_recovery() = false`. The existing primary-read boundary remains necessary but is not sufficient.
5. Bind the database-observed instance and cluster identities to the topology evidence. Perform the parameterised receipt lookup on the same connection and transaction.
6. Obtain the required fresh post-read authority/witness confirmation, or use an explicitly reviewed transaction-bound lease mechanism that provides equivalent linearizable assurance. The confirmation MUST establish that the same leadership and restore epochs remain authoritative for the decision.
7. Commit the read transaction and return the receipt result only if every proof and transaction acknowledgement succeeds.

If the provider cannot establish the required relationship between the database read and the topology authority's linearization point, the operation MUST return an indeterminate/unavailable result. A pre-read check followed by a normal query is not, by itself, sufficient to close a failover race.

The protocol MUST NOT claim that a successful read-only transaction is an exactly-once write receipt, nor infer that an absent receipt proves a command did not commit unless the topology and receipt-store consistency contract makes that conclusion valid.

## 5. Receipt absence and outcomes

The resolver may classify an absent receipt as authoritative only when:

- the primary topology and fencing contract is satisfied;
- the database identity is bound to the current witnessed leadership and restore epochs;
- the read is executed against the authoritative primary under the required consistency level;
- the receipt store is transactionally coupled to the lifecycle event and command claim;
- the receipt lookup has the required visibility guarantees for all acknowledged commits;
- no unresolved failover, restore, partition, replay, or authority transition exists.

Otherwise, the outcome is `unknown_do_not_retry_with_new_key` or a controlled unavailable result. It MUST NOT be converted to `retry_same_key` unless an authoritative primary read has established absence under the approved topology contract. It MUST NOT encourage a new idempotency key after an uncertain commit.

## 6. Failure and recovery rules

The implementation MUST fail closed for:

- unavailable or stale topology authority/witness;
- lost quorum or ambiguous leader;
- expired or revoked lease;
- leadership epoch regression or unexpected epoch change;
- restore epoch regression, missing restore evidence, or unrecognised recovery;
- mismatch between topology evidence and connected database identity;
- former leader not demonstrably fenced;
- failover during the read/confirmation window;
- read-only transaction or connection loss with uncertain completion;
- witness disagreement, signature failure, nonce replay, or proof parsing failure.

A recovery procedure MUST establish a new monotonic epoch and independently witnessed checkpoint before authoritative resolution resumes. Merely restarting the application, refreshing DNS, restoring a database, or observing that a node accepts connections MUST NOT clear an authority incident.

## 7. Separation of duties and operational controls

The authority that issues or advances leadership epochs MUST be distinct from the application runtime identity. Restore, failover, fencing override, witness reconfiguration, and epoch reset operations MUST be separately authorised and auditable.

Trust-expanding recovery actions require independent approval bound to the exact cluster, epoch, action, environment, and evidence digest. Emergency restrictive actions may be performed under a separately approved break-glass policy, followed by independent review. Break-glass access MUST NOT silently create a new authoritative epoch or bypass fencing.

Operational evidence MUST record the decision ID, nonce, cluster/instance identity, leadership and restore epochs, witness checkpoint, proof digests, timestamps, result classification, and reason for rejection. It MUST NOT record session secrets, raw authentication credentials, or unnecessary business payloads.

## 8. Mandatory acceptance tests

A selected implementation MUST demonstrate, using the real provider control plane and PostgreSQL topology rather than only mocks:

1. Two competing nodes cannot both commit writes as leader.
2. The former leader is fenced before a replacement leader becomes authoritative.
3. A stale DNS/proxy route to the former leader is rejected.
4. A standby is rejected even when it is reachable and returns plausible receipt data.
5. A different cluster, database, or instance is rejected.
6. A topology proof for one instance cannot be replayed against another instance or decision nonce.
7. Cached, expired, revoked, or eventually consistent authority evidence is rejected.
8. Witness outage or disagreement prevents authoritative absence.
9. Leadership epoch rollback and restore from an older backup are rejected.
10. Failover between pre-read proof and database lookup cannot produce an authoritative absence.
11. Failover between lookup and post-read confirmation cannot return an authoritative result.
12. A connection loss or uncertain transaction acknowledgement never becomes an authoritative absence.
13. A committed command receipt remains visible under the documented primary-read consistency guarantees after failover.
14. An absent receipt is classified as authoritative only when every topology, fencing, witness, and receipt-store condition is satisfied.
15. Recovery requires a new witnessed monotonic checkpoint and cannot reactivate an older lease or epoch.

Tests MUST preserve evidence of the exact provider configuration, topology version, test scenario, and observed control-plane/data-plane outcomes. Synthetic tests remain useful for protocol validation but do not satisfy provider acceptance.

## 9. Open decisions

The following remain open and require explicit architecture/security approval:

- database hosting and high-availability topology;
- independent topology authority and witness design;
- provider-native cluster and instance identity mechanism;
- fencing mechanism and its enforcement point;
- leadership and restore epoch ownership, durability, and anti-rollback;
- proof freshness, lease duration, and linearization semantics;
- primary routing and failover behaviour;
- independent administration, break-glass and recovery authority;
- receipt-store consistency and visibility guarantees;
- provider-specific acceptance environment and independent reviewer.

No vendor, topology, control plane, witness, credential, production database, migration, or customer-data processing path is selected or authorised by this document.

## 10. Implementation gate

The current `postgres-primary-read.mjs` module remains a narrow transaction primitive. It checks the connected server's recovery state, database name, and read-only transaction mode, and constrains the trusted callback to one read query. It does not implement this topology contract, query a receipt table, authenticate a witness, verify fencing, or prove authoritative absence.

The next implementation step is **not** to set `an authoritative-absence capability` from that primitive. First select and review a topology whose documented guarantees satisfy this contract; then implement a provider adapter and real failover/fencing acceptance tests. Only after those pass may a receipt resolver consume the evidence. Until then, the lifecycle command blueprint's uncertain-outcome path remains the safe behaviour.

**Status summary:** proposed contract documented; provider semantics unverified; no implementation or activation authority; lifecycle command resolver remains unwired; production/customer-data use remains prohibited.
