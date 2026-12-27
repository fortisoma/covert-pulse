#!/usr/bin/env bash
set -euo pipefail

# Diagnostic only. Reproduces the current READ COMMITTED race where the
# repository preflight sees an active tenant, another connection commits
# suspension, and the first transaction can still write because the business
# table RLS policy checks membership but not tenant.status.
#
# Requires PostgreSQL 16, psql, and the disposable fixture created by
# tenant-isolation.sql. Connects as the disposable database superuser.
# All business-row changes are rolled back; tenant status is restored.
# A successful reproduction is NOT a security pass.

PSQL=(psql -X -v ON_ERROR_STOP=1)
TENANT_ID='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
USER_ID='11111111-1111-4111-8111-111111111111'
ENQUIRY_ID='aaaaaaaa-0000-4000-8000-000000000001'
LOCK_NAMESPACE=90123
LOG_FILE="$(mktemp)"
A_SQL="$(mktemp)"
A_PID=''

cleanup() {
  if [[ -n "$A_PID" ]] && kill -0 "$A_PID" 2>/dev/null; then
    kill "$A_PID" 2>/dev/null || true
    wait "$A_PID" 2>/dev/null || true
  fi
  "${PSQL[@]}" -qAtc "UPDATE public.tenants SET status='active' WHERE id=''${TENANT_ID}'';" >/dev/null 2>&1 || true
  rm -f "$LOG_FILE" "$A_SQL"
}
trap cleanup EXIT

cat > "$A_SQL" <<SQL
BEGIN;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET ROLE covert_pulse_test_runtime_guard;
SELECT set_config('app.tenant_id', '$TENANT_ID', true);
SELECT set_config('app.user_id', '$USER_ID', true);
DO \$preflight\$
DECLARE membership_role text;
        tenant_status text;
BEGIN
  SELECT role INTO membership_role
  FROM public.tenant_memberships
  WHERE tenant_id = '$TENANT_ID' AND user_id = '$USER_ID' AND status = 'active';
  SELECT status INTO tenant_status
  FROM public.tenants WHERE id = '$TENANT_ID';
  IF membership_role IS NULL OR tenant_status <> 'active' THEN
    RAISE EXCEPTION 'preflight fixture was not active';
  END IF;
END
\$preflight\$;
-- Signal that the preflight has completed, then block on the controller's
-- barrier until the concurrent suspension has committed.
SELECT pg_advisory_lock($LOCK_NAMESPACE, 1);
SELECT pg_advisory_lock($LOCK_NAMESPACE, 2);
UPDATE public.enquiries
SET summary = 'diagnostic: write after concurrent tenant suspension'
WHERE id = '$ENQUIRY_ID';
ROLLBACK;
SQL

# Hold the release barrier while the application-shaped transaction performs
# its active membership/tenant preflight and announces readiness.
"${PSQL[@]}" -qAtc "SELECT pg_advisory_lock($LOCK_NAMESPACE, 2);" >/dev/null &
# The controller must retain its own session-level lock. Use a persistent
# psql session driven by a here-document to observe the two-connection barrier,
# commit suspension, then release the application-shaped transaction.
CONTROLLER_SQL="$(mktemp)"
cat > "$CONTROLLER_SQL" <<SQL
SELECT pg_advisory_lock($LOCK_NAMESPACE, 2);
DO \$wait_for_preflight\$
DECLARE deadline timestamptz := clock_timestamp() + interval '15 seconds';
        ready boolean := false;
BEGIN
  LOOP
    SELECT
      EXISTS (
        SELECT 1 FROM pg_locks
        WHERE locktype='advisory' AND classid=$LOCK_NAMESPACE
          AND objid=1 AND objsubid=2 AND granted
          AND pid <> pg_backend_pid()
      )
      AND EXISTS (
        SELECT 1 FROM pg_locks
        WHERE locktype='advisory' AND classid=$LOCK_NAMESPACE
          AND objid=2 AND objsubid=2 AND NOT granted
          AND pid <> pg_backend_pid()
      )
    INTO ready;
    EXIT WHEN ready;
    IF clock_timestamp() >= deadline THEN
      RAISE EXCEPTION 'timed out waiting for protected transaction preflight barrier';
    END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
END
\$wait_for_preflight\$;
BEGIN;
UPDATE public.tenants SET status='suspended' WHERE id='$TENANT_ID';
COMMIT;
SELECT pg_advisory_unlock($LOCK_NAMESPACE, 2);
SQL

# Start the protected transaction first. It will pause on advisory key 2.
"${PSQL[@]}" -q -f "$A_SQL" >"$LOG_FILE" 2>&1 &
A_PID=$!

# Run the controller in its own connection; it waits on observed lock state,
# not on an arbitrary sleep, then suspends the tenant and releases the barrier.
if ! "${PSQL[@]}" -f "$CONTROLLER_SQL"; then
  rm -f "$CONTROLLER_SQL"
  cat "$LOG_FILE" >&2
  exit 1
fi
rm -f "$CONTROLLER_SQL"

if ! wait "$A_PID"; then
  A_PID=''
  cat "$LOG_FILE" >&2
  exit 1
fi
A_PID=''

if ! grep -q '^UPDATE 1$' "$LOG_FILE"; then
  cat "$LOG_FILE" >&2
  echo "Expected the known suspended-tenant write to affect one row; reproduction did not occur." >&2
  exit 1
fi

echo "KNOWN GAP REPRODUCED: a READ COMMITTED transaction passed active membership/tenant preflight, tenant suspension committed concurrently, and the protected transaction still UPDATEd one enquiry."
echo "The enquiry UPDATE was rolled back. Tenant status is restored by cleanup."
echo "DIAGNOSTIC COMPLETE: this is not a security pass."
