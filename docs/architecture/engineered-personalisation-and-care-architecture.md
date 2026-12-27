# COVERT PULSE / FORTISOMA Engineered Personalisation & Care Architecture

**Status:** Proposed product/platform architecture; not formally approved or implemented.  
**Strategic principle:** Engineered Personalisation & Care (EPC).  
**Shared infrastructure direction:** PREMA LATTICE, subject to group architecture approval.  
**Platform scope:** COVERT PULSE Opportunity Control, with reusable contracts intended for later portfolio implementations.  
**Implementation authority:** This document does not authorise production customer-data processing, new sensitive-data collection, or deployment.

## 1. Purpose

Engineered Personalisation & Care makes relevance and trust observable properties of the product, not merely a tone of voice or a support promise.

- **Personalisation makes the experience relevant:** adapt workflows, guidance, communications and support to a customer's legitimate context, history, preferences, objectives, behaviour and constraints.
- **Care makes the relationship trustworthy:** recognise needs, honour commitments, respond appropriately, protect customer interests, maintain continuity and carry issues through to resolution.

EPC complements AI Substitution Resistance. Generic AI can reproduce an isolated answer or report; a governed system that maintains customer-authorised context, executes agreed workflows, monitors commitments and demonstrates dependable outcomes is harder to substitute.

## 2. Scope and identity boundaries

The platform must distinguish three different subject types. They must never be collapsed into one generic "customer profile":

1. **Client organisation / contractor account:** the cleaning contractor purchasing or using COVERT PULSE. Organisation-level operating context includes business model, services, team capacity, operating geography, commercial objectives and agreed improvement priorities.
2. **Platform user:** an owner, manager, staff member or authorised contact acting for that contractor. User-level context includes role, permissions, communication preferences, accessibility needs voluntarily supplied for the service, and relevant interaction history.
3. **Contractor's own contact / end-customer:** a person represented in an enquiry, quotation, follow-up or service record. Their information is processed for the contractor's defined service purpose, not repurposed as general platform personalisation data.

Each subject has a distinct identifier, tenant boundary, purpose, access policy, retention rule and correction/deletion path. A platform user must not gain access to another tenant's context by selecting an identifier. An end-customer's information must not become visible to unrelated contractor users or other tenants.

## 3. Personalisation model

The proposed customer-context model covers:

| Dimension | Platform treatment |
|---|---|
| Identity | Resolve the authenticated person and their organisation through verified identity and active membership; never trust browser-supplied identity or role. |
| Context | Maintain relevant business, workflow and service context, with source and last-verified time. |
| History | Use authorised interaction and outcome history; distinguish observed events from inferred summaries. |
| Preferences | Record explicit communication, accessibility and workflow preferences; allow review and change. |
| Objectives | Capture customer-stated goals and agreed success measures, with owner and review date. |
| Constraints | Record operational constraints needed to configure delivery; avoid collecting unrelated or sensitive details. |
| Behaviour | Use product interaction and workflow outcomes only for a stated purpose; distinguish signal from interpretation. |
| Adaptation | Adjust presentation, workflow defaults, reminders and recommendations within policy; explain consequential adaptations and allow correction or override. |

Every context item should carry, as applicable: subject ID, tenant ID, source, purpose, collection basis/consent where required, timestamp, confidence or verification state, sensitivity classification, retention rule and correction history.

### Personalisation safeguards

- Explicit customer preferences take precedence over inferred preferences.
- Inferences are labelled as inferences, carry confidence/expiry and can be corrected; high-impact decisions must not rely solely on inferred traits.
- Do not infer or use sensitive characteristics for targeting or differential treatment.
- Do not use vulnerability, distress or operational pressure to manipulate sales or pricing.
- Personalisation must not silently change contractual terms, permissions, prices, eligibility or security controls.
- The customer can inspect, correct and where applicable remove optional profile information, reset personalisation and opt out of non-essential adaptation.
- Defaults remain useful and accessible when no profile data exists.
- Personalisation is subordinate to tenant isolation, role permissions, purpose limitation, data minimisation and retention policy.

## 4. Care model

Care is implemented as managed commitments and resolution workflows, not as sentiment text.

