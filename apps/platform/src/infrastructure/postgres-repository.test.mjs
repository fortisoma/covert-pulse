import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresRepository } from "./postgres-repository.mjs";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";

const principal = await createTenantPrincipalResolver({
  sessionVerifier: { async verify() {
    return { issuer: "https://identity.example.test", subject: "repository-test",
      expiresAt: Date.now() + 60_000 };
  } },
  membershipDirectory: { async resolveActiveMembership() {
    return { tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      userId: "11111111-1111-4111-8111-111111111111", role: "tenant_owner" };
  } }
}).resolve({
  sessionToken: "verified-test-session",
  requestedTenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
});

function fakePool({ failOn, membershipRole = 'tenant_owner', tenantStatus = 'active', commercialSummary = null, paymentClaim = null, paymentSettlement = false } = {}) {
  const calls = [];
  let released = false;
  let releaseError = null;
  const client = {
    async query(sql, values) {
      calls.push({ sql: sql.replace(/\s+/g, " ").trim(), values });
      if (failOn && sql.includes(failOn)) throw new Error("simulated database failure");
      if (sql.startsWith("SELECT set_config")) return { rows: [] };
      if (sql.startsWith("SELECT role FROM tenant_memberships")) {
        return { rows: membershipRole ? [{ role: membershipRole }] : [] };
      }
      if (sql.startsWith("SELECT status FROM tenants")) {
        return { rows: tenantStatus === "active" ? [{ status: "active" }] : [] };
      }
      if (sql.includes("AS enquiry_count") && commercialSummary) return { rows: [commercialSummary], rowCount: 1 };
      if (sql.includes("FROM invoice_payment_idempotency") && paymentClaim) return { rows: [paymentClaim], rowCount: 1 };
      if (sql.startsWith("UPDATE invoice_payment_idempotency") && paymentSettlement) return { rows: [{ payment_id: values[2] }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release(error) { released = true; releaseError = error ?? null; }
  };
  return {
    calls,
    get released() { return released; },
    get releaseError() { return releaseError; },
    pool: { async connect() { return client; } }
  };
}

test("rejects a caller-constructed principal before opening a database connection", async () => {
  let connectCalls = 0;
  const repository = createPostgresRepository({ pool: {
    async connect() { connectCalls += 1; throw new Error("must not connect"); }
  } });
  await assert.rejects(
    repository.withTenantTransaction({
      tenantId: principal.tenantId, userId: principal.userId, role: principal.role
    }, async () => {}),
    error => error.code === "UNVERIFIED_TENANT_PRINCIPAL" && error.status === 401
  );
  assert.equal(connectCalls, 0);
});

test("starts a transaction and binds verified tenant and user context as parameters", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  const result = await repository.withTenantTransaction(principal, async tx => {
    assert.equal(typeof tx.getEnquiry, "function");
    return "committed";
  });
  assert.equal(result, "committed");
  assert.equal(fake.calls[0].sql, "BEGIN");
  assert.match(fake.calls[1].sql, /set_config\('app.tenant_id', \$1, true\)/);
  assert.deepEqual(fake.calls[1].values, [principal.tenantId, principal.userId]);
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
  assert.equal(fake.released, true);
});

test("locks an enquiry row when requested by a lifecycle transition guard", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  const enquiryId = "aaaaaaaa-0000-4000-8000-000000000001";
  await repository.withTenantTransaction(principal, async tx => {
    await tx.getEnquiry(enquiryId, { forUpdate: true });
  });
  const lookup = fake.calls.find(call => call.sql.startsWith("SELECT id, tenant_id, contact_name"));
  assert.ok(lookup);
  assert.match(lookup.sql, /LIMIT 1 FOR UPDATE$/);
  assert.deepEqual(lookup.values, [principal.tenantId, enquiryId]);
});

test("rolls back and releases the connection when work fails", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => { throw new Error("domain failure"); }),
    /domain failure/
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects malformed caller-supplied principal identifiers before opening a connection", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction({ ...principal, tenantId: "tenant-from-browser" }, async () => {}),
    error => error.code === "UNVERIFIED_TENANT_PRINCIPAL" && error.status === 401
  );
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.released, false);
});

test("rolls back database errors and preserves the original error", async () => {
  const fake = fakePool({ failOn: "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => {}),
    /simulated database failure/
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects a tenant without an active membership and rolls back", async () => {
  const fake = fakePool({ membershipRole: null });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async () => {}), error => error.code === "TENANT_MEMBERSHIP_REQUIRED");
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects a stale role that differs from the database membership", async () => {
  const fake = fakePool({ membershipRole: "read_only" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async () => {}), error => error.code === "AUTHORITY_CONTEXT_STALE");
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
});

