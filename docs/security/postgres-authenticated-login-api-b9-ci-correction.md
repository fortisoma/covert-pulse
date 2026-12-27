# B9 initial CI failure and test-harness correction

## Status

The first B9 execution on commit `5abf10290fe4ab54f40c95361c97c58e0083bff8` failed on both push and pull-request PostgreSQL jobs. The application pipelines passed, including Chromium, Firefox and WebKit browser checks.

This failure did **not** demonstrate a bypass of the authenticated tenant boundary. It exposed an asymmetric negative-control bug in the shell test harness.

## Observed result

For the first authenticated connection (`b9_tenant_a`):

- Direct table SELECT was denied.
- Attempted assumption of `b9_tenant_b` was denied.
- Direct execution of the internal identity resolver was denied.
- Forged `app.tenant_id` and `app.user_id` values did not change the tenant identity returned through the API.

For the second authenticated connection (`b9_tenant_b`), the same test attempted `SET ROLE b9_tenant_b`. PostgreSQL correctly allowed a role to set its role to its own current authenticated role, so the harness raised its own failure exception.

The test incorrectly used one fixed target role for both connections. It therefore tested cross-tenant role assumption for tenant A, but self-role selection for tenant B.

## Correction

Commit `4b2d36a2d1cc1ff578ef22a10b19ef7fa2512942` corrects the harness:

- Each connection now attempts to assume the *other* tenant's role.
- Each connection forges both custom GUCs to the opposite tenant.
- The role-assumption negative control now tests the same security property symmetrically for both authenticated logins.

No database security assertion was weakened. The corrected test is pending fresh execution on both CI paths.

## Interpretation

The first run contains positive evidence for the tested tenant-A path, but B9 as a whole is **not passed**. The tenant-B role-assumption assertion did not complete, and later PostgreSQL workflow steps were skipped.

Even after a corrected B9 pass, the result would remain limited to the disposable PostgreSQL LOGIN + protected resolver + SECURITY DEFINER read API + forced-RLS composition. It would not establish user attribution, writes, membership revocation, tenant suspension, concurrency ordering, isolation-level safety, pooler compatibility, production credential lifecycle, or fleet-wide revocation.

All roles, passwords, tables and records are disposable CI fixtures. No production provisioning, grants, migrations, deployment or customer-data processing is authorised.
