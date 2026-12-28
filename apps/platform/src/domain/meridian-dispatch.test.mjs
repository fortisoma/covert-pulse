import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchMeridianCommand } from './meridian-dispatch.mjs';
const principal = {tenantId:'tenant-a',userId:'user-a'};
const payload = {enquiryId:'e1',expectedVersion:1,idempotencyKey:'k1',action:'contact'};
test('dispatches once after authorization with trusted identity', async () => {
 let calls=0;
 const result=await dispatchMeridianCommand({principal,payload,authorize:async()=>true,transport:async command=>{calls++; assert.equal(command.tenantId,'tenant-a'); return {receiptId:'r1',secret:'discard'};}});
 assert.equal(calls,1); assert.deepEqual(result,{receiptId:'r1'}); assert.ok(Object.isFrozen(result));
});
test('never dispatches denied requests', async () => {
 let calls=0;
 await assert.rejects(dispatchMeridianCommand({principal,payload,authorize:async()=>false,transport:async()=>{calls++;}}));
 assert.equal(calls,0);
});
test('does not retry transport errors or accept malformed receipts', async () => {
 let calls=0;
 await assert.rejects(dispatchMeridianCommand({principal,payload,authorize:async()=>true,transport:async()=>{calls++; throw new Error('timeout');}}));
 assert.equal(calls,1);
 await assert.rejects(dispatchMeridianCommand({principal,payload,authorize:async()=>true,transport:async()=>({receiptId:' '})}));
});
