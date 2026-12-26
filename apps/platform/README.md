# COVERT PULSE Contractor Growth Platform

This repository contains two independently deployable experiences:

- `apps/website` — the public COVERT PULSE marketing website (existing Vite experience; current source remains at repository root during the migration).
- `apps/platform` — the authenticated Opportunity Control product for contractor teams and the FORTISOMA operator workspace.

The platform is being developed as a modular monolith with strict tenant boundaries. The marketing website is not the product application.

## Product journey

Enquiry → Response → Survey (where needed) → Quotation → Follow-up → Outcome.

## Architecture baseline

- [Platform architecture](../../docs/architecture/platform-architecture.md)
- [Integration and data-boundary policy](../../docs/architecture/integration-and-data-boundaries.md)

## Current status

Architecture baseline only. The authenticated application, production database, identity provider and live integrations are not yet implemented or operational. Do not enter real customer data. Provider integrations must not be represented as available until tested end to end.

## Engineering principles

- Tenant isolation is enforced server-side and in the data layer.
- FORTISOMA internal workspace and customer tenants remain separate.
- Integrations are opt-in, least-privilege, revocable and auditable.
- External communications default to draft and human approval.
- No AI agent can bypass tenant permissions or approval policy.
- A capability is operational only after reproducible tests and deployment verification.
