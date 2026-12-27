# COVERT PULSE session security decision register

**Status:** Open decision register; no decisions in this record are approved.
**Scope:** Pre-implementation architecture and policy decisions for application sessions.
**Related records:** [Lifecycle contract](./session-lifecycle-contract.md); [policy decision record](./session-security-policy-decision-record.md); [technical design](./session-store-technical-design.md); [review findings](./session-security-review-findings.md); [control design proposal](./session-security-control-design-proposal.md); [control-plane architecture evaluation](./session-security-control-plane-architecture-evaluation.md); [control-plane threat model](./session-security-control-plane-threat-model.md); [trust-anchor and recovery proposal](./session-security-trust-anchor-recovery-proposal.md).
**Identity provider/protocol:** Deliberately undecided.
**Implementation authority:** None. This register does not authorise schema, migrations, code, provider integration, production provisioning or customer-data processing.

## 1. How to use this register

Each decision must be resolved in its owning ADR or policy record. This register tracks dependencies and evidence; it is not itself approval.

A decision is complete only when it records:
- selected option and rejected alternatives;
- rationale, threat-model impact and known limitations;
- accountable decision owner and required security/operational reviewers;
- implementation owner, if implementation is later authorised;
- approval identity, date and version;
- required tests, operational exercises and evidence location.

Until then, status remains **OPEN**. A proposed value, green CI run, technical feasibility or absence of objection is not approval.

## 2. Decision register

| ID | Decision | Current status | Required accountable approval | Blocking dependencies |
|---|---|---|---|---|
| SSEC-01 | Identity provider and authentication protocol | OPEN — intentionally unselected | Product/architecture owner, security owner | User journeys, data classification, provider capabilities |
| SSEC-02 | Independent security control-plane architecture for key status and restore fencing | OPEN — critical | Security architecture owner and platform operations owner | SSEC-01 deployment context; SR-01 and SR-02 threat model |
| SSEC-03 | Digest-key lifecycle, compromise authority and recovery | OPEN | Security owner / cryptographic key custodian | SSEC-02; key-service capabilities |
| SSEC-04 | Restore epoch consistency, anti-rollback and instance fencing | OPEN | Platform operations owner and security owner | SSEC-02; hosting topology and recovery objectives |
| SSEC-05 | Administrative capability matrix and break-glass | OPEN | Product owner and security owner | Identity model; tenant-admin workflow; immutable identity references |
| SSEC-06 | Provider event trust, local revocation mapping and reconciliation | OPEN | Identity integration owner and security owner | SSEC-01; actual provider protocol and event guarantees |
| SSEC-07 | Idle/absolute lifetime, qualifying activity and write precision | OPEN | Product owner and security owner | Workflow design, risk classification, route inventory |
| SSEC-08 | Session persistence, privilege boundaries and step-up transaction model | OPEN | Data/platform architecture owner and security owner | SSEC-02; SSEC-05; protected-action inventory |
| SSEC-09 | MFA, step-up freshness, privileged roles and protected actions | OPEN | Product owner and security owner | SSEC-01; role inventory; workflow/data classification |
| SSEC-10 | Audit, replay-state, session and backup retention | OPEN | Privacy/legal owner and security owner | Data classification, legal basis, incident-hold requirements |
| SSEC-11 | Operational ownership, alerting, incident response and recovery objectives | OPEN | Platform operations owner and security owner | SSEC-02 through SSEC-10; deployment topology |
| SSEC-12 | Authoritative membership-read consistency and failover routing | OPEN — security-critical | Data/platform architecture owner and security owner | Database topology, HA fencing evidence, membership revocation semantics |


## 3. Critical architecture decision: independent security control plane

SSEC-02 is a dependency for both emergency key invalidation (SR-01) and restore anti-rollback (SR-02). It must be evaluated as a security boundary, not merely a convenient configuration store.

At minimum, compare these patterns:

1. **One independently administered control plane** for key-status state and restore epoch. Evaluate common-mode compromise, consistency, availability, administrative separation, auditability and whether a single service failure blocks all authentication.
2. **Separate authorities** for key status and restore epoch. Evaluate reduced shared blast radius against additional operational complexity, consistency coordination and recovery burden.
3. **Managed key service plus separate strongly consistent state service.** Evaluate whether key version disablement actually provides the required immediate verifier rejection semantics, how state is read, and whether stale caches or regional propagation can accept an invalidated key.
4. **Equivalent fencing protocol.** Consider only if it proves monotonicity, anti-rollback, strong enough read semantics, instance fencing and recoverability under uncertain outcomes.

Required analysis:
- Trust and administrative boundaries must be independent of the session database backup/restore boundary.
- Define read-after-write and failover consistency guarantees, not just a vendor's label such as "strongly consistent".
- Define what every verifier does during authority outage, timeout, stale response, split-brain or ambiguous commit.
- Quantify any cache or propagation window. No unbounded stale acceptance is permitted; any non-zero exposure requires explicit risk acceptance.
- Define recovery from loss of the authority itself, including how its state is backed up without creating a rollback path.
- Test multi-instance and multi-region behaviour, including restarts and instances returning after extended disconnection.
- Evaluate whether key-status and restore-epoch administration can be separated even if they share an underlying provider.

