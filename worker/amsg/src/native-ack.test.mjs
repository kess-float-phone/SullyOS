import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
// Run from a repository checkout with dependencies installed: node --test worker/amsg/src/native-ack.test.mjs
// AMSG_DEPS optionally points to an isolated directory of the same pinned packages.
const packageSpecifier = (name) => process.env.AMSG_DEPS
  ? pathToFileURL(resolve(process.env.AMSG_DEPS, name, 'dist/index.mjs')).href
  : '@rei-standard/' + name;
const { ReiClient } = await import(packageSpecifier('amsg-client'));
const { createSingleUserServer } = await import(packageSpecifier('amsg-server'));

test('group ACK preserves native SDK and checks current deployment before SQLite mutation', async (t) => {
 const db = new DatabaseSync(':memory:');
 db.exec('CREATE TABLE receipts (owner TEXT, id TEXT, ack INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,id))');
 t.after(()=>db.close());
 const owner = '11111111-1111-4111-8111-111111111111';
 const other = '22222222-2222-4222-8222-222222222222';
 const gid = (d, group, round) => 'instant-group:v1:' + JSON.stringify([d,group,round]);
 const alpha = gid('fixture-A','group','round'), beta = gid('fixture-B','group','round'), dm='fixture-private';
 const add = db.prepare('INSERT INTO receipts(owner,id) VALUES(?,?)');
 for(const id of [alpha,beta,dm]) {add.run(owner,id);add.run(other,id);}
 const acked = (id,who=owner) => db.prepare('SELECT ack FROM receipts WHERE owner=? AND id=?').get(who,id).ack;
 function make(deployment) {
  return createSingleUserServer({
   masterKey:'01'.repeat(32),serverToken:'fixture-token', db: {
    async ackOutboxMessages(user, ids) {
     // Proposed adapter guard: validate whole batch before calling the existing mutation.
     for (const id of ids) if(id.startsWith('instant-group:')) {
      const prefix='instant-group:v1:';
      const parts=id.startsWith(prefix)?JSON.parse(id.slice(prefix.length)):null;
      if(!deployment||!Array.isArray(parts)||parts.length!==3||
         !parts.every(x=>typeof x==='string'&&x.length>0)||
         parts[0]!==deployment||gid(...parts)!==id) throw new Error('fixture deployment mismatch');
     }
     const update = db.prepare('UPDATE receipts SET ack=1 WHERE owner=? AND id=? AND ack=0');
     return ids.reduce((n,id)=>n+update.run(user,id).changes,0);
    }
   }
  });
 }
 const A=make('fixture-A'), B=make('fixture-B'), noIdentity=make(null);
 let selected=A;
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async (url,init)=>{
  const requestUrl=new URL(url);
  assert.equal(requestUrl.origin,'https://fixture.invalid');
  const headers=Object.fromEntries(new Headers(init.headers));
  try {
   const result=requestUrl.pathname==='/get-user-key' ? await selected.handlers.getUserKey.GET(url,headers) : await selected.handlers.outbox.POST(headers,init.body);
   return Response.json(result.body,{status:result.status});
  } catch(error) {
   if(error.message!=='fixture deployment mismatch') throw error;
   return Response.json({success:false,error:{code:'DEPLOYMENT_MISMATCH'}},{status:409});
  }
 };
 const client = new ReiClient({baseUrl:'https://fixture.invalid',userId:owner,serverToken:'fixture-token'});
 await client.init();
 await t.test('same URL swaps to another deployment before ACK; nothing is written', async()=>{
  selected=B;
  assert.equal((await client.ackOutbox([alpha,dm])).error.code,'DEPLOYMENT_MISMATCH');
  assert.equal(acked(alpha),0); assert.equal(acked(dm),0);
 });
 await t.test('no authoritative identity leaves group ACK pending',async()=>{
  selected=noIdentity;
  assert.equal((await client.ackOutbox([alpha])).success,false); assert.equal(acked(alpha),0);
 });
 await t.test('original deployment ACK then repeats idempotently',async()=>{
  selected=A;
  assert.equal((await client.ackOutbox([alpha])).data.acked,1);
  assert.equal((await client.ackOutbox([alpha])).data.acked,0);
  assert.equal(acked(alpha),1); assert.equal(acked(alpha,other),0); assert.equal(acked(beta),0);
 });
 await t.test('native private ACK is unchanged when no group identity is configured',async()=>{
  selected=noIdentity;
  assert.equal((await client.ackOutbox([dm])).data.acked,1);
  assert.equal(acked(dm),1); assert.equal(acked(dm,other),0);
 });
});
