# Deep Moat Engineering — M1 Domain Acceptance Register

**Status:** Domain-contract implementation increment; not approval to process customer data or deploy.  
**Scope:** Pure-domain contracts and repository-agnostic service only.

A passing unit test validates a software contract, not source authenticity, legal authority, production security or operational effectiveness.

## Acceptance matrix

| Area | Requirement | Current implementation | Boundary |
|---|---|---|---|
| Assessment | Required fields, owner, customer value, mechanism, risks, next action | Assessment validator and tests | Deterministic payload validation |
| Taxonomy | Twenty recognised domains | Assessment validator and tests | Historical taxonomy versioning remains a persistence concern |
| Replication | Ten tests, uncertainty and unknowns explicit | Assessment validator and tests | Payload-level coverage |
| Lifecycle | Ten stages; one-stage progression; maturity independent | Portfolio service and event validator | Atomicity depends on repository transaction |
| Maturity | One-level proposals; evidence gates; independent review; stale protection; stable decision identity and same-request retry handling | Portfolio service, governance contracts and regression tests | In-process retry contract only; durable uniqueness/concurrency remains unproven |
| No-opportunity | Explicit rationale and independent approval/rejection with stable decision identity and same-request retry handling | Portfolio service and regression tests | In-process retry contract only; persistence pending |
| Evidence metadata | Source, owner, capture time, declared rights, purpose, retention and digest format | Measurement validator | Metadata validation only |
| Evidence verification | Tenant-bound source retrieval, byte-level digest verification, purpose-bound governance decision and verified/rejected/unavailable outcomes | Server-composed verifier, tenant resolver marker, registered adapter boundary, byte hashing and tests | No production source adapters, persistent audit, retention executor or legal determination; governance policy is injected and requires independent review |
| Metric definition | Numerator, denominator, population, window, exclusions, source, version, unit, direction and limitations | Measurement validator | Definition only |
| Metric observation | Period, values, calculation version, evidence and reconciliation state | Observation contract and tests | No source reconciliation or evidence verification |
| Metric calculation | Version-matched deterministic aggregation over adapter-normalised facts; explicit eligibility, duplicate detection, unit and denominator guards | Calculation module and tests: count, sum, average, percentage, ratio, minimum, maximum | Source adapter remains responsible for authorised population, period and exclusion completeness |
| Event history | Finite event vocabulary, actor, tenant, assessment and event metadata | Governance validator | Durable append-only storage pending |
| Tenant boundary | Verified server principal and tenant transaction; explicit human actor type for all current portfolio actions | Portfolio service contract and tests | Repository adapter must enforce tenant scope and supply actor type from trusted identity context |
| Privacy and rights | Purpose limitation, permissions, retention, deletion | Architecture and evidence metadata | Enforcement outside pure-domain M1 |
| Audit integrity | Atomic assessment/proposal/decision/event updates | Repository transaction contract | Durable transaction semantics unverified |

## Measurement boundaries

A metric definition is not a measurement. A measurement observation is not proof of source authenticity. The reconciled state must only be produced by a trusted server-side calculation/reconciliation adapter, never accepted as authority from a browser.

A future production adapter must load the approved metric definition and exact calculation version; read only purpose-authorised tenant sources; enforce tenant and period scope; establish population and exclusion completeness; verify source evidence; apply deterministic calculations; reconcile values across sources; preserve partial/conflict states; and persist an integrity-protected observation with provenance. Unavailable, stale, revoked, conflicting or incomplete sources must remain visible and must never be silently coerced to zero or success.

The observation contract validates observation shape and percentage arithmetic. The calculation module deterministically aggregates adapter-normalised facts for count, sum, average, percentage, ratio, minimum and maximum operations, and requires an exact calculation-version match. The reconciliation module compares independent observations under an explicit policy and preserves missing, stale, partial and conflict states. The source-coverage contract binds every returned fact to exactly one inclusion or reasoned exclusion entry, checks eligibility, duplicate IDs, record counts, exact tenant/source/metric/version/period scope, a source snapshot, extraction/selection version, manifest digest and pagination completion. The measurement service requires an injected independent verifier envelope binding those values to source-native control evidence before any calculation. A plain adapter completeness flag or a self-reported manifest is insufficient; if the verifier is missing, unavailable or cannot independently establish the source export/snapshot, calculation fails closed. This validator checks the envelope and ledger but does not itself verify a vendor signature, API cursor chain or authoritative source count; no production source-control verifier is configured. The governed evidence verifier accepts only an in-process verified tenant principal, reads through a server-registered source adapter, checks the returned tenant ID, hashes the returned bytes and requires an affirmative separate governance-policy decision for rights, purpose and retention. The new governed measurement service composes trusted metric/calculation/policy registries, expected-source adapters, a mandatory source-access-policy preflight before metric fact retrieval plus a postflight decision over returned source metadata, population assessments, evidence verification, deterministic calculations and cross-source reconciliation. It rejects tenant/metric/version/period/source/purpose mismatches, exposes missing/offline sources as partial or unavailable, and never accepts caller-supplied registries or verification envelopes. This remains a composition seam: the injected coverage verifier is a contract boundary and no production source-control verification is configured; production adapters, persistence, audit, retention execution and causality remain outside this increment.

## Evidence verification boundaries

Only the server-composed governed evidence verifier may create a verified outcome in this increment. It requires a principal carrying the tenant resolver's in-process verification marker; chooses an adapter from a server-controlled registry; checks the adapter's returned tenant ID; hashes bounded bytes returned by that adapter; and obtains affirmative rights, purpose and retention decisions from an injected governance policy. Metadata or user assertion is not verification. Non-verified outcomes require an explanation. The governance policy and source adapters are not configured for production, no evidence is persisted, and legal rights/retention determinations remain governance responsibilities.

## M1 exit decision

The domain-contract increment covers assessment, lifecycle, independent review, stable review-decision IDs and same-request retry handling, explicit human-only actor enforcement, evidence-verification and measurement-observation schemas, deterministic aggregation over adapter-normalised metric facts, policy-bound source reconciliation, tenant-scoped byte verification, source-population ledger validation and a source-native coverage-verification composition seam. It does not include production source-system adapters or access policy, production source-native coverage verification or independently proven population/exclusion completeness, persistent measurement/evidence/audit storage, authenticated routes, production governance policy or live customer-data processing.

M2 persistence remains gated by approval of authentication/session architecture, data governance, least-privilege role design and tenant-isolation migration plan. No customer data may be accepted before those gates and end-to-end verification pass.
