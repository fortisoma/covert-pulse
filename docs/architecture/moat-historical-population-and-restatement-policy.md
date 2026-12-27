# Deep Moat Engineering — Historical Population and Restatement Policy

**Status:** Proposed engineering policy; not approved for production use.  
**Scope:** Source-backed historical metric populations, late-arriving records, deletion, merge and correction semantics.  
**Decision boundary:** This proposal does not establish that any vendor exposes the required source history, nor approve a vendor, metric population or production connector.

## 1. Problem

A source export is not automatically a complete or historically stable representation of a metric population. Records can arrive after the event they describe, be deleted or merged after the event, or be corrected after a measurement has been produced. If a later export silently changes an earlier report's population, the system cannot explain whether the metric changed because the business changed, the source changed, or the extraction changed.

Every measurement therefore needs two distinct time concepts:

- **Event time:** when the business event or state transition relevant to the metric occurred.
- **Knowledge time:** when the source system first made that record or change observable to extraction.

A reporting-period boundary alone is insufficient. The source snapshot's knowledge-time cutoff must also be explicit.

## 2. Proposed invariants

1. Every measurement binds to an immutable source snapshot (or explicitly enumerated snapshots), snapshot ID, as-of cutoff, source query fingerprint, versioned selection contract and reporting period.
2. The reporting period uses the contract's half-open interval [start,end) and IANA timezone rules. Snapshot cutoff is a separate instant; it is not inferred from period end or capture time.
3. A completed measurement is immutable. New source knowledge creates a new measurement revision; it never silently rewrites the prior result.
4. Late-arriving records are evaluated against both event time and knowledge time. A record first observable after the original snapshot cutoff is not backfilled into that frozen run.
5. A later deletion or merge does not silently rewrite an earlier snapshot or historical result. Its effect is governed by an explicit metric-specific policy and source-provided effective/observed timestamps.
6. No record is silently deduplicated, discarded or reassigned to a canonical entity. Every selection, exclusion, merge resolution and unresolved case is accounted for.
7. If the source cannot provide the history or metadata required by the selected policy, the result is partial, unavailable or conflict—not an inferred complete result.

## 3. Late-arriving records

For event-time metrics, a record is eligible for a frozen run only when its event time falls within the reporting interval, it was observable to source extraction no later than that run's snapshot cutoff, its status and metric-specific predicates satisfy the versioned selection contract, and it is present in a source snapshot whose completeness has been independently established.

A record that describes an in-period event but first becomes observable after the cutoff is a **late arrival**. It is excluded from the original run with an explicit reason such as observed_after_snapshot_cutoff. It may be included in a later restatement run, with a new snapshot and revision linked to the original.

The source must expose a trustworthy first-observed/source-created timestamp or equivalent change-history evidence. An extraction timestamp proves when the export was captured, not when each record first became available. If the source cannot distinguish these, late-arrival completeness cannot be claimed.

For state-duration or point-in-time metrics, event-time rules may not be sufficient. The metric definition must specify the relevant state transition, effective-time semantics and observation cutoff separately.

## 4. Deletion and retraction

Deletion is not one universal metric rule. The source adapter and metric definition must distinguish deletion effective time, deletion first-observed time or tombstone/change-log position, deletion reason (user removal, duplicate cleanup, privacy erasure, invalidation or retention expiry), and whether the metric measures historical events, retained records or current valid entities.

**Proposed default for event-count metrics:** A later deletion does not erase an event validly present in the frozen source snapshot. It affects a later restatement only where the metric's approved definition explicitly treats that deletion reason/effective time as invalidating the historical event. Privacy erasure and legal deletion obligations take precedence over metric reproducibility; retained outputs must not preserve personal data where deletion obligations require removal.

A source that omits deleted records without tombstones or an equivalent auditable change feed cannot support reliable deletion-aware historical restatement. The platform must not infer that an absent record was never present.

## 5. Merge and canonical-entity changes

A merge may represent duplicate cleanup, identity resolution or a substantive business correction. The source must expose original record ID, canonical target ID, merge effective time and first-observed/change-log time (or equivalent immutable event).

**Proposed default:** Preserve original source-record identities in the snapshot and ledger. Do not silently replace them with the current canonical entity. Whether multiple merged records count as one or multiple metric entities must be decided in the metric definition, based on its unit of analysis. If stable merge lineage or the metric's counting grain is unresolved, mark the affected population partial or conflict and withhold a complete metric.

A merge is not automatically equivalent to deletion. The selection contract must not collapse both cases into one generic exclusion rule when their measurement consequences differ.

## 6. Restatement and version history

A restatement is a new, immutable measurement run with a unique run/revision ID; a reference to the prior run; a governed reason (late arrival, source correction, deletion, merge, query/contract correction or other cause); the new source snapshot ID, as-of cutoff, query fingerprint and export evidence; exact selection-contract ID, version and digest; prior and revised population counts, inclusion/exclusion ledgers and metric values; a machine-readable difference ledger keyed by stable source-record identity; and an independent reviewer decision before a restated value is represented as approved.

