import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Offline proposal only. No Workers configuration, routing or flag is changed.
const specifier = (name) => process.env.AMSG_DEPS
  ? pathToFileURL(resolve(process.env.AMSG_DEPS, name, 'dist/index.mjs')).href
  : '@rei-standard/' + name;
const { ReiClient } = await import(specifier('amsg-client'));
const { createSingleUserServer } = await import(specifier('amsg-server'));
const DEPLOYMENT_PREFIX = 'sully-instant-group-deployment:';
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const idA = '11111111-1111-4111-8111-111111111111', idB = '22222222-2222-4222-8222-222222222222';
const owner = '33333333-3333-4333-8333-333333333333';
async function bind(client) {
  await client.init();
  const info = await client.getCapabilities();
  const fields = info?.features.filter(x=>typeof x==='string' && x.startsWith(DEPLOYMENT_PREFIX)) ?? [];
  const candidate = fields.length === 1 ? fields[0].slice(DEPLOYMENT_PREFIX.length) : '';
  return VALID_ID.test(candidate) ? Object.freeze({ client, deploymentId:candidate }) : null;
}
test('native capabilities can carry a scoped deployment ID without a new SDK route', async (t) => {
 const oldFetch = globalThis.fetch;
 t.after(()=>{ globalThis.fetch = oldFetch; });
 let serverToken='fixture-token', deploymentId=idA, extraProof=null, identityEnabled=true;
 const reqs = [];
 const client=(serverToken)=>new ReiClient({baseUrl:'https://fixture.invalid',userId:owner,serverToken});
 globalThis.fetch=async (url, init)=>{
   const route=new URL(url).pathname;
   const headers=Object.fromEntries(new Headers(init.headers));
   const native=createSingleUserServer({db:{},masterKey:'01'.repeat(32),serverToken});
   reqs.push(route);
   const result=route==='/get-user-key' ? await native.handlers.getUserKey.GET(url,headers) : await native.handlers.capabilities.GET(url,headers);
   const authProof = identityEnabled && route==='/capabilities' && result.status===200 && result.body.success===true
     && typeof serverToken==='string' && serverToken.length>0 && VALID_ID.test(deploymentId);
   const body=authProof ? {...result.body,features:[...result.body.features,DEPLOYMENT_PREFIX+deploymentId,...(extraProof ? [extraProof] : [])]} : result.body;
   return Response.json(body,{status:result.status,headers:{'Cache-Control':'no-store'}});
 };
 await t.test('init and capabilities bind one client, preserving old snapshot after a change',async()=>{
  const same=client(serverToken);
  const a=await bind(same);
  assert.deepEqual(reqs,['/get-user-key','/capabilities']); assert.equal(a.client,same); assert.equal(a.deploymentId,idA);
  deploymentId=idB;
  const fresh=client(serverToken), b=await bind(fresh);
  assert.equal(b.client,fresh); assert.equal(b.deploymentId,idB); assert.equal(a.deploymentId,idA); assert.notEqual(a.client,b.client);
 });
 await t.test('wrong credential rejected by native handler',async()=>{
  await assert.rejects(bind(client('fixture-wrong')));
  await assert.rejects(client('fixture-wrong').getCapabilities());
 });
 await t.test('legacy server with no configured token publishes no identity',async()=>{
  serverToken=''; assert.equal(await bind(client('')),null);
 });
 await t.test('configured identity is not advertised until the isolated feature is enabled',async()=>{
  serverToken='fixture-token'; identityEnabled=false;
  assert.equal(await bind(client(serverToken)),null);
  identityEnabled=true;
  assert.equal((await bind(client(serverToken))).deploymentId,idB);
 });
 await t.test('missing or duplicate proof does not create a usable binding',async()=>{
  serverToken='fixture-token'; deploymentId=''; assert.equal(await bind(client(serverToken)),null);
  deploymentId=idA; extraProof=DEPLOYMENT_PREFIX+idB; assert.equal(await bind(client(serverToken)),null);
 });
});