See [independent session security control-plane architecture evaluation](./session-security-control-plane-architecture-evaluation.md) for a structured comparison of four patterns, trust boundaries, verifier sequencing, consistency/cache requirements, failure modes and evidence gates. Its proposed baseline separates cryptographic key custody, authoritative security state and session persistence. See the [session-security control-plane threat model](./session-security-control-plane-threat-model.md) for compromise, rollback, split-brain, uncertain-commit, stale-instance and common-root scenarios with defensive controls and acceptance exercises. Its central anti-rollback question is whether a compromised key ID or pre-recovery session can ever become acceptable again after compromise of an administrator, authority or recovery path. See the [trust-anchor and recovery protocol proposal](./session-security-trust-anchor-recovery-proposal.md) for a witnessed-checkpoint model, commit ordering, uncertain-outcome handling, verifier acceptance rule, primary/witness recovery procedure and 18 proposed acceptance tests. This is one candidate protocol, not a selected architecture; compare it against quorum/consensus alternatives and prove its trust-boundary independence. Its added approval/separation-of-duties proposal distinguishes emergency restrictive actions from trust-expanding or recovery actions and requires the witness to validate approval evidence independently. SSEC-02 remains OPEN; no vendor or architecture is selected by this register.

## 4. Decision-specific questions and evidence

### SSEC-01 — Provider and protocol
Questions: Which supported protocol meets the product's browser, logout, MFA, account recovery and back-channel needs? What are the issuer/subject stability guarantees, token validation rules, event delivery guarantees, rate limits and outage modes?

Evidence: provider capability matrix; threat model; protocol-specific validation plan; test tenant exercise; documented revocation limits. Do not select based only on convenience or an existing developer account.

### SSEC-03 / SSEC-04 — Key and restore controls
Questions: Who can declare a key compromised or advance a recovery epoch? Can the service using a key alter its status? Can restoring any ordinary database backup roll back the authority? What consistency does each authentication decision rely on? What independent trust anchor protects the security-state authority from rollback of its own backup? Can any shared administrator, cloud root or recovery credential defeat the nominal separation?

Evidence: permission model; state-transition tests; fail-closed outage tests; multi-instance invalidation test; controlled restore exercise; uncertain-commit recovery evidence; audited tabletop; control-plane rollback exercise; evidence that stale or disconnected instances cannot authenticate.

### SSEC-05 — Administrative authority
Questions: Which tenant-level actions are available to a tenant administrator? Who may revoke one session family, all sessions for one identity, or disable an identity globally? What approvals, step-up and break-glass controls apply?

Evidence: approved capability matrix; cross-tenant negative tests; idempotency/reconciliation tests; audit review; break-glass exercise.

### SSEC-06 — Provider revocation
Questions: Which provider events are cryptographically authenticated? How are issuer, audience, event identity, ordering and replay handled? What is the actual maximum delay, and what happens when an event is lost?

Evidence: protocol-specific event test vectors; forged/replayed/out-of-order event tests; outage and reconciliation exercise; published product guarantee bounded by provider capability.

### SSEC-07 / SSEC-09 — Session policy
Questions: Are the proposed 30-minute idle and 12-hour absolute limits appropriate after workflow/data classification? Which exact routes count as user-initiated activity? What activity-write throttle is acceptable? Which roles and actions require MFA or step-up, and what freshness window is justified?

Evidence: route/method allowlist; background-traffic exclusion tests; concurrent expiry/logout tests; protected-action matrix; usability and risk review. A client-side interaction flag is never sufficient evidence of qualifying activity.

### SSEC-08 — Store and atomicity
Questions: Which persistence boundary meets availability and recovery requirements? Can step-up consumption and the protected operation share a narrowly scoped transaction coordinator without weakening session/business role separation? If not, what durable action-intent protocol is required?

Evidence: privilege matrix and catalog assertions; negative cross-domain access tests; concurrency/fault-injection tests; uncertain-commit recovery; data-flow and backup review.

### SSEC-12 — Authoritative membership-read consistency

Questions: Does every protected request resolve active membership from an authoritative, sufficiently consistent writer? What is the read linearization point? Can pool routing, DNS, failover, connection reuse, replica lag or caching return a membership or role that has already been revoked? What happens when writer identity or fencing cannot be established?

Evidence: documented production read path; provider/topology fencing guarantees; read-after-write and failover semantics; tests for membership removal and role downgrade immediately followed by authentication; stale-connection and replica-lag tests; authority-outage fail-closed tests. A generic primary-status query alone is not sufficient evidence of unique-writer safety.

### SSEC-10 / SSEC-11 — Retention and operations
Questions: What are the separate retention windows for detailed audit, replay-prevention state, revoked generations, provider-event deduplication and backups? Who is on call for key compromise and restore? What are the recovery objectives, and which objectives may never override fail-closed security gates?

Evidence: approved retention schedule and legal review; deletion/hold tests; runbooks; alert routing; incident and restore exercises; named accountable owners.

## 5. Approval and implementation gates

The following order is recommended; later decisions may be researched in parallel but must not be approved without their dependencies:

1. Complete product workflow and data-classification review.
2. Decide provider/protocol (SSEC-01), without treating that decision as approval of session policy.
3. Decide independent control-plane trust and consistency architecture (SSEC-02).
4. Approve key compromise and restore controls (SSEC-03 and SSEC-04).
5. Approve administrative authority, provider event mapping and session policy (SSEC-05 through SSEC-07 and SSEC-09).
6. Approve persistence/privilege boundaries, step-up atomicity, retention and operational ownership (SSEC-08, SSEC-10 and SSEC-11).
7. Convert accepted requirements into implementation tasks and automated/integration/concurrency/fault-injection tests.
8. Obtain explicit written implementation authorisation, then implement in a non-production environment.
9. Complete independent security review and controlled recovery exercises before any production approval.

No stage is satisfied by this document. All decisions are currently **OPEN**.

## 6. Non-goals and safety boundary

This register does not:
- choose an identity provider, protocol, database, KMS or control-plane vendor;
- approve proposed timeout, MFA, retention or administrative-role values;
- claim that provider revocation is immediate;
- establish production readiness or compliance with an authentication assurance level;
- authorise session schema, migration, implementation, production deployment or customer-data processing.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
