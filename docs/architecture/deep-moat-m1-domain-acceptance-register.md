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
| Evidence verification | Verified/rejected/unavailable/revoked outcomes; affirmative controls for verified | New verification contract and tests | No source retrieval, byte hashing or legal determination |
| Metric definition | Numerator, denominator, population, window, exclusions, source, version, unit, direction and limitations | Measurement validator | Definition only |
| Metric observation | Period, values, calculation version, evidence and reconciliation state | Observation contract and tests | No source reconciliation or evidence verification |
| Metric calculation | Version-matched deterministic aggregation over adapter-normalised facts; explicit eligibility, duplicate detection, unit and denominator guards | Calculation module and tests: count, sum, average, percentage, ratio, minimum, maximum | No tenant-source selection/query, source-level exclusion enforcement, evidence verification or cross-source reconciliation |
| Event history | Finite event vocabulary, actor, tenant, assessment and event metadata | Governance validator | Durable append-only storage pending |
| Tenant boundary | Verified server principal and tenant transaction; explicit human actor type for all current portfolio actions | Portfolio service contract and tests | Repository adapter must enforce tenant scope and supply actor type from trusted identity context |
| Privacy and rights | Purpose limitation, permissions, retention, deletion | Architecture and evidence metadata | Enforcement outside pure-domain M1 |
| Audit integrity | Atomic assessment/proposal/decision/event updates | Repository transaction contract | Durable transaction semantics unverified |

## Measurement boundaries

A metric definition is not a measurement. A measurement observation is not proof of source authenticity. The reconciled state must only be produced by a trusted server-side calculation/reconciliation adapter, never accepted as authority from a browser.

A future adapter must load the approved metric definition and exact calculation version; read only purpose-authorised tenant sources; verify source evidence; apply deterministic calculations and exclusions; reconcile values across sources; preserve partial/conflict states; and emit an integrity-protected observation with provenance. Unavailable, stale, revoked, conflicting or incomplete sources must remain visible and must never be silently coerced to zero or success.

The observation contract validates observation shape and percentage arithmetic. The calculation module deterministically aggregates adapter-normalised facts for count, sum, average, percentage, ratio, minimum and maximum operations, and requires an exact calculation-version match. It does not select/query tenant sources, enforce source-level exclusions, sign observations, verify evidence bytes, reconcile independent sources or establish causation. The trusted adapter remains responsible for authorised source selection, period and population construction, exclusions, evidence verification and reconciliation.

## Evidence verification boundaries

Only a trusted server-side adapter may create a verified outcome. It must establish source availability, digest match against retrieved bytes, rights confirmation, purpose authorisation and enforceable retention. Metadata or user assertion is not verification. Non-verified outcomes require an explanation. Legal rights and retention policy determinations remain governance responsibilities.

## M1 exit decision

The domain-contract increment covers assessment, lifecycle, independent review, stable review-decision IDs and same-request retry handling, explicit human-only actor enforcement, evidence-verification and measurement-observation schemas, and deterministic aggregation over adapter-normalised metric facts. It does not include persistence, authenticated routes, source-system adapters, actual evidence verification, tenant-source selection or live source reconciliation.

M2 persistence remains gated by approval of authentication/session architecture, data governance, least-privilege role design and tenant-isolation migration plan. No customer data may be accepted before those gates and end-to-end verification pass.
