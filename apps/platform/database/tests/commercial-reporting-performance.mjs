import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");
const rowCount = Number(process.env.CP_REPORTING_BENCHMARK_ROWS ?? 1500);
if (!Number.isSafeInteger(rowCount) || rowCount < 100 || rowCount > 5000) throw new Error("CP_REPORTING_BENCHMARK_ROWS must be between 100 and 5000.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, application_name: "covert-pulse-commercial-reporting-performance" });
const client = await pool.connect();
const tenantId = randomUUID();
const userId = randomUUID();
const reportingSql = [
  "WITH payment_by_invoice AS (",
  " SELECT invoice_id,",
  " COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='receipt'),0) AS gross_receipts_minor,",
  " COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='refund'),0) AS refunds_minor,",
  " COALESCE(SUM(CASE WHEN entry_type='receipt' THEN amount_minor ELSE -amount_minor END),0) AS net_minor",
  " FROM invoice_payments WHERE tenant_id=$1 GROUP BY invoice_id",
  ")",
  "SELECT",
  "(SELECT COUNT(*) FROM enquiries WHERE tenant_id=$1) AS enquiry_count,",
  "(SELECT COUNT(*) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_count,",
  "(SELECT COUNT(DISTINCT enquiry_id) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_enquiry_count,",
  "(SELECT COALESCE(SUM(amount_minor),0) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_value_minor,",
  "(SELECT COUNT(*) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoice_count,",
  "(SELECT COALESCE(SUM(amount_minor),0) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoiced_value_minor,",
  "(SELECT COALESCE(SUM(gross_receipts_minor),0) FROM payment_by_invoice) AS gross_receipts_minor,",
  "(SELECT COALESCE(SUM(refunds_minor),0) FROM payment_by_invoice) AS refunds_minor,",
  "(SELECT COALESCE(SUM(net_minor),0) FROM payment_by_invoice) AS net_collected_minor,",
  "(SELECT COALESCE(SUM(i.amount_minor-COALESCE(p.net_minor,0)),0) FROM invoices i LEFT JOIN payment_by_invoice p ON p.invoice_id=i.id WHERE i.tenant_id=$1 AND i.status IN ('issued','partially_paid','paid')) AS outstanding_minor"
].join(" ");

try {
  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id,name) VALUES ($1,'Commercial reporting performance benchmark')", [tenantId]);
  await client.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)", [userId,"commercial-reporting-benchmark-"+userId]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')", [tenantId,userId]);
  await client.query("INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) SELECT gen_random_uuid(),$1,'Benchmark contact','benchmark-'||n||'@example.test','contacted',$2 FROM generate_series(1,$3) AS n", [tenantId,userId,rowCount]);
  await client.query("INSERT INTO quotes (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by) SELECT gen_random_uuid(),$1,e.id,'BENCH-Q-'||row_number() OVER (ORDER BY e.id),'Performance benchmark accepted quote',10000,'accepted',now(),now(),$2 FROM enquiries e WHERE e.tenant_id=$1", [tenantId,userId]);
  await client.query("INSERT INTO invoices (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,status,issued_at,created_by) SELECT gen_random_uuid(),$1,q.enquiry_id,q.id,'BENCH-I-'||row_number() OVER (ORDER BY q.id),'Performance benchmark issued invoice',10000,'issued',now(),$2 FROM quotes q WHERE q.tenant_id=$1", [tenantId,userId]);
  await client.query("INSERT INTO invoice_payments (id,tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at) SELECT gen_random_uuid(),$1,i.id,'receipt',2500,$2,now() FROM invoices i WHERE i.tenant_id=$1", [tenantId,userId]);
  for (const table of ["enquiries","quotes","invoices","invoice_payments"]) await client.query("ANALYZE "+table);

  const explain = await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+reportingSql, [tenantId]);
  const plan = explain.rows[0]["QUERY PLAN"][0];
  const totals = (await client.query(reportingSql,[tenantId])).rows[0];
  assert.equal(Number(totals.enquiry_count),rowCount);
  assert.equal(Number(totals.accepted_quote_count),rowCount);
  assert.equal(Number(totals.invoice_count),rowCount);
  assert.equal(Number(totals.gross_receipts_minor),rowCount*2500);
  assert.equal(Number(totals.net_collected_minor),rowCount*2500);
  assert.equal(Number(totals.outstanding_minor),rowCount*7500);

  const scanNodes=[];
  const visit=node=>{
    if(!node||typeof node!=="object") return;
    if(node["Node Type"]) scanNodes.push({type:node["Node Type"],relation:node["Relation Name"]??null,index:node["Index Name"]??null,actualRows:node["Actual Rows"]??null,sharedHitBlocks:node["Shared Hit Blocks"]??0,sharedReadBlocks:node["Shared Read Blocks"]??0});
    for(const value of Object.values(node)){if(Array.isArray(value)) value.forEach(visit); else if(value&&typeof value==="object") visit(value);}
  };
  visit(plan.Plan);
  console.log("PASS: commercial reporting benchmark reconciled "+rowCount+" enquiries, accepted quotes, invoices and payment entries.");
  console.log(JSON.stringify({rowsPerEntity:rowCount,planningTimeMs:plan["Planning Time"],executionTimeMs:plan["Execution Time"],sharedHitBlocks:plan.Plan["Shared Hit Blocks"]??0,sharedReadBlocks:plan.Plan["Shared Read Blocks"]??0,scanNodes}));
} finally {
  try { await client.query("ROLLBACK"); } catch {}
  client.release();
  await pool.end();
}
