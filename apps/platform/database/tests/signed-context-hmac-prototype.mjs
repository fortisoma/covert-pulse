import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { Pool } from "pg";

const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;
for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(name + " must identify the disposable PostgreSQL test service.");
}

const suffix = randomBytes(6).toString("hex");
const schema = "cp_signed_" + suffix;
const owner = "cp_proof_owner_" + suffix;
const runtimeRole = "cp_proof_runtime_" + suffix;
const runtimePassword = randomBytes(32).toString("hex");
const keyId = "ci_key_v1";
const secret = randomBytes(32);
const audience = "covert-pulse-db";
const tenantA = "b9b90000-0000-4000-8000-000000000001";
const tenantB = "b9b90000-0000-4000-8000-000000000002";
const userA = "b9b90000-0000-4000-8000-000000000101";
const admin = new Pool({ host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE, max: 2 });
const runtime = new Pool({
  host: PGHOST, user: runtimeRole, password: runtimePassword, database: PGDATABASE,
  max: 2, application_name: "signed-context-runtime-" + suffix, connectionTimeoutMillis: 3000
});
let rolesCreated = false;
let schemaCreated = false;

function makeProof({ tenantId = tenantA, userId = userA, aud = audience, issuedAt, expiresAt, nonce = randomBytes(16).toString("hex") }) {
  const iat = issuedAt ?? Math.floor(Date.now() / 1000);
  const exp = expiresAt ?? iat + 60;
  const payload = ["v1", keyId, tenantId, userId, aud, String(iat), String(exp), nonce].join("|");
  const signature = createHmac("sha256", secret).update(payload, "utf8").digest("hex");
  return { version: "v1", key_id: keyId, tenant_id: tenantId, user_id: userId, audience: aud,
    issued_at: iat, expires_at: exp, nonce, signature };
}

async function beginWithProof(client, proof) {
  await client.query("BEGIN");
  if (proof) await client.query("SELECT set_config('app.auth_context', $1, true)", [JSON.stringify(proof)]);
}

async function expectRejected(proof, query = "SELECT * FROM " + schema + ".records") {
  const client = await runtime.connect();
  try {
    await beginWithProof(client, proof);
    await assert.rejects(client.query(query), error => error?.code === "42501");
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
}

async function cleanup() {
  try { await runtime.end(); } catch {}
  if (schemaCreated) {
    try { await admin.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); } catch {}
  }
  if (rolesCreated) {
    try { await admin.query('DROP ROLE IF EXISTS "' + runtimeRole + '"; DROP ROLE IF EXISTS "' + owner + '"'); } catch {}
  }
  try { await admin.end(); } catch {}
}

