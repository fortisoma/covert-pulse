# PostgreSQL mandatory database API boundary — B8 evidence

**Status:** Disposable CI prototype passed; identity-authenticity negative control reproduced. Not a production security approval.

**Tested head:** `77ffacf43e4de1bbaf11934d0ca8ab047641e8dc`  
**Push workflow:** [52159479559](https://github.com/fortisoma/covert-pulse/actions/runs/52159479559)  
**Pull-request workflow:** [52159484405](https://github.com/fortisoma/covert-pulse/actions/runs/52159484405)  
**Push PostgreSQL job:** `161288881024` — completed successfully.  
**Pull-request PostgreSQL job:** `161288909292` — completed successfully.  
**Push build-and-test job:** `161288880720` — completed successfully, including browser checks.  
**Pull-request build-and-test job:** `161288908955` — application tests, typecheck, lint and builds passed; browser checks were still running at the time this record was written.

## Scope

B8 ran against a disposable PostgreSQL 16 CI service using synthetic tenants, users, enquiries and non-login roles. It did not connect to production infrastructure or process customer data. The experiment is implemented in `apps/platform/database/tests/mandatory-database-api-boundary-prototype.sql` and invoked by the PostgreSQL workflow.

The runtime role was deliberately non-owner, non-superuser and NOBYPASSRLS. It received EXECUTE on one narrowly scoped SECURITY DEFINER read function and no direct table privileges for the protected fixture.

## Observed results

1. Direct SELECT, UPDATE, DELETE and TRUNCATE attempts against the protected table were denied.
2. The specifically granted database function successfully returned the caller's own tenant fixture.
3. The negative control then changed both caller-settable `app.tenant_id` and `app.user_id` values to another valid tenant/user pair. The function returned the other tenant's fixture.

The first two results demonstrate that a narrow database API can remove direct table SQL access for the tested runtime role. The third result demonstrates that a stored-procedure boundary does not authenticate caller-supplied identity context. **The paired-GUC result is an expected vulnerability reproduction, not a security pass.**

## Limits

B8 is a read-only, single-function prototype. It does not prove the safety of write functions, membership revocation, tenant suspension, privileged SECURITY DEFINER ownership, dynamic SQL, views, triggers, partitions, background workers, or every database path. It does not solve identity provenance, revocation freshness, stale transaction snapshots, fleet-wide session revocation, pooler behaviour or least-privilege administrative termination.

The B8 fixture initially collided with existing test fixture identifiers during cleanup. The identifiers were moved into a dedicated namespace; the corrected exact-head runs above completed the entire PostgreSQL job successfully. The earlier failure was a disposable test-fixture cleanup issue, not a production-data event.

## Architecture interpretation

Candidate D (narrow database API) has bounded experimental support as a way to reduce direct SQL exposure. It is not an identity-authenticity mechanism by itself. It may be useful in combination with a separately authenticated principal mechanism, but no combination is selected.

Next proof work should extend the API prototype to carefully scoped write and authority-changing functions, with explicit positive and negative controls, then test transaction isolation and revocation ordering. Do not treat this as approval to provision production roles, change grants, migrate data, connect credentials, deploy, or process customer data.

No provider, production role topology, key, credential manager, migration, deployment or customer-data permission is authorised by this evidence.
