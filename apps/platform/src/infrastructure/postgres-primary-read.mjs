/**
 * Runs a trusted internal read callback on a connection that is verified as
 * currently attached to a writable PostgreSQL primary.
 *
 * This checks the connected server inside the same read-only transaction as
 * the callback. It does not replace HA fencing, quorum, split-brain prevention
 * or an independently controlled topology/witness.
 */
function requiredText(value, field) {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value) {
    throw new TypeError(field + " must be a non-empty, trimmed string.");
  }
  return value;
}

function validateReadQuery(sql, parameters) {
  if (typeof sql !== "string" || !sql.trim() ||
      !/^(SELECT|WITH)\b/i.test(sql.trim()) ||
      sql.includes(";") || !Array.isArray(parameters)) {
    throw new TypeError("Only one parameterised SELECT or WITH query is allowed in a primary-read transaction.");
  }
}

function isPostgresServerError(error) {
  return typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) &&
    typeof error?.severity === "string" &&
    ["ERROR", "FATAL", "PANIC"].includes(error.severity);
}

function makeError(code, message, status = 503) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

export function createPostgresPrimaryReadBoundary({ pool, expectedDatabase } = {}) {
  if (typeof pool?.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with connect() is required.");
  }
  const database = requiredText(expectedDatabase, "expectedDatabase");

  return Object.freeze({
    async withVerifiedPrimaryRead(work) {
      if (typeof work !== "function") {
        throw new TypeError("A trusted primary-read callback is required.");
      }

      const client = await pool.connect();
      let transactionOpen = false;
      let commitAttempted = false;
      let discardError = null;
      try {
        try {
          await client.query("BEGIN READ ONLY");
          transactionOpen = true;
        } catch (error) {
          if (!isPostgresServerError(error)) discardError = error instanceof Error ? error : new Error("PostgreSQL read transaction could not be started.");
          throw error;
        }

        let identity;
        try {
          identity = await client.query(
            "SELECT pg_is_in_recovery() AS in_recovery, current_database() AS database_name, current_setting('transaction_read_only') AS transaction_read_only"
          );
        } catch (error) {
          if (!isPostgresServerError(error)) discardError = error instanceof Error ? error : new Error("PostgreSQL primary identity could not be read.");
          throw error;
        }
        const row = identity?.rows?.[0];
        if (!row || row.in_recovery !== false || row.database_name !== database ||
            row.transaction_read_only !== "on") {
          throw makeError(
            "POSTGRES_PRIMARY_NOT_VERIFIED",
            "The connected PostgreSQL server is not verified as the expected primary database."
          );
        }

        // The callback is trusted server-side code. Its SQL executes on the
        // same connection and transaction as the primary identity check.
        // Close the reader when the callback settles so a retained facade
        // cannot issue SQL after this connection has been returned to the pool.
        let callbackActive = true;
        // Keep every operation started by the callback until the callback has
        // settled. Removing a rejected, unawaited query as soon as it settles
        // would otherwise let the transaction commit without observing failure.
        const pendingQueries = [];
        const reader = Object.freeze({
          query(sql, parameters = []) {
            if (!callbackActive) {
              return Promise.reject(makeError(
                "POSTGRES_PRIMARY_READ_SCOPE_CLOSED",
                "The primary-read callback has completed; its reader is no longer usable."
              ));
            }
            validateReadQuery(sql, parameters);
            const operation = (async () => {
              try {
                return await client.query(sql, parameters);
              } catch (error) {
                if (!isPostgresServerError(error)) {
                  discardError = error instanceof Error ? error : new Error("PostgreSQL primary query connection failed.");
                }
                throw error;
              }
            })();
            pendingQueries.push(operation);
            // The boundary also observes this promise after the callback settles.
            // Attach a handler now so an intentionally unawaited rejection is
            // not reported as unhandled before that observation takes place.
            void operation.catch(() => {});
            return operation;
          }
        });
        let result;
        try {
          result = await work(reader);
        } finally {
          callbackActive = false;
        }
        // Also settle queries that callback code accidentally started without
        // awaiting. Do not commit/release the connection while they are in flight.
        if (pendingQueries.length > 0) {
          await Promise.all(pendingQueries);
        }

        commitAttempted = true;
        await client.query("COMMIT");
        transactionOpen = false;
        commitAttempted = false;
        return result;
      } catch (error) {
        if (commitAttempted && !isPostgresServerError(error)) {
          discardError = error instanceof Error
            ? error
            : new Error("PostgreSQL primary-read commit acknowledgement was lost.");
          throw makeError(
            "POSTGRES_PRIMARY_READ_OUTCOME_UNKNOWN",
            "The primary read could not be conclusively completed; resolve it with a new primary read."
          );
        }
        if (commitAttempted && isPostgresServerError(error)) {
          commitAttempted = false;
        }
        if (transactionOpen) {
          try {
            await client.query("ROLLBACK");
            transactionOpen = false;
          } catch (rollbackError) {
            discardError = rollbackError instanceof Error
              ? rollbackError
              : new Error("PostgreSQL primary-read rollback acknowledgement was lost.");
          }
        }
        if (error?.code === "POSTGRES_PRIMARY_NOT_VERIFIED") {
          discardError = error;
        }
        throw error;
      } finally {
        if (discardError) client.release(discardError);
        else client.release();
      }
    }
  });
}
