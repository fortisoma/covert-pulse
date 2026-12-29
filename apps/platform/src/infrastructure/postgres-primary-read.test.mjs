import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresPrimaryReadBoundary } from "./postgres-primary-read.mjs";

function fakePool({ identity, failCommit = false, failRollback = false } = {}) {
  const calls = [];
  const state = { releases: 0, releaseError: null };
  const client = {
    async query(sql, parameters = []) {
      calls.push({ sql: sql.trim(), parameters });
      if (sql.trim().startsWith("SELECT pg_is_in_recovery()")) {
        return { rows: [identity ?? {
          in_recovery: false,
          database_name: "covert_pulse",
          transaction_read_only: "on"
        }] };
      }
      if (sql.trim() === "COMMIT" && failCommit) {
        const error = new Error("connection lost during read commit");
        error.code = "ECONNRESET";
        throw error;
      }
      if (sql.trim() === "ROLLBACK" && failRollback) {
        throw new Error("rollback acknowledgement lost");
      }
      return { rows: [{ receipt: "receipt-1" }] };
    },
    release(error) {
      state.releases += 1;
      state.releaseError = error ?? null;
    }
  };
  return {
    pool: { async connect() { return client; } },
    calls,
    state
  };
}

test("verifies the connected primary in the same read-only transaction as receipt lookup", async () => {
  const fixture = fakePool();
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  const result = await boundary.withVerifiedPrimaryRead(async reader => {
    return reader.query(
      "SELECT event_id, request_digest FROM lifecycle_command_receipts WHERE tenant_id = $1 AND idempotency_key = $2",
      ["tenant-1", "key-1"]
    );
  });

  assert.deepEqual(result.rows, [{ receipt: "receipt-1" }]);
  assert.deepEqual(fixture.calls.map(call => call.sql), [
    "BEGIN READ ONLY",
    "SELECT pg_is_in_recovery() AS in_recovery, current_database() AS database_name, current_setting('transaction_read_only') AS transaction_read_only",
    "SELECT event_id, request_digest FROM lifecycle_command_receipts WHERE tenant_id = $1 AND idempotency_key = $2",
    "COMMIT"
  ]);
  assert.deepEqual(fixture.calls[2].parameters, ["tenant-1", "key-1"]);
  assert.equal(fixture.state.releases, 1);
  assert.equal(fixture.state.releaseError, null);
});

test("rejects a standby and destroys its connection before any receipt query", async () => {
  const fixture = fakePool({
    identity: {
      in_recovery: true,
      database_name: "covert_pulse",
      transaction_read_only: "on"
    }
  });
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(async () => assert.fail("receipt query must not run")),
    error => error.code === "POSTGRES_PRIMARY_NOT_VERIFIED"
  );
  assert.deepEqual(fixture.calls.map(call => call.sql), [
    "BEGIN READ ONLY",
    "SELECT pg_is_in_recovery() AS in_recovery, current_database() AS database_name, current_setting('transaction_read_only') AS transaction_read_only",
    "ROLLBACK"
  ]);
  assert.ok(fixture.state.releaseError);
});

test("rejects a different database and a connection not in read-only transaction mode", async () => {
  for (const identity of [
    { in_recovery: false, database_name: "other_database", transaction_read_only: "on" },
    { in_recovery: false, database_name: "covert_pulse", transaction_read_only: "off" }
  ]) {
    const fixture = fakePool({ identity });
    const boundary = createPostgresPrimaryReadBoundary({
      pool: fixture.pool,
      expectedDatabase: "covert_pulse"
    });
    await assert.rejects(
      boundary.withVerifiedPrimaryRead(async () => assert.fail("receipt query must not run")),
      error => error.code === "POSTGRES_PRIMARY_NOT_VERIFIED"
    );
    assert.ok(fixture.state.releaseError);
  }
});

test("fails closed when primary identity cannot be read", async () => {
  const fixture = fakePool({ identity: null });
  const originalQuery = fixture.pool.connect;
  fixture.pool.connect = async () => {
    const client = await originalQuery();
    const query = client.query.bind(client);
    client.query = async (sql, parameters) => {
      if (sql.startsWith("SELECT pg_is_in_recovery()")) return { rows: [] };
      return query(sql, parameters);
    };
    return client;
  };
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(async () => assert.fail("receipt query must not run")),
    error => error.code === "POSTGRES_PRIMARY_NOT_VERIFIED"
  );
});

