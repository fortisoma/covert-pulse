import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");
const rowCount = Number(process.env.CP_REPORTING_BENCHMARK_ROWS ?? 1500);
if (!Number.isSafeInteger(rowCount) || rowCount < 100 || rowCount > 5000) throw new Error("CP_REPORTING_BENCHMARK_ROWS must be between 100 and 5000.");
const comparisonCycles = Number(process.env.CP_REPORTING_BENCHMARK_CYCLES ?? 3);
if (!Number.isSafeInteger(comparisonCycles) || comparisonCycles < 2 || comparisonCycles > 5) throw new Error("CP_REPORTING_BENCHMARK_CYCLES must be between 2 and 5.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, application_name: "covert-pulse-commercial-reporting-performance" });

const client = await pool.connect();
const tenantCount = Number(process.env.CP_REPORTING_BENCHMARK_TENANTS ?? 10);
if (!Number.isSafeInteger(tenantCount) || tenantCount < 2 || tenantCount > 50) throw new Error("CP_REPORTING_BENCHMARK_TENANTS must be between 2 and 50.");
const tenantIds = Array.from({ length: tenantCount }, () => randomUUID());
const userIds = Array.from({ length: tenantCount }, () => randomUUID());
const tenantId = tenantIds[0];

const reportingSql = `
  WITH payment_by_invoice AS (
    SELECT invoice_id,
      COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='receipt'),0) AS gross_receipts_minor,
      COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='refund'),0) AS refunds_minor,
      COALESCE(SUM(CASE WHEN entry_type='receipt' THEN amount_minor ELSE -amount_minor END),0) AS net_minor
    FROM invoice_payments
    WHERE tenant_id=$1
    GROUP BY invoice_id
  )
  SELECT
    (SELECT COUNT(*) FROM enquiries WHERE tenant_id=$1) AS enquiry_count,
    (SELECT COUNT(*) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_count,
    (SELECT COUNT(DISTINCT enquiry_id) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_enquiry_count,
    (SELECT COALESCE(SUM(amount_minor),0) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_value_minor,
    (SELECT COUNT(*) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoice_count,
    (SELECT COALESCE(SUM(amount_minor),0) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoiced_value_minor,
    (SELECT COALESCE(SUM(gross_receipts_minor),0) FROM payment_by_invoice) AS gross_receipts_minor,
    (SELECT COALESCE(SUM(refunds_minor),0) FROM payment_by_invoice) AS refunds_minor,
    (SELECT COALESCE(SUM(net_minor),0) FROM payment_by_invoice) AS net_collected_minor,
    (SELECT COALESCE(SUM(i.amount_minor-COALESCE(p.net_minor,0)),0)
       FROM invoices i
       LEFT JOIN payment_by_invoice p ON p.invoice_id=i.id
       WHERE i.tenant_id=$1 AND i.status IN ('issued','partially_paid','paid')
    ) AS outstanding_minor
`;

try {
  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id,name) SELECT tenant_id,'Commercial reporting performance benchmark' FROM unnest($1::uuid[]) AS tenant_id", [tenantIds]);
  await client.query("INSERT INTO app_users (id,auth_subject) SELECT user_id,'commercial-reporting-benchmark-'||user_id FROM unnest($1::uuid[]) AS user_id", [userIds]);
  await client.query("CREATE TEMP TABLE benchmark_tenant_users (tenant_id uuid PRIMARY KEY,user_id uuid NOT NULL) ON COMMIT DROP");
  await client.query("INSERT INTO benchmark_tenant_users SELECT * FROM unnest($1::uuid[],$2::uuid[])", [tenantIds,userIds]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) SELECT tenant_id,user_id,'tenant_owner','active' FROM benchmark_tenant_users");
  await client.query(`
    INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by)
    SELECT gen_random_uuid(),t.tenant_id,'Benchmark contact',
      'benchmark-'||t.tenant_id||'-'||n||'@example.test','contacted',t.user_id
    FROM benchmark_tenant_users t CROSS JOIN generate_series(1,$1) AS n
  `, [rowCount]);
  await client.query(`
    INSERT INTO quotes (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
    SELECT gen_random_uuid(),e.tenant_id,e.id,
      'BENCH-Q-'||row_number() OVER (PARTITION BY e.tenant_id ORDER BY e.id),
      'Performance benchmark accepted quote',10000,'accepted',now(),now(),t.user_id
    FROM enquiries e JOIN benchmark_tenant_users t ON t.tenant_id=e.tenant_id
  `);
  await client.query(`
    INSERT INTO invoices (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,status,issued_at,created_by)
    SELECT gen_random_uuid(),q.tenant_id,q.enquiry_id,q.id,
      'BENCH-I-'||row_number() OVER (PARTITION BY q.tenant_id ORDER BY q.id),
      'Performance benchmark issued invoice',10000,'issued',now(),t.user_id
    FROM quotes q JOIN benchmark_tenant_users t ON t.tenant_id=q.tenant_id
  `);
  await client.query(`
    WITH receipt_seed AS MATERIALIZED (
      SELECT i.tenant_id,i.id AS invoice_id,t.user_id,entry_number
      FROM invoices i
      JOIN benchmark_tenant_users t ON t.tenant_id=i.tenant_id
      CROSS JOIN generate_series(1,2) AS entry_number
    ),
    inserted_receipts AS (
      INSERT INTO invoice_payments
        (id,tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at)
      SELECT gen_random_uuid(),tenant_id,invoice_id,'receipt',2500,user_id,now()
      FROM receipt_seed
      RETURNING id,tenant_id,invoice_id
    ),
    refund_targets AS (
      SELECT DISTINCT ON (invoice_id)
        tenant_id,invoice_id,id AS receipt_id
      FROM inserted_receipts
      ORDER BY invoice_id,id
    )
    INSERT INTO invoice_payments
      (id,tenant_id,invoice_id,entry_type,amount_minor,reversal_of_payment_id,recorded_by,received_at)
    SELECT gen_random_uuid(),r.tenant_id,r.invoice_id,'refund',500,r.receipt_id,t.user_id,now()
    FROM refund_targets r
    JOIN benchmark_tenant_users t ON t.tenant_id=r.tenant_id
  `);
  // The database's deferred payment-state invariant requires invoice status
  // to reflect the newly appended receipt before the transaction commits.
  await client.query(`
    UPDATE invoices SET status='partially_paid',version=version+1
    WHERE tenant_id=ANY($1::uuid[]) AND status='issued'
  `, [tenantIds]);
  // Commit the disposable fixture so VACUUM can establish visibility-map coverage.
  // The CI database is created fresh for each run and is never a production target.
  await client.query("COMMIT");
  for (const table of ["enquiries","quotes","invoices","invoice_payments"]) {
    await client.query("VACUUM (ANALYZE) "+table);
  }

  const indexDefinitions = [
    "CREATE INDEX quotes_reporting_accepted_cover_idx ON quotes (tenant_id) INCLUDE (enquiry_id, amount_minor) WHERE status = 'accepted'",
    "CREATE INDEX invoices_reporting_active_cover_idx ON invoices (tenant_id) INCLUDE (amount_minor) WHERE status IN ('issued', 'partially_paid', 'paid')",
    "CREATE INDEX invoice_payments_reporting_cover_idx ON invoice_payments (tenant_id, invoice_id) INCLUDE (entry_type, amount_minor)"
  ];
  const indexNames = [
    "quotes_reporting_accepted_cover_idx",
    "invoices_reporting_active_cover_idx",
    "invoice_payments_reporting_cover_idx"
  ];
  const measure = async () => {
    const runs = [];
    const plans = [];
    for (let i = 0; i < 7; i++) {
      const result = await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+reportingSql, [tenantId]);
      const plan = result.rows[0]["QUERY PLAN"][0];
      if (i > 0) { runs.push(plan["Execution Time"]); plans.push(plan); }
    }
    const sorted = [...runs].sort((x,y)=>x-y);
    const median = sorted[Math.floor(sorted.length/2)];
    const nodes = [];
    const visit = node => {
      if (!node || typeof node !== "object") return;
      if (node["Node Type"]) nodes.push(node);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object") visit(value);
      }
    };
    for (const plan of plans) visit(plan.Plan);
    return {
      medianExecutionTimeMs: median,
      minExecutionTimeMs: sorted[0],
      maxExecutionTimeMs: sorted[sorted.length-1],
      medianPlanningTimeMs: [...plans.map(p=>p["Planning Time"])].sort((x,y)=>x-y)[Math.floor(plans.length/2)],
      sharedHitBlocks: nodes.reduce((sum,n)=>sum+(n["Shared Hit Blocks"]??0),0),
      sharedReadBlocks: nodes.reduce((sum,n)=>sum+(n["Shared Read Blocks"]??0),0),
      heapFetches: nodes.reduce((sum,n)=>sum+(n["Heap Fetches"]??0),0),
      plan: plans[plans.length-1]
    };
  };
  const phaseResults = [];
  for (let cycle = 1; cycle <= comparisonCycles; cycle++) {
    if (cycle > 1) {
      for (const table of ["quotes","invoices","invoice_payments"]) await client.query("ANALYZE "+table);
    }
    const indexed = await measure();
    for (const name of indexNames) await client.query("DROP INDEX "+name);
    for (const table of ["quotes","invoices","invoice_payments"]) await client.query("ANALYZE "+table);
    const unindexed = await measure();
    for (const definition of indexDefinitions) await client.query(definition);
    for (const table of ["quotes","invoices","invoice_payments"]) await client.query("ANALYZE "+table);
    const restored = await measure();
    phaseResults.push({cycle,indexed,unindexed,restored});
  }
  const medianOf = values => [...values].sort((x,y)=>x-y)[Math.floor(values.length/2)];
  const summarize = key => ({
    medianExecutionTimeMs: medianOf(phaseResults.map(r=>r[key].medianExecutionTimeMs)),
    minCycleMedianMs: Math.min(...phaseResults.map(r=>r[key].medianExecutionTimeMs)),
    maxCycleMedianMs: Math.max(...phaseResults.map(r=>r[key].medianExecutionTimeMs)),
    medianPlanningTimeMs: medianOf(phaseResults.map(r=>r[key].medianPlanningTimeMs)),
    medianSharedHitBlocks: medianOf(phaseResults.map(r=>r[key].sharedHitBlocks)),
    medianSharedReadBlocks: medianOf(phaseResults.map(r=>r[key].sharedReadBlocks)),
    medianHeapFetches: medianOf(phaseResults.map(r=>r[key].heapFetches))
  });
  const indexedSummary = summarize("indexed");
  const unindexedSummary = summarize("unindexed");
  const restoredSummary = summarize("restored");
  const collectIndexScans = result => {
    const scans=[];
    const walk=node=>{
      if(!node||typeof node!=="object")return;
      if(node["Index Name"]) scans.push({
        indexName:node["Index Name"],
        nodeType:node["Node Type"],
        actualRows:node["Actual Rows"],
        heapFetches:node["Heap Fetches"]??0
      });
      for(const value of Object.values(node)){
        if(Array.isArray(value))value.forEach(walk);
        else if(value&&typeof value==="object")walk(value);
      }
    };
    walk(result.plan.Plan);
    return scans;
  };
  const indexScanStatus = phaseResults.map(({indexed,restored},index) => ({
    cycle:index+1,
    indexed:collectIndexScans(indexed),
    restored:collectIndexScans(restored)
  }));
  assert.ok(
    indexScanStatus.every(s=>s.indexed.some(scan=>scan.indexName==="invoice_payments_reporting_cover_idx"&&scan.nodeType==="Index Only Scan")
      &&s.restored.some(scan=>scan.indexName==="invoice_payments_reporting_cover_idx"&&scan.nodeType==="Index Only Scan")),
    "payment covering index must be selected before and after every restoration"
  );

  // Isolate the read-side contribution of each covering index. Each
  // ablation removes exactly one index from the same committed fixture,
  // measures the unchanged reporting query, then restores that exact index.
  // The other two reporting indexes remain installed throughout each trial.
  const indexAblationResults = [];
  for (let cycle=1; cycle<=comparisonCycles; cycle++) {
    for (let index=0; index<indexNames.length; index++) {
      const indexName=indexNames[index];
      const tableName=["quotes","invoices","invoice_payments"][index];
      await client.query("DROP INDEX "+indexName);
      let withoutIndex;
      try {
        await client.query("ANALYZE "+tableName);
        withoutIndex=await measure();
      } finally {
        await client.query(indexDefinitions[index]);
        await client.query("ANALYZE "+tableName);
      }
      const withIndex=phaseResults[cycle-1].indexed;
      indexAblationResults.push({
        cycle,
        omittedIndex:indexName,
        withIndexMedianExecutionTimeMs:withIndex.medianExecutionTimeMs,
        withoutIndexMedianExecutionTimeMs:withoutIndex.medianExecutionTimeMs,
        readImpactPercent:Number(((withoutIndex.medianExecutionTimeMs-withIndex.medianExecutionTimeMs)/withIndex.medianExecutionTimeMs*100).toFixed(2)),
        withoutIndexScans:collectIndexScans(withoutIndex)
      });
    }
  }
  const indexAblationSummary=indexNames.map(indexName=>{
    const samples=indexAblationResults.filter(result=>result.omittedIndex===indexName);
    const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
    const withIndexMedian=median(samples.map(sample=>sample.withIndexMedianExecutionTimeMs));
    const withoutIndexMedian=median(samples.map(sample=>sample.withoutIndexMedianExecutionTimeMs));
    return {
      indexName,
      measuredCycles:samples.length,
      withIndexMedianExecutionTimeMs:Number(withIndexMedian.toFixed(3)),
      withoutIndexMedianExecutionTimeMs:Number(withoutIndexMedian.toFixed(3)),
      readImpactPercent:Number(((withoutIndexMedian-withIndexMedian)/withIndexMedian*100).toFixed(2)),
      omittedIndexAbsentFromPlans:samples.every(sample=>sample.withoutIndexScans.every(scan=>scan.indexName!==indexName))
    };
  });
  assert.ok(indexAblationSummary.every(summary=>summary.omittedIndexAbsentFromPlans),
    "each ablation must prove the omitted index is absent from its query plan");

  const totals = (await client.query(reportingSql,[tenantId])).rows[0];
  assert.equal(Number(totals.enquiry_count),rowCount);
  assert.equal(Number(totals.accepted_quote_count),rowCount);
  assert.equal(Number(totals.invoice_count),rowCount);
  assert.equal(Number(totals.gross_receipts_minor),rowCount*5000);
  assert.equal(Number(totals.refunds_minor),rowCount*500);
  assert.equal(Number(totals.net_collected_minor),rowCount*4500);
  assert.equal(Number(totals.outstanding_minor),rowCount*5500);

  const indexFootprintResult = await client.query(
    `SELECT indexrelid::regclass::text AS index_name,
            pg_relation_size(indexrelid) AS bytes
       FROM pg_index
      WHERE indexrelid::regclass::text = ANY($1::text[])
      ORDER BY indexrelid::regclass::text`,
    [indexNames]
  );
  const indexFootprint = indexFootprintResult.rows.map(row=>({
    indexName:row.index_name,
    bytes:Number(row.bytes)
  }));
  assert.equal(indexFootprint.length,indexNames.length,"all three reporting indexes must be present when measuring storage");
  const totalIndexBytes=indexFootprint.reduce((sum,index)=>sum+index.bytes,0);
  const indexedPaymentIndexUsed = indexScanStatus.every(s=>s.indexed);
  const restoredPaymentIndexUsed = indexScanStatus.every(s=>s.restored);

  // Measure how payment-ledger cardinality changes the read value of the
  // covering index. The committed fixture above has three entries per invoice;
  // these isolated temporary tables test one, three and six entries against
  // the same tenant-filtered aggregation without changing the production schema.
  const paymentCardinalitySensitivity = [];
  for (const entriesPerInvoice of [1,3,6]) {
    await client.query("DROP TABLE IF EXISTS bench_payment_density");
    await client.query("CREATE TEMP TABLE bench_payment_density (tenant_id uuid NOT NULL,invoice_id uuid NOT NULL,entry_type text NOT NULL,amount_minor bigint NOT NULL) ON COMMIT PRESERVE ROWS");
    await client.query(`
      INSERT INTO bench_payment_density (tenant_id,invoice_id,entry_type,amount_minor)
      SELECT i.tenant_id,i.id,
        CASE WHEN $1::integer >= 3 AND entry_number % 3 = 0 THEN 'refund' ELSE 'receipt' END,
        CASE WHEN $1::integer >= 3 AND entry_number % 3 = 0 THEN 500 ELSE 2500 END
      FROM invoices i
      CROSS JOIN generate_series(1,$1::integer) AS entry_number
    `, [entriesPerInvoice]);
    await client.query("VACUUM (ANALYZE) bench_payment_density");
    const densitySql = `
      SELECT invoice_id,
        COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='receipt'),0) AS gross_receipts_minor,
        COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='refund'),0) AS refunds_minor,
        COALESCE(SUM(CASE WHEN entry_type='receipt' THEN amount_minor ELSE -amount_minor END),0) AS net_minor
      FROM bench_payment_density
      WHERE tenant_id=$1
      GROUP BY invoice_id
    `;
    const measureDensity = async () => {
      const durations=[];
      let lastPlan=null;
      for(let sample=0;sample<7;sample++){
        const result=await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+densitySql,[tenantId]);
        lastPlan=result.rows[0]["QUERY PLAN"][0];
        if(sample>0)durations.push(lastPlan["Execution Time"]);
      }
      const sorted=[...durations].sort((a,b)=>a-b);
      const nodes=[];
      const visit=node=>{
        if(!node||typeof node!=="object")return;
        if(node["Node Type"])nodes.push(node);
        for(const value of Object.values(node)){
          if(Array.isArray(value))value.forEach(visit);
          else if(value&&typeof value==="object")visit(value);
        }
      };
      visit(lastPlan.Plan);
      return {
        medianExecutionTimeMs:Number(sorted[Math.floor(sorted.length/2)].toFixed(3)),
        indexOnlyScans:nodes.filter(node=>node["Node Type"]==="Index Only Scan").map(node=>({
          indexName:node["Index Name"],
          heapFetches:node["Heap Fetches"]??0,
          actualRows:node["Actual Rows"]
        }))
      };
    };
    const withoutIndex=await measureDensity();
    await client.query("CREATE INDEX bench_payment_density_cover_idx ON bench_payment_density (tenant_id,invoice_id) INCLUDE (entry_type,amount_minor)");
    await client.query("VACUUM (ANALYZE) bench_payment_density");
    const withIndex=await measureDensity();
    paymentCardinalitySensitivity.push({
      entriesPerInvoice,
      totalLedgerRows:rowCount*tenantCount*entriesPerInvoice,
      withoutIndex,
      withIndex,
      readImpactPercent:Number(((withoutIndex.medianExecutionTimeMs-withIndex.medianExecutionTimeMs)/withoutIndex.medianExecutionTimeMs*100).toFixed(2)),
      coveringIndexSelected:withIndex.indexOnlyScans.some(scan=>scan.indexName==="bench_payment_density_cover_idx"),
      zeroHeapFetches:withIndex.indexOnlyScans.filter(scan=>scan.indexName==="bench_payment_density_cover_idx").every(scan=>scan.heapFetches===0)
    });
    await client.query("DROP TABLE bench_payment_density");
  }

  // Measure write-maintenance cost separately on isolated temporary tables.
  // Each trial inserts the same deterministic rows into the same three table
  // shapes; index DDL and fixture setup are excluded from the timed interval.
  const writeRows = rowCount * tenantCount;
  const paymentWriteRows = writeRows * 3;
  const writeIndexDefinitions = {
    quotes: "CREATE INDEX bench_quotes_reporting_cover_idx ON bench_write_quotes (tenant_id) INCLUDE (enquiry_id, amount_minor) WHERE status = 'accepted'",
    invoices: "CREATE INDEX bench_invoices_reporting_cover_idx ON bench_write_invoices (tenant_id) INCLUDE (amount_minor) WHERE status IN ('issued', 'partially_paid', 'paid')",
    payments: "CREATE INDEX bench_payments_reporting_cover_idx ON bench_write_payments (tenant_id, invoice_id) INCLUDE (entry_type, amount_minor)"
  };
  const writeInsertStatements = [
    `INSERT INTO bench_write_quotes (tenant_id,enquiry_id,amount_minor,status)
     SELECT ($1::uuid[])[((n-1)%cardinality($1::uuid[]))+1],
            md5('enquiry-'||n)::uuid,10000,'accepted'
       FROM generate_series(1,$2::integer) AS n`,
    `INSERT INTO bench_write_invoices (tenant_id,amount_minor,status)
     SELECT ($1::uuid[])[((n-1)%cardinality($1::uuid[]))+1],10000,'issued'
       FROM generate_series(1,$2::integer) AS n`,
    `INSERT INTO bench_write_payments (tenant_id,invoice_id,entry_type,amount_minor)
     SELECT ($1::uuid[])[((n-1)%cardinality($1::uuid[]))+1],
            md5('invoice-'||((n-1)/3+1))::uuid,
            CASE WHEN ((n-1)%3)=2 THEN 'refund' ELSE 'receipt' END,
            CASE WHEN ((n-1)%3)=2 THEN 500 ELSE 2500 END
       FROM generate_series(1,$2::integer) AS n`
  ];
  const runWriteTrial = async indexedNames => {
    await client.query("DROP TABLE IF EXISTS bench_write_quotes,bench_write_invoices,bench_write_payments");
    await client.query("CREATE TEMP TABLE bench_write_quotes (tenant_id uuid,enquiry_id uuid,amount_minor bigint,status text) ON COMMIT PRESERVE ROWS");
    await client.query("CREATE TEMP TABLE bench_write_invoices (tenant_id uuid,amount_minor bigint,status text) ON COMMIT PRESERVE ROWS");
    await client.query("CREATE TEMP TABLE bench_write_payments (tenant_id uuid,invoice_id uuid,entry_type text,amount_minor bigint) ON COMMIT PRESERVE ROWS");
    for (const name of indexedNames) await client.query(writeIndexDefinitions[name]);
    const started = performance.now();
    for (let index=0;index<writeInsertStatements.length;index++) {
      const rows=index===2?paymentWriteRows:writeRows;
      await client.query(writeInsertStatements[index],[tenantIds,rows]);
    }
    const elapsed = performance.now()-started;
    const counts = await client.query(`
      SELECT (SELECT COUNT(*) FROM bench_write_quotes) AS quotes,
             (SELECT COUNT(*) FROM bench_write_invoices) AS invoices,
             (SELECT COUNT(*) FROM bench_write_payments) AS payments
    `);
    for (const key of ["quotes","invoices","payments"]) {
      const expectedRows=key==="payments"?paymentWriteRows:writeRows;
      assert.equal(Number(counts.rows[0][key]),expectedRows,`write benchmark ${key} row count mismatch`);
    }
    return elapsed;
  };
  const writeScenarios = {
    unindexed: [],
    quotesOnly: [],
    invoicesOnly: [],
    paymentsOnly: [],
    allIndexed: []
  };
  const scenarioIndexes = {
    unindexed: [],
    quotesOnly: ["quotes"],
    invoicesOnly: ["invoices"],
    paymentsOnly: ["payments"],
    allIndexed: ["quotes","invoices","payments"]
  };
  const scenarioNames = Object.keys(scenarioIndexes);
  // Rotate scenario order each cycle; the first complete round is a warm-up.
  for (let cycle=0;cycle<comparisonCycles+1;cycle++) {
    const offset=cycle%scenarioNames.length;
    const order=[...scenarioNames.slice(offset),...scenarioNames.slice(0,offset)];
    for (const state of order) {
      const elapsed=await runWriteTrial(scenarioIndexes[state]);
      if (cycle>0) writeScenarios[state].push(elapsed);
    }
  }
  await client.query("DROP TABLE IF EXISTS bench_write_quotes,bench_write_invoices,bench_write_payments");
  const medianMs=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const unindexedWriteMedianMs=medianMs(writeScenarios.unindexed);
  const summarizeWriteScenario = values => {
    const median=medianMs(values);
    return {
      medianMs:Number(median.toFixed(3)),
      samplesMs:values.map(v=>Number(v.toFixed(3))),
      overheadPercent:Number(((median-unindexedWriteMedianMs)/unindexedWriteMedianMs*100).toFixed(2))
    };
  };
  const writeMaintenanceSummary={
    rowsInsertedPerTable:{quotes:writeRows,invoices:writeRows,payments:paymentWriteRows},
    tableCount:3,
    measuredCycles:comparisonCycles,
    unindexedMedianMs:Number(unindexedWriteMedianMs.toFixed(3)),
    scenarios:{
      quotesOnly:summarizeWriteScenario(writeScenarios.quotesOnly),
      invoicesOnly:summarizeWriteScenario(writeScenarios.invoicesOnly),
      paymentsOnly:summarizeWriteScenario(writeScenarios.paymentsOnly),
      allIndexed:summarizeWriteScenario(writeScenarios.allIndexed)
    },
    combinedWriteMaintenanceOverheadPercent:summarizeWriteScenario(writeScenarios.allIndexed).overheadPercent
  };

  // Translate measured read savings and payment-index write overhead into a
  // workload break-even. One read is one tenant-filtered report; one write batch
  // is the measured all-tenant payment insert volume at the matching 3-entry
  // fixture density. This is a comparative benchmark ratio, not a production
  // forecast or a recommendation independent of real workload frequency.
  const paymentIndexReadWriteBreakEven = paymentCardinalitySensitivity
    .filter(result=>result.entriesPerInvoice===3)
    .map(result=>{
      const readSavingsMs=Number((result.withoutIndex.medianExecutionTimeMs-result.withIndex.medianExecutionTimeMs).toFixed(3));
      const writeOverheadMs=Number((writeMaintenanceSummary.scenarios.paymentsOnly.medianMs-writeMaintenanceSummary.unindexedMedianMs).toFixed(3));
      return {
        entriesPerInvoice:3,
        tenantCount,
        tenantFilteredReportReadSavingsMs:readSavingsMs,
        allTenantPaymentWriteBatchRows:paymentWriteRows,
        paymentIndexWriteOverheadForBatchMs:writeOverheadMs,
        tenantFilteredReportReadsToOffsetWriteOverhead:readSavingsMs>0?Math.ceil(writeOverheadMs/readSavingsMs):null,
        tenantScopedReportReadsPerFullTenantSweep:tenantCount,
        fullTenantReportSweepsToOffsetWriteOverhead:readSavingsMs>0?Math.ceil(writeOverheadMs/(readSavingsMs*tenantCount)):null
      };
    });

  console.log("PASS: identical multi-tenant fixture reconciled across repeated indexed/unindexed/restored comparisons.");
  console.log(JSON.stringify({
    rowsPerEntity:rowCount,tenantCount,totalRowsPerTable:rowCount*tenantCount,comparisonCycles,
    indexed:indexedSummary,unindexed:unindexedSummary,restored:restoredSummary,
    indexedImprovementPercent:Number(((unindexedSummary.medianExecutionTimeMs-indexedSummary.medianExecutionTimeMs)/unindexedSummary.medianExecutionTimeMs*100).toFixed(2)),
    indexedPaymentCoveringIndexUsed:indexedPaymentIndexUsed,
    reportingIndexScanDiagnostics:indexScanStatus,
    reportingIndexAblationDiagnostics:indexAblationResults,
    reportingIndexAblationSummary:indexAblationSummary,
    paymentCardinalitySensitivity,
    paymentIndexReadWriteBreakEven,
    reportingIndexStorageBytes:indexFootprint,
    totalReportingIndexStorageBytes:totalIndexBytes,
    writeMaintenance:writeMaintenanceSummary,
    restoredPaymentCoveringIndexUsed:restoredPaymentIndexUsed,
    cycleResults:phaseResults.map(r=>({cycle:r.cycle,indexedMedianMs:r.indexed.medianExecutionTimeMs,unindexedMedianMs:r.unindexed.medianExecutionTimeMs,restoredMedianMs:r.restored.medianExecutionTimeMs}))
  }));

} finally {
  try { await client.query("ROLLBACK"); } catch {}
  client.release();
  await pool.end();
}
