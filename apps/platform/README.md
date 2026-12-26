# COVERT PULSE Contractor Growth Platform

This repository contains two independently deployable experiences:

- The public COVERT PULSE marketing website remains the existing Vite application at the repository root.
- `apps/platform` contains the authenticated Opportunity Control product, developed independently from the marketing runtime.

## Product journey

Enquiry → Response → Survey (where needed) → Quotation → Follow-up → Outcome.

## Implemented domain foundation

The platform now has an independently buildable Next.js 16.4.6 application using the current PREMA engineering runtime baseline (React 19.3.1), with its own app shell and non-sensitive `/api/health` endpoint. The first business capability is a framework-independent enquiry domain service in `src/domain/enquiries.mjs`. It currently provides:

- Tenant-scoped create, list and read operations through a tenant-bound repository transaction.
- Role-gated read and write operations.
- Validated contact details and required contact method.
- A constrained enquiry status lifecycle.
- Optimistic concurrency through record versions.
- Audit events for creation and status transitions.
- Tenant-scoped follow-up tasks with an assignee, due date, pending/completed state and optimistic completion.
- An enquiry-linked activity timeline with actor identity, event timestamp and structured metadata.
- Atomic task, activity and audit writes inside the same tenant transaction; activity history is append-only.
- PostgreSQL migrations add forced RLS and tenant-consistent foreign keys for tasks and activities, then add issuer-scoped identity mapping and a read-only pre-authentication membership lookup. CI applies all three migrations and tests cross-tenant, mismatched-identity and revoked-membership access.
- A PostgreSQL repository adapter that sets transaction-local tenant/user context, rechecks active membership and database-authoritative role, and commits or rolls back atomically.
- A PostgreSQL membership-directory adapter that calls a narrowly scoped pre-authentication lookup function with parameterised issuer, subject and tenant values.
- A PostgreSQL schema with forced row-level security for tenant, identity, membership, enquiry and audit records.
- Automated tests for tenant separation, permissions, invalid transitions, stale writes and transaction handling.

## Important implementation boundary

This is a domain layer, **not yet an authenticated or deployable customer application**. There is no production identity provider, database adapter, HTTP API, user interface, or live external integration in this increment.

The service requires a principal created server-side from a verified session and active tenant membership. Never trust a tenant ID, role or user ID supplied by the browser. Task assignment is deliberately limited to the active member creating the task until a permission-aware tenant membership directory and assignee-selection flow exist. The PostgreSQL repository enforces tenant scoping in SQL and commits task, activity and audit writes atomically. The domain tests use an in-memory fixture and a mocked PostgreSQL client. The CI workflow additionally runs both SQL migrations and tenant-isolation checks against a disposable PostgreSQL 16 service. No production database is provisioned or connected, no identity provider is configured, and no authenticated HTTP API, customer workspace UI or live external integration is enabled.

## Engineering principles

- Tenant isolation is enforced server-side and in the data layer.
- FORTISOMA internal workspace and customer tenants remain separate.
- Integrations are opt-in, least-privilege, revocable and auditable.
- External communications default to draft and human approval.
- No AI agent can bypass tenant permissions or approval policy.
- A capability is operational only after reproducible tests and deployment verification.

## Run domain tests

From this directory, install dependencies and run the application shell:

```bash
npm install
npm run dev
```

The app shell is intentionally not an authenticated workspace. It explains that customer access is disabled until identity and tenant provisioning are implemented. The health endpoint reports application availability only; it exposes no tenant or customer data.

Run the domain and repository tests from this directory:

```bash
npm test
npm run typecheck
npm run lint
npm run build
```


## Provider-neutral identity boundary (implemented foundation)

`src/infrastructure/tenant-principal.mjs` defines the boundary between a provider-specific verified-session adapter and the platform's internal tenant principal. It does not implement login, cookies, OAuth, magic links or a session store.

The resolver:
- Accepts an opaque session token supplied by trusted server-side request handling, never browser claims or a browser-created principal.
- Delegates cryptographic/session verification to an injected adapter. That adapter must validate signature, issuer, audience, expiry and revocation/session state before returning issuer, subject and expiry.
- Treats a requested tenant UUID only as a workspace-selection hint.
- Resolves the verified external issuer/subject pair against an active-membership directory; internal user ID, tenant ID and role come only from that directory.
- Rejects expired/incomplete claims, missing membership, mismatched tenant responses, malformed internal IDs and unknown roles.
- Returns a frozen principal marked in-process by the resolver. The PostgreSQL repository still independently rechecks active membership, tenant status and database-authoritative role inside each transaction.

The PostgreSQL membership-directory adapter and restricted SQL lookup function are implemented as foundations. The production session verifier, trusted cookie/session transport, HTTP route integration, CSRF protections, runtime database grants/configuration and provider selection remain unimplemented. The resolver's tests use deterministic fakes and prove the contract, not an end-to-end authentication flow. No customer data may be accepted on this basis alone.