test("rejects suspended or closed tenants", async () => {
  const fake = fakePool({ tenantStatus: "suspended" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => {}),
    error => error.code === "TENANT_UNAVAILABLE"
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("follow-up task and activity writes share one transaction and roll back together", async () => {
  const fake = fakePool({ failOn: "INSERT INTO enquiry_activities" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.insertFollowUpTask({
      id: "aaaaaaaa-0000-4000-8000-000000000002",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Call customer", description: null, assignedToUserId: principal.userId,
      dueAt: "2026-12-27T09:00:00.000Z",
      createdAt: "2026-12-26T12:00:00.000Z", updatedAt: "2026-12-26T12:00:00.000Z"
    });
    await tx.appendActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000003",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      eventType: "follow_up_task.created", summary: "Task created",
      metadata: {}, occurredAt: "2026-12-26T12:00:00.000Z"
    });
  }), /simulated database failure/);
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO follow_up_tasks")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("does not misclassify a failed COMMIT as rollback and destroys the uncertain connection", async () => {
  const fake = fakePool({ failOn: "COMMIT" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => "work completed"),
    error => error.code === "POSTGRES_COMMIT_OUTCOME_UNKNOWN" &&
      error.cause?.message === "simulated database failure"
  );
  assert.equal(fake.calls.filter(call => call.sql === "COMMIT").length, 1);
  assert.equal(fake.calls.some(call => call.sql === "ROLLBACK"), false);
  assert.equal(fake.released, true);
  assert.ok(fake.releaseError, "uncertain client must be discarded rather than returned to the pool");
});

test("destroys a connection when rollback acknowledgement fails but preserves the work error", async () => {
  const fake = fakePool({ failOn: "ROLLBACK" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => { throw new Error("original work failure"); }),
    error => error.message === "original work failure"
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
  assert.ok(fake.releaseError, "connection with uncertain transaction state must be discarded");
});

test("does not treat a client error with a SQLSTATE-shaped code as a definitive server response", async () => {
  const calls = [];
  let releaseError = null;
  const client = {
    async query(sql) {
      calls.push(sql.trim());
      if (sql.trim() === "COMMIT") {
        const error = new Error("client-side failure");
        error.code = "ABCDE";
        throw error;
      }
      if (sql.startsWith("SELECT role FROM tenant_memberships")) {
        return { rows: [{ role: principal.role }] };
      }
      if (sql.startsWith("SELECT status FROM tenants")) {
        return { rows: [{ status: "active" }] };
      }
      return { rows: [] };
    },
    release(error) { releaseError = error ?? null; }
  };
  const repository = createPostgresRepository({ pool: { async connect() { return client; } } });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => "work completed"),
    error => error.code === "POSTGRES_COMMIT_OUTCOME_UNKNOWN" &&
      error.cause?.message === "client-side failure"
  );
  assert.equal(calls.filter(sql => sql === "COMMIT").length, 1);
  assert.equal(calls.filter(sql => sql === "ROLLBACK").length, 0);
  assert.ok(releaseError, "ambiguous client failure must discard the connection");
});

test("preserves a definitive PostgreSQL SQLSTATE error from COMMIT as a rejected transaction", async () => {
  const calls = [];
  let released = false;
  let releaseError = null;
  const client = {
    async query(sql) {
      calls.push(sql.trim());
      if (sql.trim() === "COMMIT") {
        const error = new Error("deferred constraint rejected commit");
        error.code = "23514";
        error.severity = "ERROR";
        throw error;
      }
      if (sql.startsWith("SELECT role FROM tenant_memberships")) {
        return { rows: [{ role: principal.role }] };
      }
      if (sql.startsWith("SELECT status FROM tenants")) {
        return { rows: [{ status: "active" }] };
      }
      return { rows: [] };
    },
    release(error) { released = true; releaseError = error ?? null; }
  };
  const repository = createPostgresRepository({ pool: { async connect() { return client; } } });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => "work completed"),
    error => error.code === "23514" && error.message === "deferred constraint rejected commit"
  );
  assert.equal(calls.filter(sql => sql === "COMMIT").length, 1);
  assert.equal(calls.filter(sql => sql === "ROLLBACK").length, 1);
  assert.equal(released, true);
  assert.equal(releaseError, null);
});


