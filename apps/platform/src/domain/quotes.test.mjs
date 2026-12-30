import test from "node:test";import assert from "node:assert/strict";import{createQuoteService}from"./quotes.mjs";
const owner={tenantId:"tenant-a",userId:"user-a",role:"tenant_owner"},other={tenantId:"tenant-b",userId:"user-b",role:"tenant_owner"};
function fixture(){const quotes=new Map(),audit=[],activity=[];let n=0,now="2026-12-27T12:00:00Z",enquiryStatus="contacted";const repository={async withTenantTransaction(p,work){const tx={async getEnquiry(id){return id==="enquiry-a"&&p.tenantId==="tenant-a"?{id,status:enquiryStatus}:null;},async insertQuote(q){quotes.set(q.id,{...q});},async getQuote(id){const q=quotes.get(id);return q?.tenantId===p.tenantId?{...q}:null;},async listQuotes({enquiryId,status,limit}){return[...quotes.values()].filter(q=>q.tenantId===p.tenantId&&(!enquiryId||q.enquiryId===enquiryId)&&(!status||q.status===status)).slice(0,limit);},async listDueQuotes({asOf,limit}){return[...quotes.values()].filter(q=>q.tenantId===p.tenantId&&q.status==="issued"&&q.expiresAt&&new Date(q.expiresAt)<=new Date(asOf)).sort((a,b)=>a.expiresAt.localeCompare(b.expiresAt)).slice(0,limit);},async updateQuote(id,v,patch){const q=quotes.get(id);if(!q||q.tenantId!==p.tenantId||q.version!==v)return null;const u={...q,...patch};quotes.set(id,u);return{...u};},async appendActivity(x){activity.push(x);},async appendAudit(x){audit.push(x);}};return work(tx);}};return{service:createQuoteService({repository,clock:()=>new Date(now),idFactory:()=>"q-"+(++n)}),audit,activity,setNow(value){now=value;},setEnquiryStatus(value){enquiryStatus=value;}};}
test("creates a GBP draft with integer pence and activity/audit",async()=>{const f=fixture(),q=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"CP-001",description:"Office cleaning",amountMinor:125050});assert.equal(q.currency,"GBP");assert.equal(q.status,"draft");assert.equal(q.amountMinor,125050);assert.equal(f.activity[0].eventType,"quote.created");assert.equal(f.audit[0].action,"quote.created");});
test("refuses to create a draft quotation against a terminal enquiry",async()=>{const f=fixture();f.setEnquiryStatus("won");await assert.rejects(f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-CLOSED",description:"Work",amountMinor:100}),error=>error.code==="ENQUIRY_TERMINAL");assert.equal(f.activity.length,0);assert.equal(f.audit.length,0);});
test("refuses to issue or decide a quotation after its enquiry becomes terminal",async()=>{const issueFixture=fixture();const draft=await issueFixture.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-ISSUE-CLOSED",description:"Work",amountMinor:100});issueFixture.setEnquiryStatus("lost");await assert.rejects(issueFixture.service.issue(owner,{quoteId:draft.id,expectedVersion:1}),error=>error.code==="ENQUIRY_TERMINAL");assert.equal(issueFixture.activity.length,1);assert.equal(issueFixture.audit.length,1);
const decisionFixture=fixture();const q=await decisionFixture.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-DECIDE-CLOSED",description:"Work",amountMinor:100});await decisionFixture.service.issue(owner,{quoteId:q.id,expectedVersion:1});decisionFixture.setEnquiryStatus("disqualified");await assert.rejects(decisionFixture.service.decide(owner,{quoteId:q.id,expectedVersion:2,decision:"accepted"}),error=>error.code==="ENQUIRY_TERMINAL");assert.equal(decisionFixture.activity.at(-1).eventType,"quote.issued");assert.equal(decisionFixture.audit.at(-1).action,"quote.issued");});
test("rejects fractional pence and cross-tenant reads",async()=>{const f=fixture();await assert.rejects(f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q1",description:"Work",amountMinor:1.5}),/positive integer/);const q=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q2",description:"Work",amountMinor:100});await assert.rejects(f.service.get(other,q.id),/not found/);});
test("issues a quote and records accepted outcome with version guards",async()=>{const f=fixture(),q=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q3",description:"Work",amountMinor:50000});const issued=await f.service.issue(owner,{quoteId:q.id,expectedVersion:1});assert.equal(issued.status,"issued");const accepted=await f.service.decide(owner,{quoteId:q.id,expectedVersion:2,decision:"accepted"});assert.equal(accepted.status,"accepted");assert.equal(accepted.version,3);assert.equal(f.activity.at(-1).eventType,"quote.accepted");assert.equal(f.audit.at(-1).action,"quote.accepted");});
test("rejects stale versions, invalid transitions and read-only writes",async()=>{const f=fixture(),q=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q4",description:"Work",amountMinor:100});await assert.rejects(f.service.issue(owner,{quoteId:q.id,expectedVersion:2}),/changed/);await f.service.issue(owner,{quoteId:q.id,expectedVersion:1});await assert.rejects(f.service.issue(owner,{quoteId:q.id,expectedVersion:2}),/Only draft/);await assert.rejects(f.service.decide({...owner,role:"read_only"},{quoteId:q.id,expectedVersion:2,decision:"accepted"}),/cannot perform/);});


test("expires only due issued quotes and writes activity plus audit atomically",async()=>{
  const f=fixture();
  const due=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-DUE",description:"Work",amountMinor:100,expiresAt:"2026-12-27T12:30:00Z"});
  const future=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-FUTURE",description:"Work",amountMinor:200,expiresAt:"2027-01-26T12:00:00Z"});
  await f.service.issue(owner,{quoteId:due.id,expectedVersion:1});
  await f.service.issue(owner,{quoteId:future.id,expectedVersion:1});
  f.setNow("2026-12-27T13:00:00Z");
  const expired=await f.service.expireDue(owner,{limit:10});
  assert.equal(expired.length,1);
  assert.equal(expired[0].id,due.id);
  assert.equal(expired[0].status,"expired");
  assert.equal(expired[0].version,3);
  assert.equal((await f.service.get(owner,future.id)).status,"issued");
  assert.equal(f.activity.at(-1).eventType,"quote.expired");
  assert.equal(f.audit.at(-1).action,"quote.expired");
});

test("withdraws an issued quote with a version guard and audit evidence",async()=>{
  const f=fixture();
  const q=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-WITHDRAW",description:"Work",amountMinor:100});
  await f.service.issue(owner,{quoteId:q.id,expectedVersion:1});
  const withdrawn=await f.service.withdraw(owner,{quoteId:q.id,expectedVersion:2});
  assert.equal(withdrawn.status,"withdrawn");
  assert.equal(withdrawn.version,3);
  assert.equal(f.activity.at(-1).eventType,"quote.withdrawn");
  assert.equal(f.audit.at(-1).action,"quote.withdrawn");
  await assert.rejects(f.service.withdraw(owner,{quoteId:q.id,expectedVersion:3}),/Only issued/);
});


test("activity and audit metadata exclude user-entered quotation references",async()=>{
  const f=fixture();
  const reference="PRIVATE-QUOTE-REF-07123456789";
  const q=await f.service.create(owner,{enquiryId:"enquiry-a",reference,description:"Private scope",amountMinor:100});
  assert.equal(q.reference,reference);
  assert.equal(f.activity[0].summary,"Draft quotation created");
  assert.equal(JSON.stringify(f.activity).includes(reference),false);
  assert.equal(JSON.stringify(f.audit).includes(reference),false);
  await f.service.issue(owner,{quoteId:q.id,expectedVersion:1});
  await f.service.decide(owner,{quoteId:q.id,expectedVersion:2,decision:"accepted"});
  assert.equal(JSON.stringify(f.activity).includes(reference),false);
  assert.equal(JSON.stringify(f.audit).includes(reference),false);
});


test("supersedes draft and issued quotations with distinct lifecycle timestamps",async()=>{
  const f=fixture();
  const draft=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-SUPERSEDE-DRAFT",description:"Draft replacement",amountMinor:100});
  const supersededDraft=await f.service.supersede(owner,{quoteId:draft.id,expectedVersion:1});
  assert.equal(supersededDraft.status,"superseded");
  assert.equal(supersededDraft.issuedAt,null);
  assert.equal(supersededDraft.decidedAt,null);
  assert.equal(supersededDraft.supersededAt,"2026-12-27T12:00:00.000Z");
  assert.equal(supersededDraft.version,2);

  const issued=await f.service.create(owner,{enquiryId:"enquiry-a",reference:"Q-SUPERSEDE-ISSUED",description:"Issued replacement",amountMinor:200});
  await f.service.issue(owner,{quoteId:issued.id,expectedVersion:1});
  const supersededIssued=await f.service.supersede(owner,{quoteId:issued.id,expectedVersion:2});
  assert.equal(supersededIssued.status,"superseded");
  assert.ok(supersededIssued.issuedAt);
  assert.equal(supersededIssued.decidedAt,null);
  assert.equal(supersededIssued.supersededAt,"2026-12-27T12:00:00.000Z");
  assert.equal(supersededIssued.version,3);
  assert.equal(f.activity.at(-1).eventType,"quote.superseded");
  assert.equal(f.audit.at(-1).action,"quote.superseded");
  assert.equal((await f.service.list(owner,{status:"superseded"})).length,2);
  await assert.rejects(f.service.supersede(owner,{quoteId:issued.id,expectedVersion:3}),/Only draft or issued/);
});