A restatement must not delete or overwrite its predecessor. Reports must identify whether a value is original, restated, provisional or unavailable. Where policy or law requires erasure, retain only minimum non-identifying audit evidence that is legally permitted; do not retain prohibited personal data merely to preserve metric history.

## 7. Required source contract extensions

The current selection contract validates event timestamp, status, deletion marker and merge target, but does not model the full temporal history required above. Before implementing this policy, a source-specific contract must be reviewed and versioned to cover, where available:

- first-observed/source-created timestamp;
- deletion effective time and deletion-observed time/tombstone sequence;
- merge effective time and merge-observed time/change-log sequence;
- stable source record identity and canonical-entity lineage;
- snapshot ID and snapshot as-of cutoff;
- source query semantics, pagination/snapshot consistency and change-history completeness; and
- metric-specific unit of analysis and restatement rules.

These are semantic fields, not assumptions that every provider uses the same names or guarantees. Vendor API documentation, source-native exports and controlled golden fixtures must establish their meaning.

## 8. Conformance test requirements

A source-specific golden-fixture suite must cover: in-period record observed before cutoff; in-period late arrival observed after cutoff; out-of-period record; deletion before cutoff with tombstone; deletion after cutoff without retroactive mutation; deletion effective time distinct from observed time; merge before cutoff with lineage; merge after cutoff without retroactive mutation; unresolved or cyclic merge lineage; repeated exports of the same immutable snapshot; later snapshot with correction and explicit restatement linkage; missing change history/tombstones/ambiguous timestamps; privacy erasure constraints; and stable record identity across pagination/export boundaries.

Each fixture needs authenticated or independently controlled provenance. A query fingerprint and capture timestamp are traceability metadata; by themselves they do not prove that the vendor executed the intended query or returned a complete population.

## 9. Current implementation boundary

A pure-domain evaluator now consumes a normalised snapshot descriptor including source-system identity and a SHA-256 query fingerprint, plus records with event time, first-observed time, deletion effective/observed time and reason, and merge effective/observed time. The fingerprint binds the supplied query identity in the domain result; it does not prove the source executed that query. It applies a half-open reporting interval and a separate snapshot knowledge-time cutoff; excludes late arrivals; preserves original identities for changes first observed after the cutoff; and checks reporting-boundary offsets against the declared IANA timezone.

Deletion and merge metadata are evaluated independently: a record can carry both lifecycle events, and neither event suppresses the other. Partial lifecycle metadata is rejected rather than silently ignored. Deletion or merge changes that are both effective and known by the cutoff are **unresolved**, not automatically excluded. If both apply to one record, both blockers and both unresolved lifecycle entries are retained while the record receives one unresolved population-ledger disposition. The evaluator emits a blocking issue until the metric-specific deletion rule or merge unit-of-analysis rule is governed. It also detects cycles among effective, known merge edges for in-period records present in the supplied normalised record set. It cannot prove that the supplied set contains the full source merge graph or validate target lineage outside that set. Future-effective changes known at cutoff are recorded without changing the frozen population. A record-level disposition ledger binds each source ID to its event time, first-observed time and inclusion/exclusion/unresolved decision. Ledger arrays are canonically ordered, making the population digest invariant to source-record input order while ensuring timestamp changes alter the digest.

A zero-record snapshot is permitted: an empty population can be a valid measurement result when the source snapshot's completeness and query execution have been independently established. The evaluator itself cannot establish that precondition; an empty array must not be treated as proof that the source returned a complete empty population.

This remains a deterministic domain contract only. It does not authenticate timestamps, prove source snapshot completeness, establish provider change-feed semantics, resolve metric-specific lifecycle policy, execute durable restatements, enforce privacy erasure or persist immutable runs. Existing golden-fixture provenance fields do not authenticate source-side query semantics or population completeness. No vendor-specific source contract, production connector or source-native historical fixture has been approved.

**Acceptance consequence:** Until a vendor-specific contract, metric-specific lifecycle rules and source-native fixtures demonstrate these semantics, historical population coverage and restatement correctness remain open M1 acceptance blockers. Do not describe current source-selection logic as historically complete.

## 9. Empty populations and denominator semantics

A source snapshot may validly contain zero records, and a non-empty source snapshot may contain zero eligible records after governed selection. Neither case may be converted automatically into a numeric zero for every metric.

The calculation boundary now requires an explicit empty-population decision bound to the metric ID and calculation version whenever no eligible facts exist:

- **zero:** permitted only for additive count and sum operations, where zero is mathematically defined;
- **undefined:** produces a null value and an explicit undefined result state; it does not manufacture a denominator or imply a measured zero;
- **block:** withholds the calculation.