test("cancels only a pending tenant-scoped follow-up task with a version guard", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await repository.withTenantTransaction(principal, async tx => {
    await tx.cancelFollowUpTask(
      "aaaaaaaa-0000-4000-8000-000000000002",
      4,
      { updatedAt: "2026-12-27T09:00:00.000Z", version: 5 }
    );
  });
  const update = fake.calls.find(call => call.sql.startsWith("UPDATE follow_up_tasks SET status = 'cancelled'"));
  assert.ok(update);
  assert.match(update.sql, /tenant_id = \$1 AND id = \$2 AND version = \$3 AND status = 'pending'/);
  assert.deepEqual(update.values, [
    principal.tenantId,
    "aaaaaaaa-0000-4000-8000-000000000002",
    4,
    "2026-12-27T09:00:00.000Z",
    5
  ]);
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
});


test("follow-up cancellation, activity and audit remain atomic when the audit write fails", async () => {
  const fake = fakePool({ failOn: "INSERT INTO audit_events" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.cancelFollowUpTask(
      "aaaaaaaa-0000-4000-8000-000000000002",
      1,
      { updatedAt: "2026-12-27T09:00:00.000Z", version: 2 }
    );
    await tx.appendActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000003",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      eventType: "follow_up_task.cancelled",
      summary: "Follow-up task cancelled: Call customer",
      metadata: { taskId: "aaaaaaaa-0000-4000-8000-000000000002", version: 2 },
      occurredAt: "2026-12-27T09:00:00.000Z"
    });
    await tx.appendAudit({
      id: "aaaaaaaa-0000-4000-8000-000000000004",
      entityType: "follow_up_task",
      entityId: "aaaaaaaa-0000-4000-8000-000000000002",
      action: "follow_up_task.cancelled",
      occurredAt: "2026-12-27T09:00:00.000Z",
      metadata: { enquiryId: "aaaaaaaa-0000-4000-8000-000000000001", version: 2 }
    });
  }), /simulated database failure/);
  assert.ok(fake.calls.some(call => call.sql.startsWith("UPDATE follow_up_tasks SET status = 'cancelled'")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO audit_events")));
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});


test("quote repository methods use a complete, defined PostgreSQL projection", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await repository.withTenantTransaction(principal, async tx => {
    const quote = {
      id: "aaaaaaaa-0000-4000-8000-000000000010",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      reference: "CP-001",
      description: "Office cleaning",
      amountMinor: 12500,
      expiresAt: "2027-01-31T23:59:59.000Z",
      createdAt: "2026-12-27T12:00:00.000Z",
      updatedAt: "2026-12-27T12:00:00.000Z"
    };
    await tx.insertQuote(quote);
    await tx.getQuote(quote.id);
    await tx.listQuotes({ enquiryId: quote.enquiryId, status: "draft", limit: 25 });
    await tx.listDueQuotes({ asOf: "2026-12-27T12:02:00.000Z", limit: 25 });
    await tx.updateQuote(quote.id, 1, {
      status: "issued",
      issuedAt: "2026-12-27T12:01:00.000Z",
      decidedAt: null,
      supersededAt: null,
      updatedAt: "2026-12-27T12:01:00.000Z",
      version: 2
    });
  });
  const quoteCalls = fake.calls.filter(call => call.sql.includes("quotes"));
  assert.equal(quoteCalls.length, 5);
  for (const call of quoteCalls) {
    assert.match(call.sql, /amount_minor/);
    assert.match(call.sql, /issued_at/);
    assert.match(call.sql, /expires_at/);
    assert.match(call.sql, /decided_at/);
    assert.match(call.sql, /superseded_at/);
    assert.match(call.sql, /created_by/);
    assert.match(call.sql, /version/);
  }
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
});


test("quote expiry update, activity and audit share one rollback boundary", async () => {
  const fake = fakePool({ failOn: "INSERT INTO audit_events" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.listDueQuotes({ asOf: "2026-12-27T13:00:00.000Z", limit: 10 });
    await tx.updateQuote(
      "aaaaaaaa-0000-4000-8000-000000000010",
      2,
      {
        status: "expired",
        issuedAt: "2026-12-26T12:00:00.000Z",
        decidedAt: null,
        updatedAt: "2026-12-27T13:00:00.000Z",
        version: 3
      }
    );
    await tx.appendActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000011",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      eventType: "quote.expired",
      summary: "Quotation expired: CP-001",
      metadata: { quoteId: "aaaaaaaa-0000-4000-8000-000000000010", version: 3 },
      occurredAt: "2026-12-27T13:00:00.000Z"
    });
    await tx.appendAudit({
      id: "aaaaaaaa-0000-4000-8000-000000000012",
      entityType: "quote",
      entityId: "aaaaaaaa-0000-4000-8000-000000000010",
      action: "quote.expired",
      occurredAt: "2026-12-27T13:00:00.000Z",
      metadata: { enquiryId: "aaaaaaaa-0000-4000-8000-000000000001", version: 3 }
    });
  }), /simulated database failure/);
  assert.ok(fake.calls.some(call => call.sql.includes("FOR UPDATE")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("UPDATE quotes")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO audit_events")));
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});


