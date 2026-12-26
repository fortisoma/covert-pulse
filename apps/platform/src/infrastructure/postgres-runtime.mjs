import { Pool } from "pg";
import { assertPostgresRuntimeRole } from "./authenticated-request-boundary.mjs";

const DEFAULT_POOL_OPTIONS = Object.freeze({
  max: 10,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  application_name: "covert-pulse-platform"
});

function validateDatabaseUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError("A PostgreSQL database URL is required.");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError("The PostgreSQL database URL is invalid.");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !parsed.hostname || !parsed.username || !parsed.pathname || parsed.pathname === "/") {
    throw new TypeError("The database URL must identify a PostgreSQL database and login.");
  }
  return value;
}

/**
 * Creates a dedicated PostgreSQL pool and verifies its connected database
 * identity before returning it to application code.
 *
 * This factory never creates roles or grants privileges. DATABASE_URL must
 * identify the dedicated runtime login, not a migration, owner or lookup
 * function owner. The pool is closed if the least-privilege check fails.
 */
export async function createVerifiedPostgresRuntime({
  databaseUrl,
  PoolClass = Pool,
  poolOptions = {}
} = {}) {
  const connectionString = validateDatabaseUrl(databaseUrl);
  if (typeof PoolClass !== "function") {
    throw new TypeError("A PostgreSQL Pool constructor is required.");
  }

  const pool = new PoolClass({
    ...DEFAULT_POOL_OPTIONS,
    ...poolOptions,
    connectionString
  });

  try {
    const identity = await assertPostgresRuntimeRole({ pool });
    return Object.freeze({
      pool,
      identity,
      async close() {
        await pool.end();
      }
    });
  } catch {
    try {
      await pool.end();
    } catch {
      // Preserve the fail-closed startup error without leaking driver details.
    }
    const error = new Error("The PostgreSQL runtime could not be safely initialised.");
    error.code = "DATABASE_RUNTIME_ROLE_UNSAFE";
    error.status = 503;
    throw error;
  }
}
