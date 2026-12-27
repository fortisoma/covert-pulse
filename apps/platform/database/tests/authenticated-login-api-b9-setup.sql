-- B9 disposable PostgreSQL authenticated-login + narrow API composition proof.
-- All roles, data and schema are synthetic and confined to the CI database.

\set ON_ERROR_STOP on

CREATE ROLE b9_api_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE b9_tenant_a LOGIN PASSWORD 'b9_ci_tenant_a_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE b9_tenant_b LOGIN PASSWORD 'b9_ci_tenant_b_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

CREATE SCHEMA b9 AUTHORIZATION postgres;
GRANT USAGE ON SCHEMA b9 TO b9_api_owner, b9_tenant_a, b9_tenant_b;
GRANT CREATE ON SCHEMA b9 TO b9_api_owner;

CREATE TABLE b9.tenant_identity (
  login_role name PRIMARY KEY,
  tenant_id uuid NOT NULL UNIQUE
);
CREATE TABLE b9.enquiries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  payload text NOT NULL
);

INSERT INTO b9.tenant_identity(login_role, tenant_id) VALUES
 ('b9_tenant_a', 'b9b90000-0000-4000-8000-000000000001'),
 ('b9_tenant_b', 'b9b90000-0000-4000-8000-000000000002');

INSERT INTO b9.enquiries(id, tenant_id, payload) VALUES
 ('b9b90000-0000-4000-8000-000000000011', 'b9b90000-0000-4000-8000-000000000001', 'tenant-a-record'),
 ('b9b90000-0000-4000-8000-000000000012', 'b9b90000-0000-4000-8000-000000000002', 'tenant-b-record');

ALTER TABLE b9.enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE b9.enquiries FORCE ROW LEVEL SECURITY;

GRANT SELECT ON b9.tenant_identity, b9.enquiries TO b9_api_owner;

CREATE FUNCTION b9.current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, b9
AS $function$
  SELECT ti.tenant_id
  FROM b9.tenant_identity AS ti
  WHERE ti.login_role = session_user
$function$;
ALTER FUNCTION b9.current_tenant_id() OWNER TO b9_api_owner;
REVOKE ALL ON FUNCTION b9.current_tenant_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b9.current_tenant_id() TO b9_api_owner;

CREATE POLICY b9_authenticated_tenant_only ON b9.enquiries
  USING (tenant_id = b9.current_tenant_id())
  WITH CHECK (tenant_id = b9.current_tenant_id());

CREATE FUNCTION b9.read_enquiry(p_id uuid)
RETURNS TABLE (id uuid, tenant_id uuid, payload text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, b9
SET row_security = on
AS $function$
  SELECT e.id, e.tenant_id, e.payload
  FROM b9.enquiries AS e
  WHERE e.id = p_id
$function$;
ALTER FUNCTION b9.read_enquiry(uuid) OWNER TO b9_api_owner;
REVOKE ALL ON FUNCTION b9.read_enquiry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b9.read_enquiry(uuid) TO b9_tenant_a, b9_tenant_b;

REVOKE CREATE ON SCHEMA b9 FROM b9_api_owner;
REVOKE ALL ON b9.tenant_identity, b9.enquiries FROM b9_tenant_a, b9_tenant_b;
