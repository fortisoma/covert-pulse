import test from "node:test";
import assert from "node:assert/strict";
import { createVerifiedPostgresRuntime } from "./postgres-runtime.mjs";

const SAFE_ROLE = {
  role_name: "covert_pulse_runtime",
  can_login: true,
  is_superuser: false,
  bypasses_rls: false,
  can_create_database: false,
  can_create_roles: false,
  can_replicate: false,
  has_any_role_membership: false,
  member_of_identity_lookup_owner: false,
  can_use_public_schema: true,
  can_create_in_public_schema: false,
  can_resolve_membership: true,
  table_privileges_match: true,
  no_elevated_table_privileges: true,
  owns_or_inherits_protected_tables: false
};

function fakePoolClass({ role = SAFE_ROLE, queryError } = {}) {
  const state = { options: null, queries: 0, ended: false };
  class FakePool {
    constructor(options) {
      state.options = options;
    }
    async query() {
      state.queries += 1;
      if (queryError) throw queryError;
      return { rows: role ? [role] : [] };
    }
    async end() {
      state.ended = true;
    }
  }
  return { FakePool, state };
}

const databaseUrl = "postgresql://runtime_user:secret@db.example.test:5432/covert_pulse";

test("creates a pool only after validating a PostgreSQL URL and verifies its runtime role", async () => {
  const { FakePool, state } = fakePoolClass();
  const runtime = await createVerifiedPostgresRuntime({
    databaseUrl,
    PoolClass: FakePool,
    poolOptions: { max: 4 }
  });

  assert.equal(state.queries, 1);
  assert.equal(state.options.connectionString, databaseUrl);
  assert.equal(state.options.max, 4);
  assert.equal(state.options.application_name, "covert-pulse-platform");
  assert.deepEqual(runtime.identity, {
    roleName: "covert_pulse_runtime",
    verified: true
  });
  assert.equal(state.ended, false);

  await runtime.close();
  assert.equal(state.ended, true);
});

test("closes the pool and fails closed when the database role is unsafe", async () => {
  const { FakePool, state } = fakePoolClass({
    role: { ...SAFE_ROLE, bypasses_rls: true }
  });

  await assert.rejects(
    createVerifiedPostgresRuntime({ databaseUrl, PoolClass: FakePool }),
    error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE" &&
      error.status === 503 &&
      error.message === "The PostgreSQL runtime could not be safely initialised."
  );
  assert.equal(state.ended, true);
});

test("closes the pool and does not expose driver errors when role verification fails", async () => {
  const { FakePool, state } = fakePoolClass({
    queryError: new Error("postgres://admin:super-secret@host/database")
  });

  await assert.rejects(
    createVerifiedPostgresRuntime({ databaseUrl, PoolClass: FakePool }),
    error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE" &&
      !error.message.includes("super-secret")
  );
  assert.equal(state.ended, true);
});

test("rejects missing, malformed and non-PostgreSQL database URLs before pool creation", async () => {
  const { FakePool, state } = fakePoolClass();
  for (const invalid of [undefined, "", "not-a-url", "https://db.example.test/app", "postgresql:///"]) {
    await assert.rejects(
      createVerifiedPostgresRuntime({ databaseUrl: invalid, PoolClass: FakePool }),
      /PostgreSQL database URL/
    );
  }
  assert.equal(state.options, null);
});

test("requires a PostgreSQL pool constructor", async () => {
  await assert.rejects(
    createVerifiedPostgresRuntime({ databaseUrl, PoolClass: {} }),
    /Pool constructor/
  );
});


test("fails closed when the runtime role has broader table privileges than the allowlist", async () => {
  const { FakePool, state } = fakePoolClass({
    role: { ...SAFE_ROLE, table_privileges_match: false }
  });

  await assert.rejects(
    createVerifiedPostgresRuntime({ databaseUrl, PoolClass: FakePool }),
    error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE" && error.status === 503
  );
  assert.equal(state.ended, true);
});

test("fails closed when the runtime role can create schema objects or privileged roles", async () => {
  for (const unsafe of [
    { can_create_in_public_schema: true },
    { can_create_roles: true },
    { can_create_database: true },
    { can_replicate: true }
  ]) {
    const { FakePool, state } = fakePoolClass({ role: { ...SAFE_ROLE, ...unsafe } });
    await assert.rejects(
      createVerifiedPostgresRuntime({ databaseUrl, PoolClass: FakePool }),
      error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE"
    );
    assert.equal(state.ended, true);
  }
});


test("fails closed when the runtime role has elevated table privileges or inherited role membership", async () => {
  for (const unsafe of [
    { no_elevated_table_privileges: false },
    { has_any_role_membership: true }
  ]) {
    const { FakePool, state } = fakePoolClass({ role: { ...SAFE_ROLE, ...unsafe } });
    await assert.rejects(
      createVerifiedPostgresRuntime({ databaseUrl, PoolClass: FakePool }),
      error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE"
    );
    assert.equal(state.ended, true);
  }
});