test("invoice and payment repository methods are tenant-scoped and lock invoices for financial writes", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  const invoiceId = "aaaaaaaa-0000-4000-8000-000000000020";
  const enquiryId = "aaaaaaaa-0000-4000-8000-000000000001";
  const paymentId = "aaaaaaaa-0000-4000-8000-000000000030";
  await repository.withTenantTransaction(principal, async tx => {
    await tx.insertInvoice({
      id: invoiceId, enquiryId, quoteId: null, reference: "INV-001",
      description: "Office cleaning", amountMinor: 12500, dueAt: null,
      createdAt: "2026-12-27T12:00:00.000Z", updatedAt: "2026-12-27T12:00:00.000Z"
    });
    await tx.getInvoice(invoiceId, { forUpdate: true });
    await tx.listInvoices({ enquiryId, status: "issued", limit: 25 });
    await tx.insertInvoicePayment({
      id: paymentId, invoiceId, entryType: "receipt", amountMinor: 5000,
      reference: "BANK-001", paymentMethod: "bank_transfer", reversalOfPaymentId: null,
      receivedAt: "2026-12-27T13:00:00.000Z"
    });
    await tx.listInvoicePayments(invoiceId);
    await tx.updateInvoice(invoiceId, 1, {
      status: "partially_paid", issuedAt: "2026-12-27T12:30:00.000Z",
      updatedAt: "2026-12-27T13:00:00.000Z", version: 2
    });
  });
  const invoiceCalls = fake.calls.filter(call => call.sql.includes("invoices"));
  assert.equal(invoiceCalls.length, 4);
  for (const call of invoiceCalls) {
    assert.match(call.sql, /tenant_id/);
    if (call.sql.startsWith("INSERT INTO invoices")) assert.equal(call.values[1], principal.tenantId);
    else assert.match(call.sql, /tenant_id=\$1/);
  }
  assert.ok(invoiceCalls.some(call => call.sql.includes("FOR UPDATE")));
  const paymentCalls = fake.calls.filter(call => call.sql.includes("invoice_payments"));
  assert.equal(paymentCalls.length, 2);
  for (const call of paymentCalls) {
    assert.match(call.sql, /tenant_id/);
    if (call.sql.startsWith("INSERT INTO invoice_payments")) assert.equal(call.values[1], principal.tenantId);
    else assert.match(call.sql, /tenant_id=\$1/);
  }
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO invoice_payments")));
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
});

test("invoice, payment, activity and audit writes share one rollback boundary", async () => {
  const fake = fakePool({ failOn: "INSERT INTO audit_events" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.insertInvoice({
      id: "aaaaaaaa-0000-4000-8000-000000000020",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      reference: "INV-002", description: "Office cleaning", amountMinor: 12500,
      dueAt: null, createdAt: "2026-12-27T12:00:00.000Z", updatedAt: "2026-12-27T12:00:00.000Z"
    });
    await tx.insertInvoicePayment({
      id: "aaaaaaaa-0000-4000-8000-000000000030",
      invoiceId: "aaaaaaaa-0000-4000-8000-000000000020",
      entryType: "receipt", amountMinor: 5000, reference: null, paymentMethod: null,
      reversalOfPaymentId: null, receivedAt: "2026-12-27T13:00:00.000Z"
    });
    await tx.appendActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000031",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      eventType: "invoice.payment_received", summary: "Payment received",
      metadata: {}, occurredAt: "2026-12-27T13:00:00.000Z"
    });
    await tx.appendAudit({
      id: "aaaaaaaa-0000-4000-8000-000000000032",
      entityType: "invoice_payment",
      entityId: "aaaaaaaa-0000-4000-8000-000000000030",
      action: "invoice.payment_received", occurredAt: "2026-12-27T13:00:00.000Z",
      metadata: {}
    });
  }), /simulated database failure/);
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO invoices")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO invoice_payments")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO audit_events")));
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
});


