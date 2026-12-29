# COVERT PULSE session security policy decision record

**Status:** Draft for review; proposed defaults are not approved policy.
**Decision scope:** Session security policy for the Contractor Growth Platform.
**Related contract:** [Session lifecycle contract](./session-lifecycle-contract.md).
**Identity provider/protocol:** Deliberately undecided.
**Implementation status:** Not implemented. No session store, session issuance or authenticated customer route is authorised by this record.

## 1. Decision purpose

Turn the unresolved policy areas in the session lifecycle contract into explicit recommendations, alternatives and acceptance criteria. This record is provider-neutral. It does not select an identity provider, claim a NIST Authentication Assurance Level (AAL), or authorise production use.

The recommendations below are a conservative starting point for a multi-tenant contractor operations application. They must be reviewed against the eventual data classification, user workflow, provider capabilities, threat model and operational requirements before approval.

## 2. Proposed policy decisions

### 2.1 Session lifetime

**Proposed default for initial launch:**
- Idle timeout: **30 minutes** without qualifying user activity.
- Absolute session lifetime: **12 hours** from initial authentication for that session. A step-up used to authorise an action does **not** reset the absolute lifetime. Only a separately defined full reauthentication that deliberately establishes a new session may start a new absolute lifetime.
- A session must end when either limit is reached.
- The browser may warn users shortly before expiry, but only the server decides whether a session remains valid.
- Background polling, open tabs, automated refreshes and non-user-initiated requests must not count as qualifying activity.

**Rationale:** OWASP describes 15–30 minutes as a common idle-timeout range for lower-risk applications and stresses server-side enforcement of both idle and absolute expiry. NIST SP 800-63B-4 requires overall and inactivity timeouts and sets upper bounds according to AAL; at AAL2, its recommended maxima are 24 hours overall and one hour inactivity. These are reference points, not a claim that this application has been assessed as AAL2. The proposed 30-minute/12-hour defaults are deliberately shorter.

**Decision required:** Approve, amend or reject both values after the first workflow and data-classification review. Higher-risk administrative or financial actions should use step-up authentication rather than relying on a longer session.

### 2.2 Reauthentication and step-up

**Proposed policy:**
- Require MFA for privileged platform roles and any account with authority to manage users, memberships, billing, security settings or exports.
- Require recent step-up authentication before changing authentication factors, changing recovery channels, viewing or exporting sensitive records at scale, changing tenant ownership/administrators, or performing other explicitly classified high-impact actions.
- A successful step-up must be bound to the current user and session, have a short server-enforced freshness window, and be recorded as an authentication event. It authorises only the scoped action(s) for which it was requested; it does not silently renew the session or reset idle/absolute expiry.
- Do not assume that a provider's existing browser session or an access token proves the user is currently present.
- Prefer phishing-resistant authentication where the selected provider and user environment support it; retain a reviewed recovery path that does not silently bypass the assurance requirement.

**Decision required:** Finalise the privileged-role list, protected-action matrix, freshness windows and recovery assurance after the provider/protocol ADR. Do not describe the service as AAL2/AAL3 compliant without a formal assessment.

### 2.3 Renewal and credential rotation

**Proposed policy:**
- Rotate the opaque application session credential after successful authentication and after security events that materially change session risk.
- Do not rotate on every request.
- Do not let routine renewal extend the absolute lifetime.
- If periodic rotation is adopted, begin with a proposed **4-hour renewal threshold**, subject to a measured user-experience and concurrency review.
- Rotation must be a single atomic generation transition. Only one concurrent rotation may win.
- The replacement cookie is issued only after the new generation is durably committed.
- A superseded token must never be accepted as a fallback credential.

**Race handling:** A request arriving with a superseded token is not silently mapped to the replacement token. Treat confirmed reuse as a replay signal. Revoke the affected session family and require fresh authentication, unless a narrowly bounded overlap protocol is separately designed, justified and tested. Do not add an overlap window merely to mask implementation races.

**Decision required:** Decide whether the first release needs periodic renewal at all. A strict 12-hour absolute lifetime may make scheduled in-session rotation unnecessary for the initial release.

### 2.4 Revocation and provider guarantees

**Proposed policy:**
- Local application revocation is authoritative for COVERT PULSE sessions and must work independently of provider logout redirects.
- Support current-session, session-family, all-sessions-for-identity and administrative/security revocation.
- Revoke relevant local sessions after password or MFA changes, account recovery, suspected compromise, account disablement, and security-admin action.
- Tenant membership removal or role downgrade must take effect on the next protected request through the existing database membership checks; it must not wait for session expiry.
- Record the actual provider revocation guarantees in the provider ADR: synchronous introspection, signed back-channel logout, event delivery latency, token lifetime, retry/reconciliation and failure modes.
- Never claim immediate provider-side revocation when only delayed events or bounded token lifetimes are available.

**Decision required:** Provider-specific behaviour remains open until an identity provider and protocol are selected.

### 2.5 Session store and cryptographic key management

**Proposed policy:**
- Keep session storage in a dedicated schema or equivalently isolated persistence boundary, separate from customer business tables.
- Use a dedicated database role with only the minimum session-store privileges. Do not reuse the general application role unless a separate security review proves isolation is adequate.
- Persist only a keyed digest of the random session secret; never persist the raw token.
- Use a versioned, strictly parsed token envelope with a non-secret key identifier. Unknown or retired key identifiers fail closed; do not trial every historical key.
- Keep digest keys in a managed secret/key service outside the database and source control. Define rotation, overlap, retirement and emergency-compromise procedures before deployment.
- Use at least 256 bits of cryptographic entropy for the random secret.
- Protect database backups and storage using the hosting platform's encryption controls. Decide whether application-level encryption is also needed after the data-flow and threat-model review.
- Restrict access to session metadata; never expose raw token material or token digests in logs, traces, analytics or support tooling.

