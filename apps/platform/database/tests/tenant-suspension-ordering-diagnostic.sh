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
TMP_DIR="$(mktemp -d)"
A_SQL="$TMP_DIR/application.sql"
A_LOG="$TMP_DIR/application.log"
CONTROLLER_FIFO="$TMP_DIR/controller.fifo"
CONTROLLER_LOG="$TMP_DIR/controller.log"
A_PID=''
CONTROLLER_PID=''
CONTROLLER_FD_OPEN=0

cleanup() {
  if [[ -n "$A_PID" ]] && kill -0 "$A_PID" 2>/dev/null; then
    kill "$A_PID" 2>/dev/null || true
    wait "$A_PID" 2>/dev/null || true
  fi
  if [[ -n "$CONTROLLER_PID" ]] && kill -0 "$CONTROLLER_PID" 2>/dev/null; then
    kill "$CONTROLLER_PID" 2>/dev/null || true
    wait "$CONTROLLER_PID" 2>/dev/null || true
  fi
  if [[ "$CONTROLLER_FD_OPEN" == 1 ]]; then
    exec 3>&- || true
  fi
  "${PSQL[@]}" -qAtc "UPDATE public.tenants SET status='active' WHERE id='$TENANT_ID';" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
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
-- Signal that preflight has completed, then block until suspension commits.
SELECT pg_advisory_lock($LOCK_NAMESPACE, 1);
SELECT pg_advisory_lock($LOCK_NAMESPACE, 2);
UPDATE public.enquiries
SET summary = 'diagnostic: write after concurrent tenant suspension'
WHERE id = '$ENQUIRY_ID';
ROLLBACK;
SQL

mkfifo "$CONTROLLER_FIFO"
# Start the controller first and wait for its explicit lock-held marker before
# launching the application-shaped session. This removes the prior startup race.
"${PSQL[@]}" -qAt < "$CONTROLLER_FIFO" > "$CONTROLLER_LOG" 2>&1 &
CONTROLLER_PID=$!
exec 3> "$CONTROLLER_FIFO"
CONTROLLER_FD_OPEN=1
printf "SELECT pg_advisory_lock(%s, 2);\nSELECT 'BARRIER_HELD';\n" "$LOCK_NAMESPACE" >&3

barrier_held=false
for _ in $(seq 1 200); do
  if grep -q '^BARRIER_HELD$' "$CONTROLLER_LOG"; then
    barrier_held=true
    break
  fi
  if ! kill -0 "$CONTROLLER_PID" 2>/dev/null; then
    cat "$CONTROLLER_LOG" >&2
    echo "Controller exited before acquiring the release barrier." >&2
    exit 1
  fi
  sleep 0.05
done
if [[ "$barrier_held" != true ]]; then
  cat "$CONTROLLER_LOG" >&2
  echo "Timed out waiting for controller to acquire the release barrier." >&2
  exit 1
fi

# The controller already owns key 2, so this transaction cannot pass the
# barrier before the controller observes the preflight and commits suspension.
"${PSQL[@]}" -f "$A_SQL" >"$A_LOG" 2>&1 &
A_PID=$!

cat >&3 <<SQL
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
SELECT 'SUSPENSION_COMMITTED_AND_BARRIER_RELEASED';
SQL

released=false
for _ in $(seq 1 400); do
  if grep -q '^SUSPENSION_COMMITTED_AND_BARRIER_RELEASED$' "$CONTROLLER_LOG"; then
    released=true
    break
  fi
  if ! kill -0 "$CONTROLLER_PID" 2>/dev/null; then
    cat "$CONTROLLER_LOG" >&2
    cat "$A_LOG" >&2
    echo "Controller exited before releasing the application transaction." >&2
    exit 1
  fi
  sleep 0.05
done
if [[ "$released" != true ]]; then
  cat "$CONTROLLER_LOG" >&2
  cat "$A_LOG" >&2
  echo "Timed out waiting for suspension commit and barrier release." >&2
  exit 1
fi

exec 3>&-
CONTROLLER_FD_OPEN=0
if ! wait "$CONTROLLER_PID"; then
  CONTROLLER_PID=''
  cat "$CONTROLLER_LOG" >&2
  cat "$A_LOG" >&2
  exit 1
fi
CONTROLLER_PID=''

if ! wait "$A_PID"; then
  A_PID=''
  cat "$A_LOG" >&2
  exit 1
fi
A_PID=''

if ! grep -q '^UPDATE 1$' "$A_LOG"; then
  cat "$A_LOG" >&2
  echo "Expected the known suspended-tenant write to affect one row; reproduction did not occur." >&2
  exit 1
fi

echo "KNOWN GAP REPRODUCED: a READ COMMITTED transaction passed active membership/tenant preflight, tenant suspension committed concurrently, and the protected transaction still UPDATEd one enquiry."
echo "The enquiry UPDATE was rolled back. Tenant status is restored by cleanup."
echo "DIAGNOSTIC COMPLETE: this is not a security pass."
