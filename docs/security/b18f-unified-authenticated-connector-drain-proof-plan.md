# B18f — unified authenticated connector-drain authority proof plan

**Status:** proposed next disposable proof; not implemented, not verified, and not production-authorised.  
**Baseline:** B18b, B18d and B18e each pass on branch head `ca73836c964a8e3e55fea0cfe7fa19f4ac8fcac6`.  
**Purpose:** close the composition gap between the individually tested ingress, authenticated acknowledgement and inventory-freeze mechanisms.

## 1. Review finding

The current B18 evidence is complementary, but it is not yet one integrated authority protocol:

- **B18b** tests a cooperative synthetic connector, a local file-backed ingress barrier, a NOLOGIN fence and instance-wide empty-backend observations. Its connector inventory and fleet aggregation are fixture-level.
- **B18d** tests PostgreSQL `session_user`-derived connector identity, generation-bound acknowledgements and an independently authenticated finaliser. Its finaliser locks the instance row but does not acquire the B18e advisory lock.
- **B18e** tests registration/finalisation serialisation with a shared transaction-scoped advisory lock and an append-only inventory. Its registration is a test-admin direct insert, its finaliser is an ordinary fixture function, and neither is composed with B18d's authenticated connector and operator roles.

Therefore, the current passing tests do **not** establish that authenticated registration, authenticated acknowledgement and finalisation share one protected lock/state-transition boundary. A future implementation must not claim that they do.

## 2. B18f objective

Build one disposable PostgreSQL 16 harness in which all connector inventory changes, connector acknowledgements and instance finalisation use the same instance-and-generation authority protocol.

The proof must demonstrate this invariant:

> For one instance and drain generation, no authorised registration or acknowledgement can race past the finaliser's inventory and coverage decision; terminal state and its stable receipt are monotonic and retry-stable.

B18f remains a synthetic proof. It must not modify the application schema, production roles, credentials, pools, ingress, deployment or customer data.

## 3. Required authority model

Use distinct disposable PostgreSQL LOGIN identities for:

1. **Connector A/B/C** — can execute only the acknowledgement function. Connector identity is derived from `session_user`; no caller-supplied connector ID is accepted.
2. **Registry registrar** — can execute only the registration function. It cannot directly read or mutate registry/catalog tables, acknowledgements, drain state or finalisation.
3. **Drain operator** — can execute only the finalisation function. It cannot register connectors or acknowledge on their behalf.
4. **Unregistered connector** — has function execution for negative testing but no catalog mapping.
5. **NOLOGIN function owner(s)** — narrowly granted table access, no LOGIN, no CREATEROLE, no SUPERUSER, no BYPASSRLS, and no inherited signal/statistics capabilities unless a separately documented proof requires them.
6. **Disposable test administrator** — provisions and tears down the fixture only; it is not used for the tested API calls.

Provision a protected connector catalog mapping connector ID, authenticated login role and instance. Catalog provisioning is a separate high-trust bootstrap boundary; the registrar must not be able to create or alter those mappings.

## 4. One shared serialisation protocol

Every authorised registration, acknowledgement and finalisation function must acquire the same transaction-scoped advisory lock derived from the instance identity and drain generation **before** reading or changing drain state or connector inventory. The functions must then lock/read the instance row and validate the exact generation and allowed state.

The proof must make clear that advisory-lock collisions may cause extra serialisation but cannot permit bypass. All keys must be derived server-side from canonical stored instance identity and generation, never accepted as caller-selected lock keys.

The registration API may activate only a connector already present in the protected catalog for that instance. The inventory is append-only for a generation; UPDATE and DELETE are denied. New registration is accepted only while that exact generation is `draining`.

The acknowledgement API resolves the connector through `session_user`, verifies its catalog and active inventory mapping, checks exact instance/generation and `draining` state, and writes one stable acknowledgement receipt. Exact retries return the original receipt; stale, unregistered, disabled and post-terminal requests fail closed.

The finalisation API authenticates the operator through `session_user`, acquires the same lock, validates the generation, and checks that every expected registered connector has acknowledged for that exact instance and generation. It must not accept a caller-supplied count, connector list or acknowledgement claim. On complete coverage it transitions once to `stable_drained` and returns a stable receipt; exact retries return that receipt.

## 5. Mandatory concurrency and negative tests

- **Registration wins lock first:** hold a registration transaction open after it has inserted a newly catalogued connector; start finalisation; prove finalisation waits, then observes the new connector and refuses incomplete coverage.
- **Acknowledgement then finalisation:** the newly registered connector acknowledges through its own LOGIN; finalisation succeeds only after all expected connectors have acknowledged.
- **Finalisation wins lock first:** start finalisation with complete inventory and acknowledgements; concurrently attempt a late registration and acknowledgement; prove the terminal transition serialises first and both later operations reject.
- Unregistered LOGIN cannot acknowledge.
- Connector A cannot acknowledge for connector B.
- Registrar cannot impersonate a connector or directly mutate catalog, inventory, acknowledgement or drain tables.
- Connector cannot directly mutate acknowledgement, registry or drain tables.
- Operator cannot register or acknowledge; connector and registrar cannot finalise.
- Stale generation, wrong instance, disabled catalog mapping, expired/closed state and altered idempotency payload reject.
- Exact registration, acknowledgement and finalisation retries return original receipts; altered reuse is rejected.
- UPDATE/DELETE/truncate paths and direct table DML are denied to all runtime identities.
- Failed API operation leaves no partial receipt, inventory mutation or state transition.
- Verify function ownership, SECURITY DEFINER search_path, PUBLIC grants, role memberships, column/table privileges and default privileges.
- Include a negative control showing that a superuser/table owner can bypass fixture controls, and state explicitly that this remains outside the runtime threat boundary.

## 6. Explicit non-goals and evidence limits

B18f must not be described as proof of real connector quiescence, a real external ingress barrier, pooler/proxy identity, distributed/fleet coordination, failover/replica coverage, vendor or cloud control-plane inventory, credential rotation, or production stable drain. It does not establish completeness of the protected catalog; that requires an independently governed provisioning/discovery authority and reconciliation protocol.

A successful B18f run proves only the tested direct PostgreSQL identities and transaction interleavings in the disposable PostgreSQL 16 fixture. It is not an independent security audit or production readiness approval.

## 7. Subsequent gates after B18f

1. Design and separately verify protected connector-catalog provisioning and completeness/reconciliation.
2. Bind the ingress barrier and actual COVERT PULSE pool/worker lifecycle to authenticated connector identities.
3. Design fleet coordinator semantics across independently identified PostgreSQL instances, including unreachable instances, failover and partial outcomes.
4. Integrate runtime-principal revocation with the existing approval, login-fence, discovery and backend-incarnation controls without conflating human session revocation with database runtime-principal revocation.
5. Obtain architecture/security approval before any production implementation, role changes, secret rotation, migrations or deployment.

**Approval boundary:** this document authorises only the design of a disposable proof. It grants no production implementation or operational authority.