**Decision required:** Select the store technology, schema owner, grants, encryption boundary, key service, key rotation process, backup access and disaster-recovery procedure in a separate implementation design.

### 2.6 Audit, retention and privacy

**Proposed policy:**
- Audit issuance, successful rotation, logout, revocation, replay detection, recovery and administrative intervention.
- Store event time, event type, actor reference, target session/family reference, reason category, outcome and a non-secret correlation identifier.
- Do not store raw credentials, token digests, authentication secrets or unnecessary provider assertions.
- Keep operational security events distinct from customer business audit events.
- Establish a documented retention schedule based on incident response, legal obligations, data minimisation and storage risk.
- Proposed starting point for review: retain detailed session lifecycle audit events for **90 days**, then delete or aggregate unless a documented incident/legal hold applies. This is a proposal, not a statutory requirement or approved retention period.
- Replay-prevention state (for example, revoked session-family identifiers and consumed token generations) has a distinct security purpose from detailed audit history. Its expiry must be derived from the maximum credential validity and replay threat model; it must not be deleted merely because the proposed 90-day detailed-audit period elapsed. Define a bounded, testable replay-state retention rule in the store design, and ensure deletion cannot make a still-valid or replayed credential acceptable.

**Decision required:** Confirm retention periods and legal basis with the privacy/legal review before collecting production identity data.

### 2.7 Recovery and administrative control

**Proposed policy:**
- Account recovery must not be weaker than the authentication assurance it replaces.
- Recovery-channel changes require reauthentication or an independently verified recovery process and generate security notifications.
- Provide an authorised security-administrator capability to revoke sessions for a user or tenant, with reason capture, least privilege, audit and review.
- Administrative revocation must not require access to raw session credentials.
- Logout clears the browser cookie and revokes server-side state. If the store is unavailable, clear the local cookie but report that server-side revocation could not be confirmed; never claim success.
- Browser closure is not a logout mechanism. Server-side timeouts remain mandatory.

**Decision required:** Define support verification, account recovery evidence, administrator roles, dual-control requirements for exceptional recovery and incident escalation.

## 3. Proposed decision matrix

| Area | Proposed baseline | Approval state |
|---|---|---|
| Idle timeout | 30 minutes | Open |
| Absolute lifetime | 12 hours | Open |
| Privileged MFA | Required | Open |
| Step-up | Required for protected high-impact actions | Open |
| Periodic rotation | Not required for first release unless justified; 4-hour threshold only as a later option | Open |
| Replay response | Revoke affected session family; require fresh authentication | Open |
| Local revocation | Authoritative and independent of provider redirect | Open |
| Store isolation | Dedicated schema/boundary and least-privilege role | Open |
| Token persistence | Keyed digest only; raw token never persisted | Contract requirement |
| Key management | Managed external key service; versioned key IDs; planned and emergency rotation | Open |
| Detailed audit retention | 90-day proposal | Open |
| Recovery | Assurance-preserving, audited recovery | Open |

## 4. Required acceptance tests

Before session implementation can be accepted, automated and integration tests must prove:

1. Idle expiry and absolute expiry are independently enforced using server time; step-up does not reset either timeout, and only the explicitly defined full reauthentication flow may establish a new session lifetime.
2. Background polling and non-user activity do not keep a session alive.
3. Activity cannot revive an expired, revoked or superseded session, race past logout/rotation, or extend absolute expiry.
4. Step-up freshness is checked server-side for each protected action and cannot be replayed across users or sessions.
5. Concurrent rotation has one winner; uncertain commits do not issue a replacement cookie.
6. Superseded-token replay triggers the approved family response and cannot restore access.
7. Local revocation works even when provider logout is unavailable.
8. Provider revocation delay and failure are represented accurately and fail safely.
9. Session-store credentials cannot read or modify customer business tables; the normal application role cannot bypass session-store controls.
10. Raw tokens, digests, provider secrets and recovery secrets never appear in logs, traces, errors or audit records.
11. Key rotation, unknown key IDs, retired keys and emergency key compromise follow the approved fail-closed procedure.
12. Recovery, administrator revocation and all-session logout are authenticated, authorised, audited and tested.
13. Retention/deletion jobs keep replay-prevention state for the full approved replay-risk window, independently of detailed audit retention, and do not remove records needed to prevent replay or satisfy an active incident hold.
14. Existing tenant membership and database-authoritative role checks remain mandatory on every protected request.
15. Full CI, PostgreSQL isolation tests and independent security review pass before any production enablement.

## 5. Explicitly out of scope / unresolved

This record does not decide:
- Identity provider or authentication protocol.
- Whether the product targets a particular NIST AAL or compliance regime.
- Provider-specific logout, introspection or back-channel event semantics.
- Session-store vendor, schema, deployment, encryption implementation or key-management vendor.
- Exact privileged-role and protected-action inventory.
- Legal retention obligations or final audit retention period.
- Production rollout, customer-data processing or operational approval.

## 6. Approval record

No policy decisions in this draft are approved. Each open item requires explicit review and approval by the appropriate product/security authority. After approval, update this record with approver, date, rationale and version; only then may implementation work begin against the approved decisions.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.

## References

- OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- NIST SP 800-63B-4, Session Management: https://pages.nist.gov/800-63-4/sp800-63b/session/
- NIST SP 800-63B-4, Digital Identity Guidelines: https://pages.nist.gov/800-63-4/sp800-63b.html
- OWASP Web Security Testing Guide, Session Timeout: https://owasp.org/www-project-web-security-testing-guide/latest/4-Web_Application_Security_Testing/06-Session_Management/07-Session_Timeout
