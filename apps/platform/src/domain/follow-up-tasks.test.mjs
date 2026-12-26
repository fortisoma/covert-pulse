import test from "node:test";
import assert from "node:assert/strict";
import { createFollowUpService } from "./follow-up-tasks.mjs";

function fixture() {
  const enquiries = new Map(), tasks = new Map(), activities = [], audit = [];
  const repository = {
    async withTenantTransaction(principal, work) {
      const tx = {
        async getEnquiry(id) { const row=enquiries.get(id); return row?.tenantId===principal.tenantId ? {...row}:null; },
        async insertFollowUpTask(row) { if (row.tenantId!==principal.tenantId) throw Error("tenant mismatch"); tasks.set(row.id,{...row}); },
        async getFollowUpTask(id) { const row=tasks.get(id); return row?.tenantId===principal.tenantId ? {...row}:null; },
        async listFollowUpTasks({enquiryId,status,limit}) { return [...tasks.values()].filter(x=>x.tenantId===principal.tenantId&&(!enquiryId||x.enquiryId===enquiryId)&&(!status||x.status===status)).slice(0,limit).map(x=>({...x})); },
        async completeFollowUpTask(id,version,patch) { const row=tasks.get(id); if(!row||row.tenantId!==principal.tenantId||row.version!==version)return null; const next={...row,...patch};tasks.set(id,next);return {...next}; },
        async appendActivity(row) { if(row.tenantId!==principal.tenantId)throw Error("tenant mismatch");activities.push({...row, activityType: row.eventType}); },
        async listActivity({enquiryId,limit}) { return activities.filter(x=>x.tenantId===principal.tenantId&&x.enquiryId===enquiryId).slice(-limit).reverse().map(x=>({...x})); },
        async appendAudit(row) { if(row.tenantId!==principal.tenantId)throw Error("tenant mismatch");audit.push({...row}); }
      };
      return work(tx);
    }
  };
  enquiries.set("enq-a",{id:"enq-a",tenantId:"tenant-a"});
  let id=0;
  const service=createFollowUpService({repository,clock:()=>new Date("2026-12-26T12:00:00.000Z"),idFactory:()=> "id-"+(++id)});
  return {service,tasks,activities,audit};
}
const owner={userId:"user-a",tenantId:"tenant-a",role:"tenant_owner"};
const other={userId:"user-b",tenantId:"tenant-b",role:"tenant_owner"};
test("creates a tenant-scoped task and atomically records activity and audit",async()=>{
 const {service,tasks,activities,audit}=fixture();
 const task=await service.create(owner,{enquiryId:"enq-a",title:"Call customer",dueAt:"2026-12-27T09:00:00Z"});
 assert.equal(task.assignedToUserId,owner.userId);assert.equal(task.status,"pending");
 assert.equal(tasks.size,1);assert.equal(activities[0].actorUserId,owner.userId);
 assert.equal(audit[0].action,"follow_up_task.created");
});
test("rejects invalid dates and unknown or cross-tenant enquiries",async()=>{
 const {service}=fixture();
 await assert.rejects(service.create(owner,{enquiryId:"enq-a",title:"Call",dueAt:"not-a-date"}),e=>e.code==="VALIDATION_ERROR");
 await assert.rejects(service.create(other,{enquiryId:"enq-a",title:"Call",dueAt:"2026-12-27T09:00:00Z"}),e=>e.code==="NOT_FOUND");
});
test("completes once with optimistic concurrency and records timeline activity",async()=>{
 const {service,activities,audit}=fixture();
 const task=await service.create(owner,{enquiryId:"enq-a",title:"Send quote",dueAt:"2026-12-27T09:00:00Z"});
 const done=await service.complete(owner,{taskId:task.id,expectedVersion:1});
 assert.equal(done.status,"completed");assert.equal(done.version,2);
 assert.equal(activities.at(-1).activityType,"follow_up_task.completed");
 assert.equal(audit.at(-1).action,"follow_up_task.completed");
 await assert.rejects(service.complete(owner,{taskId:task.id,expectedVersion:2}),e=>e.code==="INVALID_TASK_STATE");
});
test("rejects stale task updates and prevents read-only completion",async()=>{
 const {service}=fixture();const task=await service.create(owner,{enquiryId:"enq-a",title:"Call",dueAt:"2026-12-27T09:00:00Z"});
 await assert.rejects(service.complete(owner,{taskId:task.id,expectedVersion:2}),e=>e.code==="VERSION_CONFLICT");
 await assert.rejects(service.complete({...owner,role:"read_only"},{taskId:task.id,expectedVersion:1}),e=>e.code==="FORBIDDEN");
});
test("timeline is enquiry-scoped and tenant-isolated",async()=>{
 const {service}=fixture();const task=await service.create(owner,{enquiryId:"enq-a",title:"Call",dueAt:"2026-12-27T09:00:00Z"});
 assert.equal((await service.timeline(owner,"enq-a")).length,1);
 assert.deepEqual(await service.list(other),[]);
 await assert.rejects(service.timeline(other,"enq-a"),e=>e.code==="NOT_FOUND");
 assert.equal((await service.list(owner,{enquiryId:"enq-a"}))[0].id,task.id);
});

test("does not allow assignment outside the verified member until team assignment is enabled",async()=>{
 const {service}=fixture();
 await assert.rejects(
   service.create(owner,{enquiryId:"enq-a",title:"Delegate call",dueAt:"2026-12-27T09:00:00Z",assignedToUserId:"another-member"}),
   e=>e.code==="ASSIGNMENT_NOT_AVAILABLE"
 );
});
