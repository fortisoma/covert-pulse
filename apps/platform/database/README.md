# Platform database

The PostgreSQL migrations are applied in numeric order: `001_initial_tenant_schema.sql`, `002_follow_up_tasks_and_activity.sql`, then `003_trusted_identity_lookup.sql`, followed by `004_quotes.sql`.

## Runtime contract

- Apply migrations with a dedicated migration identity, never the application runtime identity.
- Application connections must use a non-superuser role with `NOBYPASSRLS`; do not connect as the table owner.
- Verify the production grants explicitly. The migration intentionally does not create roles or grant broad table privileges.
- For every request, derive the user and tenant from a verified server session. The repository rechecks the active membership and compares its database role with the principal role inside the transaction. Never accept either value from request JSON, query parameters or browser state.
- Start a database transaction and set `app.tenant_id` and `app.user_id` transaction-locally using parameterised `set_config(name, value, true)`. Execute all tenant reads/writes inside that transaction. Roll back on any failure.
- Pre-authentication membership resolution uses only `public.resolve_active_tenant_membership(issuer, subject, tenant_id)`. This fixed, read-only `SECURITY DEFINER` function is owned by `covert_pulse_identity_lookup_owner`, a `NOLOGIN`, non-superuser `BYPASSRLS` role with column-level SELECT on only identity, membership and tenant status fields. It has no write privileges and no schema CREATE after function ownership is transferred. PUBLIC execution is revoked. Grant EXECUTE only to the dedicated application runtime role.
- The runtime role itself must remain non-superuser and `NOBYPASSRLS`; it must not be a member of the identity function owner. It must not connect as the function owner or table owner.
- The function matches the verified issuer and subject, requested tenant, active membership and active tenant. It returns only the internal user ID, tenant ID and role. The application must still use the normal tenant transaction, which independently rechecks active membership, tenant status and role before every operation.
- Use a separate internal FORTISOMA service identity and database for platform operator data. Do not reuse a customer tenant context for internal records.

## Schema

The first migration creates tenants, identity-provider subject mappings, memberships, enquiries and append-only audit events. Migration 003 scopes external identity uniqueness to `(auth_issuer, auth_subject)` and adds the restricted pre-authentication membership lookup function. Migration 004 adds tenant-scoped quotations with GBP integer-pence amounts, versioned lifecycle state, expiry/decision timestamps and forced row-level security.

Row-level security is enabled and forced for tenant metadata, identity mappings, tenant memberships, enquiries audit events and quotations. Missing tenant context returns no rows and denies writes. Cross-tenant writes are rejected by policy.

## Verification

`tests/tenant-isolation.sql` is an executable integration test intended for a disposable PostgreSQL database. It verifies read isolation, cross-tenant write rejection, append-only audit behaviour and the restricted identity lookup function, including revoked and cross-tenant membership rejection. Never run it against a database containing customer data.