| Dimension | Observable system behaviour |
|---|---|
| Attentiveness | Recognise stated needs, unresolved issues, missed steps and relevant context. |
| Reliability | Record commitments, owners and due dates; detect and surface missed commitments. |
| Continuity | Preserve authorised interaction history and handover context across sessions and staff changes. |
| Proactivity | Identify preventable workflow failures and upcoming deadlines without generating noisy or manipulative alerts. |
| Responsiveness | Measure elapsed time against approved service expectations and route overdue work. |
| Protection | Enforce permissions, privacy, safe communication, escalation and human approval boundaries. |
| Empathy | Use context-appropriate language and options without pretending the system has feelings or making unsupported assumptions. |
| Follow-through | Track every issue to a defined outcome, customer confirmation where appropriate, or an explicitly documented reason it remains open. |

A care record should be able to represent: issue/request, originating interaction, affected subject, tenant, priority and reason, accountable owner, next action, due time, communication channel, status, escalation path, resolution/outcome, customer confirmation where appropriate and complete audit history.

## 5. Shared capability architecture

The proposed Universal Personalisation & Care Architecture has four cooperating capability layers:

### 5.1 Customer Intelligence

- Subject and organisation identity references.
- Purpose-bound customer context and preferences.
- Interaction and outcome history with provenance.
- Objective, constraint and success-measure records.
- Confidence, freshness and verification metadata.
- Consent, privacy, retention and customer-control enforcement.

### 5.2 Personalisation Engine

- Context interpretation and policy evaluation.
- Preference-aware experience configuration.
- Relevant recommendations with evidence and uncertainty.
- Workflow and communication adaptation.
- Explanation, correction, override and opt-out.
- A safe default experience when context is missing or uncertain.

### 5.3 Care & Customer Success Engine

- Onboarding and adoption milestones.
- Commitment and follow-up tracking.
- Support/request case management.
- Proactive risk and overdue-work detection.
- Assignment, escalation and handover.
- Resolution verification and customer feedback.

### 5.4 Continuous Learning & Improvement

- Feedback capture with purpose and provenance.
- Outcome measurement and quality review.
- Personalisation correction and drift monitoring.
- Service reliability and commitment analysis.
- Controlled experiments with explicit approval where customer experience is affected.
- Versioned policies and auditable changes.

These capabilities should be shared as governed contracts and reusable infrastructure in PREMA LATTICE, not as one monolithic customer database. Each business owns its domain model, customer relationship, product experience and policy configuration. Shared infrastructure provides identity references, consent/purpose enforcement primitives, preference/context contracts, event provenance, workflow orchestration, audit, measurement and customer-control interfaces.

## 6. COVERT PULSE implementation mapping

COVERT PULSE is the first proving ground, but EPC must be introduced incrementally and must not be mistaken for a claim that the capability is already live.

### Initial platform foundation

1. **Contractor account context:** capture only the business information needed to configure Opportunity Control: service types, operating area, team/capacity bands where needed, current workflow priorities, objectives and agreed constraints.
2. **Platform-user preferences:** support explicit role-appropriate communication and notification preferences, with secure access and clear defaults.
3. **Enquiry context:** preserve the enquiry's source, requested service, contact preference, relevant history, assigned owner, status, next action and outcome. Keep the contractor's end-customer record tenant-scoped.
4. **Care commitments:** model follow-up tasks, due dates, ownership, overdue status, handover and completion evidence. Existing follow-up tasks and append-only activity history are foundations, not a complete care engine.
5. **Customer support and onboarding:** add a separate account-level request/onboarding workflow when its scope and operational owner are defined; do not mix platform support cases with contractor sales enquiries.
6. **Adapted experience:** use account objectives and explicit preferences to configure relevant dashboards, workflow defaults, reminders and guidance. Explain why a recommendation or reminder is shown.
7. **Resolution and learning:** capture whether the agreed next step occurred and what outcome followed; use that evidence to improve the workflow without claiming causal impact that has not been established.

### COVERT PULSE boundaries

- The contractor account, its platform users and its end-customer contacts are separate data subjects and data domains.
- Tenant isolation and server/database authority remain mandatory for every EPC capability.
- Do not collect sensitive personal information merely to make an experience feel more personalised.
- Do not allow AI-generated summaries or inferred context to overwrite source records or make unauthorised changes.
- Automated reminders, customer communications, changes to records and consequential recommendations must follow the existing approval and integration policy.
- No external communication should be sent until the relevant channel, consent/purpose, recipient, content and approval requirements are implemented and verified.