test("commercial summary uses one tenant-scoped aggregate across pipeline and cash ledger", async () => {
  const summary = {
    enquiry_count: "8", accepted_quote_count: "3", accepted_enquiry_count: "2",
    accepted_quote_value_minor: "25000", invoice_count: "2",
    invoiced_value_minor: "18000", gross_receipts_minor: "12000",
    refunds_minor: "2000", net_collected_minor: "10000", outstanding_minor: "8000"
  };
  const fake = fakePool({ commercialSummary: summary });
  const repository = createPostgresRepository({ pool: fake.pool });
  const result = await repository.withTenantTransaction(principal, tx => tx.getCommercialSummary());
  assert.deepEqual(result, summary);
  const query = fake.calls.find(call => call.sql.includes("AS enquiry_count"));
  assert.ok(query);
  assert.deepEqual(query.values, [principal.tenantId]);
  for (const table of ["enquiries", "quotes", "invoices", "invoice_payments"]) {
    assert.ok(query.sql.includes(table), "aggregate includes " + table);
  }
  assert.ok(query.sql.includes("entry_type='receipt'"));
  assert.ok(query.sql.includes("entry_type='refund'"));
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
});

test("payment idempotency claims are tenant-scoped, locked and settled against a payment", async () => {
  const paymentId = "aaaaaaaa-0000-4000-8000-000000000030";
  const invoiceId = "aaaaaaaa-0000-4000-8000-000000000020";
  const claim = { tenant_id: principal.tenantId, idempotency_key: "receipt-key-001",
    request_hash: "a".repeat(64), invoice_id: invoiceId, entry_type: "receipt", payment_id: null };
  const fake = fakePool({ paymentClaim: claim, paymentSettlement: true });
  const repository = createPostgresRepository({ pool: fake.pool });
  await repository.withTenantTransaction(principal, async tx => {
    const result = await tx.claimInvoicePaymentIdempotency({ idempotencyKey: claim.idempotency_key,
      requestHash: claim.request_hash, invoiceId, entryType: "receipt" });
    assert.equal(result.tenantId, principal.tenantId);
    assert.equal(result.paymentId, null);
    assert.equal(result.requestHash, claim.request_hash);
    assert.equal(await tx.completeInvoicePaymentIdempotency(claim.idempotency_key, paymentId), true);
  });
  const insert = fake.calls.find(call => call.sql.startsWith("INSERT INTO invoice_payment_idempotency"));
  assert.ok(insert);
  assert.match(insert.sql, /ON CONFLICT/);
  assert.deepEqual(insert.values, [principal.tenantId, claim.idempotency_key, claim.request_hash, invoiceId, "receipt", principal.userId]);
  const select = fake.calls.find(call => call.sql.startsWith("SELECT tenant_id,idempotency_key,request_hash,invoice_id,entry_type,payment_id"));
  assert.ok(select);
  assert.match(select.sql, /FOR UPDATE/);
  assert.deepEqual(select.values, [principal.tenantId, claim.idempotency_key]);
  const settle = fake.calls.find(call => call.sql.startsWith("UPDATE invoice_payment_idempotency"));
  assert.ok(settle);
  assert.match(settle.sql, /payment_id IS NULL RETURNING payment_id/);
  assert.deepEqual(settle.values, [principal.tenantId, claim.idempotency_key, paymentId]);
});

test("commercial reporting aggregates the tenant payment ledger once for all cash measures", async () => {
  const fake = fakePool({ commercialSummary: {
    enquiry_count: "0", accepted_quote_count: "0", accepted_enquiry_count: "0",
    accepted_quote_value_minor: "0", invoice_count: "0", invoiced_value_minor: "0",
    gross_receipts_minor: "0", refunds_minor: "0", net_collected_minor: "0", outstanding_minor: "0"
  } });
  const repository = createPostgresRepository({ pool: fake.pool });
  await repository.withTenantTransaction(principal, tx => tx.getCommercialSummary());
  const aggregate = fake.calls.find(call => call.sql.includes("AS enquiry_count"));
  assert.ok(aggregate, "commercial summary SQL must execute");
  assert.match(aggregate.sql, /WITH payment_by_invoice AS/);
  assert.equal((aggregate.sql.match(/FROM invoice_payments/g) ?? []).length, 1,
    "gross receipts, refunds, net collected and outstanding must share one tenant-scoped ledger aggregation");
  assert.match(aggregate.sql, /WHERE tenant_id=\$1/);
  assert.match(aggregate.sql, /GROUP BY invoice_id/);
});
