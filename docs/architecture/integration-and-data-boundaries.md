# COVERT PULSE — Integration, authority and data-boundary policy

**Status:** Proposed baseline for engineering review.

## Purpose

COVERT PULSE must create value for both the contractor customer and FORTISOMA without creating a privileged data tunnel between them.

## Workspace separation

| Workspace | Data owner | Intended use | Default visibility |
|---|---|---|---|
| FORTISOMA internal | FORTISOMA | Internal operations, portfolio reporting and approved tool orchestration | FORTISOMA authorised personnel |
| Client tenant A | Client A | Client A's leads, customers, quotes, team and workflows | Client A's authorised members |
| Client tenant B | Client B | Client B's leads, customers, quotes, team and workflows | Client B's authorised members |

No client tenant can access another tenant. Internal FORTISOMA connections cannot be used to read client data unless a specific, documented and authorised service workflow permits it.

## Integration authority matrix

| Action | Default | Enablement condition |
|---|---|---|
| Read connected calendar availability | Off | Tenant connects provider and grants required scope |
| Create calendar event | Draft/approval | Tenant enables action and confirms |
| Read connected mailbox | Off | Explicit connection, narrow scope and defined purpose |
| Draft email response | Allowed only from authorised source context | User requests or workflow policy permits |
| Send email to prospect | Off | Explicit approval or tenant-configured automation with safeguards |
| Import website enquiry | Off until endpoint/provider configured | Verified source, consent/privacy notice and spam controls |
| Read accounting data | Off | Explicit connection and purpose |
| Create invoice or payment | Off | Separate approval and verified provider capability |
| Send data to GENSHI/PREMA | Off until approved | Purpose, data minimisation, tenant context and processing terms |
| Cross-client benchmarking | Off | Aggregated, de-identified, contractually permitted and privacy-reviewed |

## Required connection record

Each integration connection must record:
- tenant/workspace owner;
- provider and connected account identifier;
- authorising user and authorisation timestamp;
- granted scopes and stated purpose;
- encrypted credential reference (never the raw secret);
- connection status and expiry/revocation state;
- last successful sync and last error;
- data categories accessed and retention/deletion behaviour.

## Safe execution lifecycle

1. Identify the tenant and acting user.
2. Authorise the requested action against tenant membership, role, connection and scope.
3. Validate the action payload against a provider-specific schema.
4. Apply policy: read, draft, approval-required or explicitly enabled automation.
5. Execute through the integration gateway with idempotency and rate limits.
6. Store a minimal result and audit event; redact credentials and unnecessary personal data.
7. Surface success/failure and a recovery path to the user.

A language model or MCP agent is not an authority source. It may propose an action but cannot grant itself scopes, tenant access or approval.

## Support access

Support access is denied by default. A grant must identify the tenant, permitted records/actions, reason, requesting operator, approving client authority (where feasible), start/end time and revocation. All access is audited. Emergency access must be exceptional, time-limited and reviewed.

## Initial integration priorities

1. Website enquiry intake into COVERT PULSE.
2. Email connection for response visibility and draft replies.
3. Calendar connection for surveys and follow-up scheduling.
4. Import/export for existing contractor records.
5. FORTISOMA internal operator integrations, isolated from customer workspaces.
6. Accounting, telephony, CRM and job-management connectors only after customer discovery validates demand.

## Acceptance tests

- A user in tenant A cannot read, mutate, search, export or infer tenant B records.
- Revoking an integration prevents further provider access and queues credential deletion.
- A webhook replay does not create duplicate activity or enquiries.
- An expired token transitions to a visible reauthorisation state.
- A provider outage does not lose inbound events; retries are bounded and observable.
- No external write/send occurs without the configured authority.
- Logs and model/tool traces contain no access tokens or unnecessary sensitive customer content.
- FORTISOMA internal dashboards cannot reveal client-level content through aggregate endpoints.