test("does not return a receipt result after an indeterminate read transaction commit", async () => {
  const fixture = fakePool({ failCommit: true });
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(async reader => reader.query("SELECT 1")),
    error => error.code === "POSTGRES_PRIMARY_READ_OUTCOME_UNKNOWN"
  );
  assert.equal(fixture.calls.filter(call => call.sql === "ROLLBACK").length, 0);
  assert.ok(fixture.state.releaseError);
});

test("discards a connection when rollback acknowledgement fails", async () => {
  const fixture = fakePool({
    identity: { in_recovery: true, database_name: "covert_pulse", transaction_read_only: "on" },
    failRollback: true
  });
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(async () => null),
    error => error.code === "POSTGRES_PRIMARY_NOT_VERIFIED"
  );
  assert.ok(fixture.state.releaseError);
});

test("does not expose transaction-control or multi-statement SQL through the read callback", async () => {
  const fixture = fakePool();
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(reader => reader.query("COMMIT")),
    /Only one parameterised SELECT or WITH query/
  );
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(reader => reader.query("SELECT 1; SELECT 2")),
    /Only one parameterised SELECT or WITH query/
  );
  assert.equal(fixture.calls.filter(call => call.sql === "COMMIT").length, 0);
  assert.equal(fixture.calls.filter(call => call.sql === "SELECT 1; SELECT 2").length, 0);
});

test("requires an expected database and trusted callback", async () => {
  const fixture = fakePool();
  assert.throws(
    () => createPostgresPrimaryReadBoundary({ pool: fixture.pool }),
    /expectedDatabase/
  );
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await assert.rejects(
    boundary.withVerifiedPrimaryRead(null),
    /trusted primary-read callback/
  );
});


test("closes a retained reader after the callback and prevents use after pool release", async () => {
  const fixture = fakePool();
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  let retainedReader;
  await boundary.withVerifiedPrimaryRead(async reader => {
    retainedReader = reader;
    await reader.query("SELECT 1");
  });

  const queryCountAfterCommit = fixture.calls.length;
  await assert.rejects(
    retainedReader.query("SELECT 2"),
    error => error.code === "POSTGRES_PRIMARY_READ_SCOPE_CLOSED"
  );
  assert.equal(fixture.calls.length, queryCountAfterCommit);
  assert.equal(fixture.calls.at(-1).sql, "COMMIT");
  assert.equal(fixture.state.releases, 1);
});

test("waits for an accidentally unawaited callback query before committing", async () => {
  const fixture = fakePool();
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });
  await boundary.withVerifiedPrimaryRead(reader => {
    void reader.query("SELECT 1");
  });

  const sql = fixture.calls.map(call => call.sql);
  assert.deepEqual(sql.slice(-2), ["SELECT 1", "COMMIT"]);
  assert.equal(fixture.state.releases, 1);
});


test("propagates a failed unawaited query that settles before the callback returns", async () => {
  const fixture = fakePool();
  const originalConnect = fixture.pool.connect;
  let querySettled = false;
  fixture.pool.connect = async () => {
    const client = await originalConnect();
    const originalQuery = client.query.bind(client);
    client.query = async (sql, parameters = []) => {
      if (sql.trim() === "SELECT 1") {
        await new Promise(resolve => setTimeout(resolve, 0));
        querySettled = true;
        const error = new Error("primary read connection failed");
        error.code = "ECONNRESET";
        throw error;
      }
      return originalQuery(sql, parameters);
    };
    return client;
  };
  const boundary = createPostgresPrimaryReadBoundary({
    pool: fixture.pool,
    expectedDatabase: "covert_pulse"
  });

  await assert.rejects(
    boundary.withVerifiedPrimaryRead(async reader => {
      void reader.query("SELECT 1");
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(querySettled, true, "the unawaited query must reject before the callback returns");
    }),
    error => error.code === "ECONNRESET"
  );

  const sql = fixture.calls.map(call => call.sql);
  assert.equal(sql.includes("COMMIT"), false);
  assert.equal(sql.at(-1), "ROLLBACK");
  assert.ok(fixture.state.releaseError);
});