## 7. Measurement and evidence

EPC must be measured through behaviour and outcomes, not satisfaction slogans alone. Metrics require defined populations, event semantics, time windows and baselines.

### Personalisation measures

- Explicit preference adherence rate.
- Percentage of active accounts with verified, purpose-appropriate context.
- Recommendation relevance feedback and correction rate.
- Personalisation opt-out and reset rate.
- Stale-context rate.
- Rate of adaptations overridden by users.
- Difference in task completion or workflow usability, measured through controlled and appropriately consented evaluation.

### Care measures

- First meaningful response time.
- Commitment kept rate.
- Overdue follow-up rate.
- Time to resolution by issue class.
- Reopen and repeat-contact rate.
- Handover completeness.
- Unresolved issue age.
- Customer-confirmed resolution rate where applicable.
- Escalation timeliness and missed-escalation rate.

### Guardrails

- Privacy incidents and unauthorised access.
- Incorrect or stale profile data.
- Preference violations.
- Unwanted communications and opt-outs.
- False-positive proactive alerts.
- Unreviewed AI-generated changes.
- Tenant-isolation failures.
- Customer effort required to correct or remove information.

Do not optimise one metric in isolation. For example, faster closure is not success if issues are prematurely marked resolved; more proactive messages are not care if they create noise.

## 8. Governance, privacy and customer control

Before a context field or adaptation is implemented, specify its purpose, necessity, source, lawful basis/consent where applicable, sensitivity, access, retention, sharing, customer visibility and deletion/correction path.

The system should support:
- data minimisation and purpose limitation;
- explicit preference and consent records where required;
- access controls and tenant isolation;
- correction, export and deletion workflows as applicable;
- retention and deletion schedules;
- transparent explanations of consequential adaptations;
- opt-out from non-essential personalisation;
- human review for high-impact or ambiguous decisions;
- audit of access, changes, automated actions and overrides.

Applicable privacy and consumer obligations must be reviewed for the actual service, data and jurisdictions before release. This architecture is not a legal compliance certification.

## 9. Delivery sequence and gates

1. **Approve the principle and boundaries:** agree the group-wide EPC principle, subject taxonomy, privacy safeguards and accountable owners.
2. **Map current capability:** inventory existing account, user, enquiry, activity, task, audit and preference data; identify gaps without duplicating records.
3. **Define shared contracts:** subject/context/preference, purpose/consent, interaction event, commitment, care case, outcome and measurement contracts.
4. **Prove COVERT PULSE foundations:** implement account context and explicit user preferences first; extend existing task/activity foundations into commitment tracking; keep contractor end-customer records separate.
5. **Add care workflows:** onboarding, support, escalation, handover and resolution with accountable operational ownership.
6. **Add bounded personalisation:** preference-aware views, workflow defaults and evidence-backed recommendations with explanation and override.
7. **Verify and measure:** tenant-isolation, permission, privacy, correction/deletion, accessibility, usability, reliability and outcome tests.
8. **Replicate through PREMA LATTICE:** publish versioned reusable contracts and allow each portfolio business to implement its own domain-specific experience.

No sensitive-data expansion, automated consequential decision-making, external communications or production rollout is authorised by this proposal. Each requires its own approved scope, privacy/security review and verification.

## 10. Acceptance criteria

EPC is not considered implemented until evidence demonstrates:

- organisation, platform-user and end-customer subjects remain correctly separated;
- context and preferences are tenant-scoped, purpose-bound, traceable and correctable;
- missing, stale or uncertain context falls back safely;
- explicit preferences override inferred signals;
- users can inspect and control optional personalisation;
- recommendations expose their rationale and uncertainty where material;
- commitments have owners, due dates, status, escalation and auditable outcomes;
- support cases cannot be confused with sales enquiries;
- automated actions respect permissions, consent/purpose, approvals and communication boundaries;
- privacy, retention, deletion/correction and access controls are tested;
- care and personalisation metrics are computed from defined, auditable events;
- business-specific implementations can evolve without compromising shared security or privacy invariants.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
