import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// This is a contract fixture, not the production source of deployment identity.
const mod = n => process.env.AMSG_DEPS
  ? pathToFileURL(resolve(process.env.AMSG_DEPS,n,'dist/index.mjs')).href : '@rei-standard/'+n;
const { ReiClient } = await import(mod('amsg-client'));
const { createSingleUserServer, deriveUserEncryptionKey, decryptPayload, encryptPayload, encryptForStorage } = await import(mod('amsg-server'));

test('existing SDK preserves the encrypted identity on each page; group replay fails closed', async (t) => {
 const owner = '11111111-1111-4111-8111-111111111111';
 const origin = 'https://fixture.invalid';
 const masterKey = '01'.repeat(32);
 const serverToken = 'fixture';
 const key = await deriveUserEncryptionKey(owner,masterKey);
 const rows = await Promise.all([1,2].map(async id=>({
  id, message_id:'fixture-'+id, task_uuid:'fixture-round-'+id, created_at:id,
  payload:await encryptForStorage(JSON.stringify({resultKind:'instant-group-text'}),key)
 })));
 const native = createSingleUserServer({
  masterKey, serverToken, db: { async listUnackedOutbox(user,since,limit) {
   assert.equal(user,owner); return rows.filter(row=>row.id>since).slice(0,limit);
  }}
 });
 const oldFetch = globalThis.fetch;
 t.after(()=>{globalThis.fetch=oldFetch;});
 let first='fixture-A',second='fixture-A',encrypted=true;
 const stored=[];
 globalThis.fetch=async (url,init)=>{
  const req=new URL(url); assert.equal(req.origin,origin);
  const headers=Object.fromEntries(new Headers(init.headers));
  if(req.pathname==='/get-user-key') {
   const r=await native.handlers.getUserKey.GET(url,headers); return Response.json(r.body,{status:r.status});
  }
  const r=await native.handlers.outbox.GET(url,headers);
  if(!r.body?.success) return Response.json(r.body,{status:r.status});
  const proof=Number(req.searchParams.get('since')??0)>0?second:first;
  // Test only: model the full encrypted contract while upstream handler has no hook.
  const data={...await decryptPayload(r.body.data,key),...(proof?{deploymentId:proof}:{})};
  return Response.json(encrypted?{...r.body,data:await encryptPayload(data,key)}:{success:true,data},{status:r.status});
 };
 const client=new ReiClient({baseUrl:origin,userId:owner,serverToken}); await client.init();
 const binding=Object.freeze({client,deploymentId:'fixture-A'});
 const read=async (since)=>{
  const result=await binding.client.getOutbox({since,limit:1});
  if(result?.success!==true||result.encrypted!==true||result.data?.deploymentId!==binding.deploymentId) return false;
  stored.push(...result.data.entries.map(e=>e.messageId));
  return true;
 };
 await t.test('matching pages and the empty terminating page carry proof',async()=>{
  assert.equal(await read(0),true);assert.equal(await read(1),true);assert.equal(await read(2),true);
  assert.deepEqual(stored.splice(0),['fixture-1','fixture-2']);
 });
 await t.test('same URL switch on second page stops group replay',async()=>{
  second='fixture-B';
  assert.equal(await read(0),true); assert.equal(await read(1),false);
  assert.deepEqual(stored.splice(0),['fixture-1']);
 });
 await t.test('no proof and plaintext both stop before any storage',async()=>{
  first=null; assert.equal(await read(0),false);
  first='fixture-A'; encrypted=false; assert.equal(await read(0),false);
  assert.deepEqual(stored,[]);
 });
});