try {
  await admin.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
  await admin.query('CREATE ROLE "' + owner + '" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION');
  await admin.query('CREATE ROLE "' + runtimeRole + '" LOGIN PASSWORD $1 NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION', [runtimePassword]);
  rolesCreated = true;

  await admin.query('CREATE SCHEMA "' + schema + '" AUTHORIZATION ' + PGUSER);
  schemaCreated = true;
  await admin.query('REVOKE ALL ON SCHEMA "' + schema + '" FROM PUBLIC');
  await admin.query('GRANT USAGE ON SCHEMA "' + schema + '" TO "' + owner + '", "' + runtimeRole + '"');

  await admin.query('CREATE TABLE "' + schema + '".signing_keys (key_id text PRIMARY KEY, secret bytea NOT NULL, active boolean NOT NULL)');
  await admin.query('CREATE TABLE "' + schema + '".nonce_claims (nonce text PRIMARY KEY, transaction_id bigint NOT NULL, backend_pid integer NOT NULL)');
  await admin.query('CREATE TABLE "' + schema + '".records (id integer PRIMARY KEY, tenant_id uuid NOT NULL, payload text NOT NULL)');
  await admin.query('INSERT INTO "' + schema + '".signing_keys(key_id,secret,active) VALUES ($1,$2,true)', [keyId, secret]);
  await admin.query('INSERT INTO "' + schema + '".records VALUES (1,$1,$2),(2,$3,$4)', [tenantA, "tenant-a-original", tenantB, "tenant-b-original"]);

  const functionSql = `
    CREATE FUNCTION ${schema}.verified_tenant_id() RETURNS uuid
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path = pg_catalog, ${schema}
    SET row_security = on
    AS $proof$
    DECLARE
      context jsonb;
      v_tenant uuid;
      v_user uuid;
      v_audience text;
      v_key_id text;
      v_nonce text;
      v_signature text;
      v_issued bigint;
      v_expires bigint;
      v_secret bytea;
      payload text;
      expected bytea;
      changed integer;
      prior_tx bigint;
      prior_pid integer;
      now_epoch bigint;
    BEGIN
      BEGIN
        context := current_setting('app.auth_context', true)::jsonb;
        IF jsonb_typeof(context) <> 'object' OR context->>'version' <> 'v1' THEN
          RAISE EXCEPTION 'invalid proof';
        END IF;
        v_tenant := (context->>'tenant_id')::uuid;
        v_user := (context->>'user_id')::uuid;
        v_audience := context->>'audience';
        v_key_id := context->>'key_id';
        v_nonce := context->>'nonce';
        v_signature := context->>'signature';
        v_issued := (context->>'issued_at')::bigint;
        v_expires := (context->>'expires_at')::bigint;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'authenticated context rejected' USING ERRCODE='42501';
      END;

      IF v_audience <> 'covert-pulse-db'
         OR v_key_id IS NULL OR v_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
         OR v_nonce IS NULL OR v_nonce !~ '^[0-9a-f]{32}$'
         OR v_signature IS NULL OR v_signature !~ '^[0-9a-f]{64}$'
         OR v_issued IS NULL OR v_expires IS NULL THEN
        RAISE EXCEPTION 'authenticated context rejected' USING ERRCODE='42501';
      END IF;

      now_epoch := floor(extract(epoch FROM clock_timestamp()))::bigint;
      IF v_issued > now_epoch + 5 OR v_issued < now_epoch - 120
         OR v_expires <= now_epoch OR v_expires > now_epoch + 120 THEN
        RAISE EXCEPTION 'authenticated context rejected' USING ERRCODE='42501';
      END IF;

      SELECT secret INTO v_secret FROM ${schema}.signing_keys
       WHERE key_id = v_key_id AND active = true;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'authenticated context rejected' USING ERRCODE='42501';
      END IF;

      payload := concat_ws('|','v1',v_key_id,v_tenant::text,v_user::text,
        v_audience,v_issued::text,v_expires::text,v_nonce);
      expected := public.hmac(convert_to(payload,'UTF8'),v_secret,'sha256');
      IF expected IS DISTINCT FROM decode(v_signature,'hex') THEN
        RAISE EXCEPTION 'authenticated context rejected' USING ERRCODE='42501';
      END IF;

      INSERT INTO ${schema}.nonce_claims(nonce,transaction_id,backend_pid)
      VALUES (v_nonce,txid_current(),pg_backend_pid())
      ON CONFLICT (nonce) DO NOTHING;
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed = 0 THEN
        SELECT transaction_id,backend_pid INTO prior_tx,prior_pid
          FROM ${schema}.nonce_claims WHERE nonce=v_nonce;
        IF prior_tx IS DISTINCT FROM txid_current()
           OR prior_pid IS DISTINCT FROM pg_backend_pid() THEN
          RAISE EXCEPTION 'authenticated context replay rejected' USING ERRCODE='42501';
        END IF;
      END IF;

      RETURN v_tenant;
    END
    $proof$;

    CREATE FUNCTION ${schema}.verified_user_id() RETURNS uuid
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path = pg_catalog, ${schema}
    SET row_security = on
    AS $actor$
    DECLARE context jsonb;
    BEGIN
      PERFORM ${schema}.verified_tenant_id();
      context := current_setting('app.auth_context', true)::jsonb;
      RETURN (context->>'user_id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'authenticated actor rejected' USING ERRCODE='42501';
    END
    $actor$;
  `;
  await admin.query(functionSql);
  await admin.query('ALTER FUNCTION "' + schema + '".verified_tenant_id() OWNER TO "' + owner + '"');
  await admin.query('ALTER FUNCTION "' + schema + '".verified_user_id() OWNER TO "' + owner + '"');
  await admin.query('GRANT SELECT ON "' + schema + '".signing_keys TO "' + owner + '"');
  await admin.query('GRANT SELECT, INSERT ON "' + schema + '".nonce_claims TO "' + owner + '"');
  await admin.query('REVOKE ALL ON ALL TABLES IN SCHEMA "' + schema + '" FROM PUBLIC, "' + runtimeRole + '"');
  await admin.query('GRANT SELECT, UPDATE ON "' + schema + '".records TO "' + runtimeRole + '"');
  await admin.query('REVOKE ALL ON FUNCTION "' + schema + '".verified_tenant_id() FROM PUBLIC');
  await admin.query('REVOKE ALL ON FUNCTION "' + schema + '".verified_user_id() FROM PUBLIC');
  await admin.query('GRANT EXECUTE ON FUNCTION "' + schema + '".verified_tenant_id() TO "' + runtimeRole + '"');
  await admin.query('GRANT EXECUTE ON FUNCTION "' + schema + '".verified_user_id() TO "' + runtimeRole + '"');
  await admin.query('ALTER TABLE "' + schema + '".records ENABLE ROW LEVEL SECURITY');
  await admin.query('ALTER TABLE "' + schema + '".records FORCE ROW LEVEL SECURITY');
  await admin.query('CREATE POLICY signed_context_tenant_only ON "' + schema + '".records USING (tenant_id = (SELECT "' + schema + '".verified_tenant_id())) WITH CHECK (tenant_id = (SELECT "' + schema + '".verified_tenant_id()))');

  const ownerState = (await admin.query('SELECT rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=$1',[owner])).rows[0];
  assert.deepEqual(ownerState,{rolcanlogin:false,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false});
  assert.equal((await admin.query('SELECT has_table_privilege($1,$2,$3) allowed',[runtimeRole,schema+'.signing_keys','SELECT'])).rows[0].allowed,false);
  assert.equal((await admin.query('SELECT has_table_privilege($1,$2,$3) allowed',[runtimeRole,schema+'.nonce_claims','SELECT'])).rows[0].allowed,false);
  assert.equal((await admin.query('SELECT has_table_privilege($1,$2,$3) allowed',[runtimeRole,schema+'.nonce_claims','INSERT'])).rows[0].allowed,false);
  await assert.rejects(admin.query('SELECT 1'),()=>false).catch(()=>{}); // keep the admin control connection live before runtime assertions
  await assert.rejects(runtime.query('SELECT * FROM "' + schema + '".signing_keys'),error=>error?.code==='42501');
  await assert.rejects(runtime.query('SELECT * FROM "' + schema + '".nonce_claims'),error=>error?.code==='42501');
  await assert.rejects(runtime.query('SET ROLE "' + owner + '"'),error=>error?.code==='42501');

  const valid = makeProof({});
  const client = await runtime.connect();
  try {
    await beginWithProof(client,valid);
    await client.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.user_id',$2,true)",[tenantB,"forged-user"]);
    const visible = await client.query('SELECT id,tenant_id,payload FROM "' + schema + '".records ORDER BY id');
    assert.deepEqual(visible.rows,[{id:1,tenant_id:tenantA,payload:"tenant-a-original"}]);
    assert.equal((await client.query('SELECT "' + schema + '".verified_user_id() user_id')).rows[0].user_id,userA);
    await client.query('UPDATE "' + schema + '".records SET payload=$1 WHERE id=1',['tenant-a-updated']);
    await client.query('SELECT count(*) FROM "' + schema + '".records');
    await client.query("COMMIT");
  } finally {
    try { await client.query("ROLLBACK"); } catch {}
    client.release();
  }

  await expectRejected(valid);
  const alteredTenant = { ...makeProof({}), tenant_id: tenantB };
  alteredTenant.signature = makeProof({ tenantId: tenantA, nonce: alteredTenant.nonce }).signature;
  await expectRejected(alteredTenant);
  const tampered = { ...makeProof({}), signature: "0".repeat(64) };
  await expectRejected(tampered);
  await expectRejected(makeProof({ expiresAt: Math.floor(Date.now()/1000)-1 }));
  await expectRejected(makeProof({ aud: "another-service" }));
  await expectRejected(null);

  const finalRows = await admin.query('SELECT id,payload FROM "' + schema + '".records ORDER BY id');
  assert.deepEqual(finalRows.rows,[{id:1,payload:"tenant-a-updated"},{id:2,payload:"tenant-b-original"}]);

  console.log("SIGNED-CONTEXT HMAC PROTOTYPE PASSED: caller-settable GUC substitution did not change tenant/actor; modified claims, invalid signatures, expiry, wrong audience, missing proof and committed nonce replay were rejected; runtime could not read key or replay state.");
  console.log("LIMITATIONS: disposable HMAC proof only, with the same secret held by the simulated issuer and verifier database; signature comparison is not established as constant-time; rollback permits retry because nonce claim is transactional; no production key custody, independent issuer, key rotation, external authority freshness, isolation-level protocol, pooler or full relation coverage is proven.");
} finally {
  await cleanup();
}