The decision carries its own policy version. A policy for another metric or calculation version is rejected. This is a domain contract, not an approved metric policy; the business meaning and authorised choice must still be reviewed for each metric. Source completeness remains an independent prerequisite: an empty array alone is not evidence of a complete empty source population.

## 10. Metric-specific lifecycle policy proposal and review

The domain now defines a **proposal and independent-review contract**, not an active policy registry or evaluator override. Proposal/review timestamps accept at most millisecond precision; finer fractional precision is rejected rather than silently truncated during canonicalisation and digest generation. A proposal is bound to tenant, metric ID, calculation version, source system, source contract ID/version, policy ID/version and proposer. Its canonical SHA-256 digest binds the complete normalised proposal; a review must present that unchanged digest.

Deletion reasons are normalised into a finite vocabulary: `customer_requested_removal`, `privacy_erasure`, `duplicate_cleanup`, `invalid_record`, `retention_expiry`, `source_correction` and `unknown`. A proposal must state a treatment and a reason for every category, plus an overall rationale and a rationale for the merge treatment. Unknown reasons and unclassified customer-requested removals must block measurement. A customer-requested removal cannot be presumed to be either an ordinary business-record removal or a privacy erasure. Privacy erasure cannot be treated as an ordinary preserve/exclude metric rule: it requires a separate privacy-authority decision and must not be used to justify retaining personal data for reproducibility. This validator does not decide whether a request legally qualifies as erasure or implement erasure; privacy authority and execution remain separate controls.

Merge proposals declare a unit of analysis and a compatible treatment. Source-record grain preserves source identities; canonical-entity grain requires canonical collapse; business-event grain remains blocked until a separately versioned event-identity contract exists. Unresolved merge targets always block measurement. The proposal validator does not perform deduplication, resolve canonical entities or rewrite a population.

Approval requires a reviewer distinct from the proposer, an unchanged proposal digest, full proposal revalidation, a rationale and governed evidence references scoped to the proposal tenant and source system. Rejection produces a rejected review record, not an active policy. These are pure-domain validation contracts only: caller-supplied identities are not authenticated by this module; reviewer authority is not enforced here; decisions are not persisted; and the historical population evaluator does not yet consume approved policies. Until trusted reviewer authority, durable immutable decision storage, source-specific golden fixtures and policy-aware evaluator tests exist, all effective-and-known deletion/merge events continue to block the affected measurement.

## 11. Append-only lifecycle decision history contract

A pure-domain history verifier now validates a single proposal's ordered decision history. It requires a submission event by the proposer, an independently reviewed decision bound to the validated review-record digest, and—only after approval—an optional revocation event by an actor distinct from both proposer and reviewer. Each event is bound to the same tenant, policy, proposal and proposal digest; event IDs are unique; sequence numbers are contiguous; timestamps are valid and monotonic; and each SHA-256 event digest links to the preceding event.

The currently supported transitions are `proposal_submitted → review_decided` and, after approval only, `review_decided → policy_revoked`. Rejected proposals cannot be revoked as active policies. Supersession is deliberately not accepted by this verifier until replacement-policy lineage can be validated as a linked history, rather than trusting an unverified replacement pointer.

This is a deterministic integrity and transition validator, not durable append-only storage. It does not authenticate actors, establish revocation authority, prevent a privileged database operator from rewriting stored history, provide transactional uniqueness or concurrency control, or make policies active. Durable storage, database permissions, trusted identity/authority, independent audit and restore/recovery controls remain separate security gates. No history is currently persisted and the historical population evaluator still blocks effective-and-known lifecycle events.

## 12. Durable governance ledger design proposal

A separate [Metric Lifecycle Governance Ledger Persistence Design Proposal](./moat-lifecycle-governance-ledger-persistence-design.md) now specifies the logical records and security/transaction boundaries required before lifecycle decisions can be persisted. It covers tenant isolation, append-only event records, command receipts, idempotent retries, uncertain-commit recovery, independent authority, hash-chain checkpoints, restore epochs and retention/privacy separation.

This is a design proposal only. It does not define an approved migration, schema, runtime writer, control-plane provider or retention period. In particular, a local hash chain is not tamper-proof against a privileged database rewrite; independent checkpointing and restore protection remain required. Implementation remains blocked pending the relevant session-security, privacy, database-threat and explicit implementation approvals. No lifecycle history is currently persisted and no policy is active.

## 13. Lifecycle command idempotency validation

A pure-domain command-envelope contract now creates a versioned canonical request digest bound to tenant, command type, actor, payload and opaque idempotency key. It distinguishes an absent receipt, exact replay and idempotency-key reuse with a different request digest. It also classifies uncertain commit outcomes: a matching receipt returns the original result; only authoritative primary absence permits retry with the same key; unresolved or replica-backed absence remains unknown.

This does not authenticate the actor, establish authority, read or persist receipts, enforce database uniqueness or implement transactional commit recovery. It is not exactly-once execution. Durable receipt lookup, atomic event/receipt writes and uncertain-commit recovery remain unimplemented.
