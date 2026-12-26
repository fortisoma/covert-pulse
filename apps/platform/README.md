# COVERT PULSE Contractor Growth Platform

This repository contains two independently deployable experiences:

- The public COVERT PULSE marketing website remains the existing Vite application at the repository root.
- `apps/platform` contains the authenticated Opportunity Control product, developed independently from the marketing runtime.

## Product journey

Enquiry → Response → Survey (where needed) → Quotation → Follow-up → Outcome.

## Implemented domain foundation

The first platform code is a framework-independent enquiry domain service in `src/domain/enquiries.mjs`. It currently provides:

- Tenant-scoped create, list and read operations through a tenant-bound repository transaction.
- Role-gated read and write operations.
- Validated contact details and required contact method.
- A constrained enquiry status lifecycle.
- Optimistic concurrency through record versions.
- Audit events for creation and status transitions.
- Automated tests for tenant separation, permissions, invalid transitions and stale writes.

## Important implementation boundary

This is a domain layer, **not yet an authenticated or deployable customer application**. There is no production identity provider, database adapter, HTTP API, user interface, or live external integration in this increment.

The service requires a principal created server-side from a verified session and active tenant membership. Never trust a tenant ID, role or user ID supplied by the browser. A production repository must enforce tenant scoping at the database layer and implement atomic transactions for record and audit writes. The included tests use an in-memory fixture only; it is not suitable for real customer data.

## Engineering principles

- Tenant isolation is enforced server-side and in the data layer.
- FORTISOMA internal workspace and customer tenants remain separate.
- Integrations are opt-in, least-privilege, revocable and auditable.
- External communications default to draft and human approval.
- No AI agent can bypass tenant permissions or approval policy.
- A capability is operational only after reproducible tests and deployment verification.

## Run domain tests

From this directory:

```bash
npm test
```
