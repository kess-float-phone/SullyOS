import { writeLineProvider } from '../worker/line/src/provider';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../types';
import worker, { processBurstRows } from '../worker/line/src/index';
import { ensureSchema, claimInboxById, getSnapshot, insertOutbox, putSnapshot, setBotConfigFields } from '../worker/line/src/db';
import type { LineEnv, LineSnapshot } from '../worker/line/src/types';
import type { ParsedLineEvent } from '../worker/line/src/line-protocol';
import { DB, openDB } from './db';
import { buildLineSnapshot, syncLineMessages, migrateLegacyLineMirrors } from './lineSnapshot';
import { saveLineChannel, bindingVersion } from './lineChannel';
import { receipts, claim, receive, deleteLineReceiptDatabase, retainLineMemoryReplayBackup } from './lineReceipts';
import { deleteAllLineConversationMemories, deleteLineConversationMemory, excludeLineConversationMemories,
  includeLineConversationMemories, listLineChatRecord, listLineConversationMemories } from './lineConversationMemory';
import { buildChatRequestPayload } from './chatRequestPayload';
import { MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
import { processNewMessagesWithAutoArchive } from './memoryPalace/autoArchive';
import { lockMemoryForTurnRevision } from './memoryPalace/pipeline';
import { getReliableMemoryPalaceHighWaterMark, setReliableMemoryPalaceHighWaterMark } from './memoryPalace/highWaterMark';
import { SESSION_SPACE_ID } from './userSpaces';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const emb = { baseUrl:'https://embedding.invalid/v1', model:'fixture-vector', apiKey:'synthetic', dimensions:3 };
const llm = { baseUrl:'https://model.invalid/v1', model:'fixture-model', apiKey:'synthetic' };
const waterline = {preset:'custom',hotZoneSize:20,bufferThreshold:10} as const;
const bot = 'U' + 'a'.repeat(32);
const otherBot = 'U' + 'b'.repeat(32);
beforeEach(() => {
  if (globalThis.navigator?.locks) return;
  // Node 22 lacks Web Locks. Keep the browser fixture's same-name requests exclusive.
  const tails = new Map<string, Promise<unknown>>();
  type Grant<T> = (lock: Lock) => T | PromiseLike<T>;
  const request = <T>(name: string, optionsOrCallback: LockOptions | Grant<T>, callback?: Grant<T>) => {
    const run = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback!;
    const mode = typeof optionsOrCallback === 'function' ? 'exclusive' : optionsOrCallback.mode ?? 'exclusive';
    const task = (tails.get(name) ?? Promise.resolve()).then(() => run({ name, mode }));
    tails.set(name, task.catch(() => undefined));
    return task;
  };
  vi.stubGlobal('navigator', Object.create(globalThis.navigator ?? null, { locks: { value: { request } } }));
});
afterEach(()=>{ vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

async function setup(id:string) {
  const sqlite = new DatabaseSync(':memory:');
  const queued: ParsedLineEvent[] = [];
  let inboxTemporarilyUnavailable = false;
  const db = {
    prepare(sql:string) {
      if (inboxTemporarilyUnavailable && sql.includes('INSERT OR IGNORE INTO line_inbox')) throw Error('synthetic D1 interruption');
      const stmt = sqlite.prepare(sql);
      return {bind(...args:never[]) {return {
        run:async()=>({success:true,meta:{changes:stmt.run(...args).changes}}),
        all:async()=>({results:stmt.all(...args)}),
        first:async()=>stmt.get(...args) ?? null,
      };}};
    },
    exec:async(sql:string)=>sqlite.exec(sql),
  } as unknown as LineEnv['DB'];
  const owner='fixture-owner';
  const config={workerUrl:'https://worker.invalid',token:'synthetic',characterId:id,enabled:true};
  const env={DB:db,LINE_WORKER_TOKEN:config.token,LINE_CHANNEL_SECRET:'fixture',
    LINE_CHANNEL_ACCESS_TOKEN:'fixture',LINE_MEMORY_GENERATION:crypto.randomUUID(),
    LINE_BURST_QUIET_MS:'10',LINE_BURST_MAX_WAIT_MS:'20',
    LINE_PROVIDER_ALLOWED_ORIGINS:'https://fixture.example.org',
    LINE_PROVIDER_ENCRYPTION_KEY:btoa('1'.repeat(32)),
    LINE_QUEUE:{sendBatch:async(messages: {body: ParsedLineEvent}[])=>{ queued.push(...messages.map(item=>item.body)); }}} as unknown as LineEnv;
  const ctx={waitUntil(){},passThroughOnException(){}};
  await ensureSchema(db);
  await setBotConfigFields(db,{character_id:id,owner_user_id:owner,whitelist:['other']},Date.now());
  await writeLineProvider(env,id,{baseUrl:'https://fixture.example.org/v1',apiKey:'synthetic',model:'fixture'});
  await putSnapshot(db,{snapshotVersion:1,characterId:id,char:{id,name:'測試',systemPrompt:'測試',mountedWorldbooks:[]},dialogueApi:{model:'fixture'},user:{name:'測試者'},recentMessages:[]} as unknown as LineSnapshot,Date.now());
  const char={id,name:'測試',avatar:'',description:'',systemPrompt:'',memories:[],memoryPalaceEnabled:true,
    autoArchiveEnabled:true,contextRangeMode:'adaptive',memoryPalaceWaterline:waterline} as CharacterProfile;
  await DB.saveCharacter(char);
  saveLineChannel(config);
  const settings=(manualMaintenance=false)=>localStorage.setItem('os_memory_palace_config',JSON.stringify({embedding:emb,lightLLM:llm,manualMaintenance}));
  settings();
  const marker='合成事實 '+crypto.randomUUID()+'，我的備用雨傘收藏在玄關的金色陶罐裡。';
  const modelInputs:string[]=[];
  const mode={provider:false,vector:false,loseAck:false,lostResponse:false};
  const deliveries:string[]=[];
  const signed=async (eventId:string, source:Record<string,string>={type:'user',userId:owner}, text=marker,timestamp=Date.now(),
    destination?: string, queueOnly=false)=>{
    const body=JSON.stringify({destination,events:[{webhookEventId:eventId,type:'message',source,timestamp,
      replyToken:source.type==='group'||source.type==='room'?undefined:'fixture-reply',message:{type:'text',text,id:eventId}}]});
    queued.length = 0;
    inboxTemporarilyUnavailable = queueOnly;
    const res=await worker.fetch(new Request(config.workerUrl+'/line-webhook',{method:'POST',body,
      headers:{'x-line-signature':createHmac('sha256','fixture').update(body).digest('base64')}}),env,ctx)
      .finally(() => { inboxTemporarilyUnavailable = false; });
    expect(res.ok).toBe(true);
    if (queueOnly) {
      expect(sqlite.prepare('SELECT id FROM line_inbox WHERE id = ?').get(eventId)).toBeUndefined();
      expect(queued).toHaveLength(1);
      const ack = vi.fn(), retry = vi.fn();
      await worker.queue({ messages: [{body: queued[0], ack, retry}] } as unknown as Parameters<typeof worker.queue>[0], env, ctx);
      expect(ack).toHaveBeenCalledOnce();
      expect(retry).not.toHaveBeenCalled();
      return;
    }
    const row=await claimInboxById(db,eventId,Date.now());
    expect(row).toBeTruthy();
    const result=await processBurstRows(env,[row!],{fetchFn:async(url,init)=>{
      if(String(url).includes('fixture.example.org'))return Response.json({choices:[{message:{content:'合成回覆'}}]});
      deliveries.push(String(init?.body));
      return Response.json({});
    }});
    expect(result.ok,result.note).toBe(true);
  };
  const wire=async (url:string,init?:RequestInit)=>{
    const u=new URL(url);
    if(u.hostname==='fixture.example.org') return Response.json({choices:[{message:{content:'合成回覆'}}]});
    if(u.hostname==='api.line.me') return Response.json({});
    if(u.hostname==='worker.invalid'){
      if(u.pathname.endsWith('/ack') && mode.loseAck)throw Error('ACK lost');
      const res=await worker.fetch(new Request(url,init),env,ctx);
      if(u.pathname.endsWith('/ack') && mode.lostResponse)throw Error('ACK response lost');
      return res;
    }
    if(u.hostname==='model.invalid'){
      const input=JSON.parse(String(init?.body)).messages.at(-1).content;
      modelInputs.push(JSON.stringify(input));
      if(mode.provider)return Response.json({error:{message:'fixture failure'}},{status:401});
      const content=JSON.stringify(input).includes(marker)?marker:'普通對話的合成記憶';
      const items=[{content,room:'living_room',importance:9,mood:'neutral',valence:0,arousal:0,tags:['雨傘'],date:null}];
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(items)}}]});
    }
    if(u.hostname==='embedding.invalid'){
      if(mode.vector)throw Error('synthetic vector failure');
      return Response.json({data:JSON.parse(String(init?.body)).input.map((_:unknown,index:number)=>({index,embedding:[1,0,0]}))});
    }
    throw Error('unexpected origin');
  };
  vi.stubGlobal('fetch',wire);
  const replayFromRestoredWorker = (eventId: string) => {
    for (const [table, column] of [['line_inbox', 'id'], ['line_sent_log', 'inbox_id'], ['line_sync_outbox', 'line_event_id']])
      sqlite.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(eventId);
    env.LINE_MEMORY_GENERATION = crypto.randomUUID();
  };
  return {id,sqlite,db,char,config,env,marker,modelInputs,signed,mode,settings,wire,deliveries,
    jobs:()=>receipts(id),sync:()=>syncLineMessages(config,id), replayFromRestoredWorker};
}

it('signed owner DM -> committed receipt -> native external import -> private request -> ordinary archive',async()=>{
  const f=await setup('signed');
  const {id,marker,char}=f;
  await f.signed('evt');
  const row=f.sqlite.prepare("SELECT * FROM line_sync_outbox WHERE role='user'").get();
  expect(row.verified_kind).toBe('user');
  expect(row.memory_scope).toMatch(/^[0-9a-f]{64}$/);
  f.mode.loseAck=true;
  await expect(f.sync()).rejects.toThrow('ACK lost');
  expect((await f.jobs()).find(j=>j.state==='pending')).toMatchObject({eventId:'evt',outboxId:row.id,scope:row.memory_scope,text:marker});
  expect(f.modelInputs).toHaveLength(0);
  f.mode.loseAck=false;
  f.mode.lostResponse=true;
  await expect(f.sync()).rejects.toThrow('ACK response lost');
  expect(f.sqlite.prepare('SELECT count(*) n FROM line_sync_outbox WHERE synced=0').get().n).toBe(0);
  f.mode.lostResponse=false;
  await Promise.all([f.sync(),f.sync()]);
  expect(f.modelInputs).toHaveLength(1);
  expect(f.modelInputs[0]).toContain(marker);
  expect(f.modelInputs[0]).toContain('LINE 私訊');
  expect(f.modelInputs[0]).not.toContain('合成回覆');
  expect(await DB.getMessagesByCharId(id,true)).toEqual([]);
  expect(await getReliableMemoryPalaceHighWaterMark(id)).toBe(0);
  const nodes=await MemoryNodeDB.getByCharId(id);
  expect(nodes).toHaveLength(1);
  const node=nodes[0];
  expect(node.content).toBe(marker);
  expect(node.embedded).toBe(true);
  const vector=(await MemoryVectorDB.getAllByCharId(id)).find(v=>v.memoryId===node.id)!;
  expect(Array.from(vector.vector)).toEqual([1,0,0]);
  const receipt=(await f.jobs()).find(j=>j.state==='stored');
  expect(receipt?.nodes).toEqual([node.id]);
  expect(receipt?.text).toBeUndefined();
  console.log('verified event, local receipt, native node',receipt?.eventId,receipt?.outboxId,node.id);
  expect(JSON.stringify(await buildLineSnapshot({...char,memoryPalaceInjection:marker},
    {name:'測試者'} as never,llm as never))).not.toContain(marker);
  const question={charId:id,role:'user',type:'text',content:'下雨時該去哪裡找第二把傘？',timestamp:Date.now(),id:1} as const;
  const onRecallReceipt=vi.fn();
  const input={char:{...char,memories:[],refinedMemories:{},activeMemoryMonths:[],mountedWorldbooks:[
      {id:'sensitive',title:'sensitive',constant:false,key:['金色陶罐'],position:4 as const,content:'PRIVATE_TRIGGER'},
      {id:'normal',title:'normal',constant:false,key:['下雨'],position:4 as const,content:'ORDINARY_TRIGGER'}],memoryPalaceInjection:''},
    scene:'chat.private' as const,recallEntryPoint:'chat_app' as const,userProfile:{name:'測試者'} as never,
    groups:[],emojis:[],categories:[],contextLimit:20,historyMsgs:[question],
    realtimeConfig:{weatherEnabled:false,newsEnabled:false} as never,contextHighWaterMark:0,onRecallReceipt};
  const payload=await buildChatRequestPayload(input);
  expect(onRecallReceipt.mock.calls.flatMap(([ids])=>ids)).toContain(node.id);
  expect(payload.palaceRecall?.memoryPalaceInjection).toContain(marker);
  expect(JSON.stringify(payload.cleanedApiMessages)).not.toContain(marker);
  expect(JSON.stringify(payload.fullMessages)).toContain(marker);
  expect(JSON.stringify(payload.fullMessages)).not.toContain('PRIVATE_TRIGGER');
  expect(JSON.stringify(payload.fullMessages)).toContain('ORDINARY_TRIGGER');
  const other=await buildChatRequestPayload({...input,char:{...input.char,id:'other'},historyMsgs:[{...question,charId:'other'}]});
  expect(JSON.stringify(other.fullMessages)).not.toContain(marker);
  for(let i=0;i<31;i++)await DB.saveMessage({charId:id,role:'user',type:'text',content:'普通對話 '+i});
  const archived=await processNewMessagesWithAutoArchive([],id,char.name,emb,llm,'測試者',false,undefined,{waterline});
  expect(archived?.stored).toBe(1);
  expect(await getReliableMemoryPalaceHighWaterMark(id)).toBeGreaterThan(0);
  const after=await MemoryNodeDB.getByCharId(id);
  expect(after.filter(n=>n.content===marker).map(n=>n.id)).toEqual([node.id]);
  expect(after.some(n=>n.content==='普通對話的合成記憶')).toBe(true);
  expect(f.modelInputs.filter(s=>s.includes('LINE 私訊'))).toHaveLength(1);
  expect((await DB.getCharacter(id))?.memories.some(m=>m.summary.includes(marker))).toBe(false);
  await MemoryNodeDB.delete(node.id);
  await MemoryVectorDB.delete(node.id);
  expect(JSON.stringify((await buildChatRequestPayload(input)).fullMessages)).not.toContain(marker);
},30000);

it('only signed explicit owner text qualifies; group and room retain their own push targets',async()=>{
  const f=await setup('classification');
  const owner='fixture-owner';
  await f.signed('group',{type:'group',groupId:'G',userId:owner},'哥哥 群組訊息',undefined,bot);
  await f.signed('room',{type:'room',roomId:'R',userId:owner},'哥哥 多人訊息',undefined,bot);
  await f.signed('other',{type:'user',userId:'other'},undefined,undefined,bot);
  await f.signed('unknown',{userId:owner});
  await f.signed('bad',{type:'unexpected',userId:owner});
  await insertOutbox(f.db,{character_id:f.id,role:'user',content:f.marker,source:'line',line_event_id:'old',
    line_user_id:owner,created_at:Date.now()});
  expect(f.deliveries.slice(0,2).map(s=>JSON.parse(s).to)).toEqual(['G','R']);
  await f.sync();
  const jobs=await f.jobs();
  expect(jobs).toHaveLength(11);
  expect(jobs.every(j=>j.state==='excluded' && !j.text && !j.replayFingerprint)).toBe(true);
  expect(f.modelInputs).toEqual([]);
  expect(await DB.getMessagesByCharId(f.id,true)).toEqual([]);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual([]);
  f.env.LINE_MEMORY_GENERATION=undefined;
  await expect(f.sync()).rejects.toThrow('409');
});

it('manual and disabled stay pending; old mirrors above or below the archive boundary stay intact',async()=>{
  const f=await setup('legacy');
  await f.signed('old-event');
  f.settings(true);
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='pending')).toBe(true);
  f.settings();
  await DB.saveCharacter({...f.char,memoryPalaceEnabled:false});
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='pending')).toBe(true);
  const mid=await DB.saveMessageOnce('line:old-event:user',{charId:f.id,role:'user',type:'text',content:f.marker,
    metadata:{source:'line',lineEventId:'old-event'}});
  // Reproduce a pre-upgrade archive, with the same event already in the old chat table.
  for(let i=0;i<29;i++)await DB.saveMessage({charId:f.id,role:'user',type:'text',content:'舊對話 '+i});
  const run=await processNewMessagesWithAutoArchive([],f.id,f.char.name,emb,llm,'測試者',false,undefined,{waterline});
  expect(run?.stored).toBe(1);
  const original=await MemoryNodeDB.getByCharId(f.id);
  expect(original[0].content).toBe(f.marker);
  const mark=await getReliableMemoryPalaceHighWaterMark(f.id);
  expect(mark).toBeGreaterThanOrEqual(mid);
  f.modelInputs.length=0;
  await DB.saveMessageOnce('line:unprocessed:user',{charId:f.id,role:'user',type:'text',content:'unknown',metadata:{source:'line'}});
  await DB.saveCharacter({...await DB.getCharacter(f.id) as CharacterProfile,memoryPalaceEnabled:true});
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='legacy')).toBe(true);
  expect(await DB.getMessagesByCharId(f.id,true)).toHaveLength(31);
  expect(await getReliableMemoryPalaceHighWaterMark(f.id)).toBe(mark);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual(original);
  expect(f.modelInputs).toEqual([]);
});

it('revalidates remote and local epochs; identical delivery IDs in another deployment remain independent',async()=>{
  const f=await setup('epochs');
  await f.signed('event');
  f.settings(true);
  await f.sync();
  const first=(await f.jobs()).find(j=>j.state==='pending')!;
  const oldScope=first.scope;
  f.settings();
  await setBotConfigFields(f.db,{owner_user_id:null},Date.now());
  await expect(f.sync()).rejects.toThrow('403');
  await setBotConfigFields(f.db,{owner_user_id:'fixture-owner'},Date.now());
  await f.sync();
  expect(f.modelInputs).toEqual([]);
  const second=await setup(f.id);
  await second.signed('event');
  await second.sync();
  const live=(await second.jobs()).find(j=>j.state==='stored')!;
  expect(live.scope).not.toBe(oldScope);
  expect(live.outboxId).toBe(first.outboxId);
  expect(second.modelInputs[0]).toContain(second.marker);
  expect(second.modelInputs[0]).not.toContain(f.marker);
  second.settings(true);
  await second.signed('local');
  await second.sync();
  saveLineChannel({...second.config,characterId:'away'});
  saveLineChannel(second.config);
  second.settings();
  await second.sync();
  expect(second.modelInputs).toHaveLength(1);
  await DB.deleteCharacter(f.id);
  expect(await second.jobs()).toEqual([]);
});

it('lock and pre-write failure back off; commit failure and interrupted claims are quarantined',async()=>{
  const f=await setup('retry');
  const now=Date.now();
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  await f.signed('lock');
  const release=lockMemoryForTurnRevision(f.id)!;
  await f.sync();
  release();
  const state=async()=> (await f.jobs()).find(j=>j.eventId==='lock' && j.state!=='excluded')!;
  expect((await state()).state).toBe('lock');
  await f.sync();
  expect(f.modelInputs).toHaveLength(0);
  clock.mockReturnValue(now+6000);
  f.mode.provider=true;
  await f.sync();
  expect((await state()).state).toBe('provider');
  f.mode.provider=false;
  clock.mockReturnValue(now+200000);
  const write=vi.spyOn(MemoryNodeDB,'saveVectorizedMany').mockRejectedValueOnce(Error('synthetic abort'));
  await f.sync();
  expect(write).toHaveBeenCalledOnce();
  expect((await state()).state).toBe('review');
  expect(await MemoryVectorDB.getAllByCharId(f.id)).toEqual([]);
  const scope=(await state()).scope;
  const delivery={id:99,eventId:'crash',role:'user',content:f.marker,decision:'owner-text',createdAt:1,lineUserId:null} as const;
  await receive(delivery,scope,f.id,bindingVersion());
  expect((await claim(scope,f.id,bindingVersion()))?.eventId).toBe('crash');
  await receive(delivery,scope,f.id,bindingVersion());
  const calls=f.modelInputs.length;
  await f.sync();
  expect(f.modelInputs).toHaveLength(calls);
  expect((await f.jobs()).some(j=>j.state==='running')).toBe(true);
  await expect(receive({...delivery,content:'conflict'},scope,f.id,bindingVersion())).rejects.toThrow();
},30000);

it('dedup by native vector store does not invent a second node or a receipt link',async()=>{
  const f=await setup('existing');
  await f.signed('original');
  await f.sync();
  await f.signed('next');
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='existing' && !j.nodes)).toBe(true);
  expect(await MemoryNodeDB.getByCharId(f.id)).toHaveLength(1);
});

it('does not retry an uncertain post-commit error or a failed embedding',async()=>{
  const f=await setup('postcommit');
  await f.signed('ambiguous');
  const commit=MemoryNodeDB.saveVectorizedMany.bind(MemoryNodeDB);
  vi.spyOn(MemoryNodeDB,'saveVectorizedMany').mockImplementationOnce(async entries=>{
    await commit(entries);
    throw Error('synthetic response lost after commit');
  });
  await f.sync();
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='review')).toBe(true);
  expect(await MemoryNodeDB.getByCharId(f.id)).toHaveLength(1);
  expect(f.modelInputs).toHaveLength(1);
  const second=await setup('vector-down');
  second.mode.vector=true;
  await second.signed('vector');
  await second.sync();
  await second.sync();
  expect((await second.jobs()).some(j=>j.state==='review')).toBe(true);
  expect(second.modelInputs).toHaveLength(1);
  expect(await MemoryNodeDB.getByCharId(second.id)).toEqual([]);
},30000);

it('refuses legacy readers and stale acknowledgements; new owner never receives prior private text',async()=>{
  const f=await setup('stale');
  await f.signed('before-reset');
  const url=f.config.workerUrl+'/line-sync?characterId='+f.id;
  const headers={Authorization:'Bearer '+f.config.token};
  expect((await f.wire(url,{headers})).status).toBe(409);
  const current=url+'&memory=owner-text-v1';
  const data=await (await f.wire(current,{headers})).json();
  expect(data.messages[0].content).toBe(f.marker);
  await setBotConfigFields(f.db,{owner_user_id:'different'},Date.now());
  const res=await f.wire(f.config.workerUrl+'/line-sync/ack',{headers,method:'POST',
    body:JSON.stringify({characterId:f.id,ids:[1],scope:data.scope,protocol:data.protocol})});
  expect(res.status).toBe(409);
  const next=await (await f.wire(current,{headers})).json();
  expect(next.messages).toHaveLength(2);
  expect(JSON.stringify(next)).not.toContain(f.marker);
  await f.sync();
  expect(f.modelInputs).toEqual([]);
});

it('keeps an offline deletion through a device restore, a stale outbox and a signed same-source replay', async () => {
  const f = await setup('replay-deletion');
  const eventId = 'fixture-deleted-event';
  await f.signed(eventId, undefined, undefined, undefined, bot, true);
  const captured = f.sqlite.prepare('SELECT memory_replay_source FROM line_inbox WHERE id = ?').get(eventId);
  const projected = f.sqlite.prepare("SELECT memory_replay_source FROM line_sync_outbox WHERE role = 'user'").get();
  expect(JSON.parse(captured.memory_replay_source)).toEqual([f.id, projected.memory_replay_source]);
  expect(projected.memory_replay_source).toMatch(/^[a-f0-9]{64}$/);
  await f.sync();
  const [stored] = (await f.jobs()).filter(job => job.state === 'stored');
  expect(stored.replayFingerprint).toMatch(/^[a-f0-9]{64}$/);
  const [nodeId] = stored.nodes!;
  const nativeMessage = await DB.saveMessage({charId: f.id, role: 'user', type: 'text', content: f.marker});
  const nativeChar = (await DB.getCharacter(f.id))!;
  await DB.saveCharacter({...nativeChar, memories: [
    {id: 'linked', date: '2020-01-01', summary: f.marker, mood: 'palace', palaceMemoryId: nodeId},
    {id: 'mixed', date: '2020-01-01', summary: `${f.marker} 以及獨立的原生對話`, mood: 'palace'},
  ]});
  const oldBackup = await DB.exportFullData();
  const offline = vi.fn(async () => { throw Error('fixture offline'); });
  vi.stubGlobal('fetch', offline);
  await deleteLineConversationMemory(f.id, `receipt:${stored.key}`);
  expect(offline).not.toHaveBeenCalled();
  const newBackup = await DB.exportFullData();
  expect(newBackup.lineMemoryTombstones?.replay?.deleted).toContain(stored.replayFingerprint);
  expect(JSON.stringify(newBackup.lineMemoryTombstones?.replay)).not.toContain(eventId);
  expect(JSON.stringify(newBackup.lineMemoryTombstones?.replay)).not.toContain(bot);

  await deleteLineReceiptDatabase(SESSION_SPACE_ID);
  await DB.importFullData(newBackup);
  await DB.importFullData(oldBackup);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual([]);
  expect(await MemoryVectorDB.getAllByCharId(f.id)).toEqual([]);
  expect((await DB.getCharacter(f.id))?.memories.map(m => m.id)).toEqual(['mixed']);
  expect(await DB.getMessagesByCharId(f.id, true)).toEqual([expect.objectContaining({id: nativeMessage, content: f.marker})]);

  // Simulate a Worker restore with its pre-ACK outbox still present, then a fresh redelivery.
  vi.stubGlobal('fetch', f.wire);
  f.sqlite.exec('UPDATE line_sync_outbox SET synced = 0');
  f.env.LINE_MEMORY_GENERATION = crypto.randomUUID();
  f.mode.loseAck = true;
  await expect(f.sync()).rejects.toThrow('ACK lost');
  expect((await listLineChatRecord(f.id)).some(row => row.speaker === 'user')).toBe(false);
  f.mode.loseAck = false;
  await f.sync();
  f.replayFromRestoredWorker(eventId);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  expect(f.sqlite.prepare("SELECT memory_scope FROM line_sync_outbox WHERE role = 'user'").get().memory_scope).not.toBe(stored.scope);
  await f.sync();
  expect(f.sqlite.prepare('SELECT COUNT(*) AS remaining FROM line_sync_outbox WHERE synced = 0').get().remaining).toBe(0);
  expect((await listLineChatRecord(f.id)).some(row => row.speaker === 'user')).toBe(false);
  expect(f.modelInputs).toHaveLength(1);
}, 30_000);

it('keeps exclusion across rebinds and honors a cancellation through a later replay', async () => {
  const f = await setup('replay-exclusion');
  const eventId = 'fixture-excluded-event';
  f.settings(true);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.sync();
  const [original] = (await f.jobs()).filter(job => job.state === 'pending');
  await excludeLineConversationMemories(f.id, [`receipt:${original.key}`]);
  const excludedBackup = await DB.exportFullData();

  f.replayFromRestoredWorker(eventId);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.sync();
  const excluded = (await f.jobs()).filter(job => job.eventId === eventId && job.state === 'opted_out');
  expect(excluded).toHaveLength(2);
  expect(excluded.every(job => job.replayFingerprint === original.replayFingerprint && job.original === f.marker)).toBe(true);
  expect(f.modelInputs).toHaveLength(0);
  await includeLineConversationMemories(f.id, [`receipt:${original.key}`]);
  expect((await f.jobs()).filter(job => job.eventId === eventId && job.state === 'pending')).toHaveLength(2);

  const canceledBackup = await DB.exportFullData();
  await deleteLineReceiptDatabase(SESSION_SPACE_ID);
  await DB.importFullData(canceledBackup);
  await DB.importFullData(excludedBackup);
  f.replayFromRestoredWorker(eventId);
  f.settings();
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.sync();
  expect(f.modelInputs).toHaveLength(1);
  expect((await f.jobs()).find(job => job.eventId === eventId && job.state === 'stored')?.replayFingerprint).toBe(original.replayFingerprint);
});

it('rechecks a restored deletion after the bridge confirms the binding and before invoking memory', async () => {
  const f = await setup('replay-restore-during-preflight');
  const eventId = 'fixture-preflight-event';
  f.settings(true);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.sync();
  const pending = (await f.jobs()).find(job => job.state === 'pending')!;
  await deleteLineConversationMemory(f.id, `receipt:${pending.key}`);
  const backup = await DB.exportFullData();
  await deleteLineReceiptDatabase(SESSION_SPACE_ID);
  f.replayFromRestoredWorker(eventId);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  f.settings();
  let probes = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const response = await f.wire(url, init);
    if (new URL(url).pathname === '/line-sync/binding' && ++probes === 2) {
      expect((await f.jobs()).some(job => job.eventId === eventId && job.state === 'running')).toBe(true);
      await retainLineMemoryReplayBackup(backup.lineMemoryTombstones!.replay!);
    }
    return response;
  });
  await f.sync();
  expect(probes).toBe(2);
  expect(f.modelInputs).toHaveLength(0);
  expect((await f.jobs()).some(job => job.eventId === eventId && job.state !== 'excluded')).toBe(false);
});

it('does not transfer decisions to another bot, owner, role or event, or infer them for pre-upgrade rows', async () => {
  const f = await setup('replay-source-boundary');
  const eventId = 'fixture-reused-event';
  f.settings(true);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.signed('fixture-legacy-event');
  await f.sync();
  const [proven, legacy] = await Promise.all([eventId, 'fixture-legacy-event'].map(async id =>
    (await f.jobs()).find(job => job.eventId === id && job.state === 'pending')!));
  expect(legacy.replayFingerprint).toBeUndefined();
  await deleteLineConversationMemory(f.id, `receipt:${proven.key}`);
  await deleteLineConversationMemory(f.id, `receipt:${legacy.key}`);

  f.replayFromRestoredWorker('fixture-legacy-event');
  f.replayFromRestoredWorker(eventId);
  // Produce replacement outbox rows under the new scope, with identical text in every event.
  await f.signed(eventId, undefined, undefined, undefined, otherBot);
  await f.signed('fixture-new-event', undefined, f.marker, undefined, bot);
  await f.signed('fixture-legacy-event', undefined, f.marker, undefined, bot);
  await f.sync();
  expect((await f.jobs()).filter(job => job.state === 'pending').map(job => job.eventId).sort())
    .toEqual([eventId, 'fixture-legacy-event', 'fixture-new-event'].sort());
  expect((await f.jobs()).find(job => job.eventId === eventId && job.state === 'pending')?.replayFingerprint).not.toBe(proven.replayFingerprint);

  f.replayFromRestoredWorker(eventId);
  await setBotConfigFields(f.db, {owner_user_id: 'fixture-other-owner'}, Date.now());
  await f.signed(eventId, {type: 'user', userId: 'fixture-other-owner'}, f.marker, undefined, bot);
  await f.sync();
  expect((await f.jobs()).filter(job => job.eventId === eventId && job.state === 'pending')).toHaveLength(2);

  const other = await setup('replay-other-role');
  other.settings(true);
  await other.signed(eventId, undefined, f.marker, undefined, bot);
  await other.sync();
  expect((await other.jobs()).find(job => job.eventId === eventId && job.state === 'pending')?.replayFingerprint)
    .not.toBe(proven.replayFingerprint);
});

it('resumes a committed first page after the next GET fails; an eligible row abort prevents ACK',async()=>{
  const f=await setup('paged');
  await f.signed('page-head');
  for(let i=0;i<99;i++)await insertOutbox(f.db,{character_id:f.id,role:'assistant',source:'line',
    line_event_id:'excluded-'+i,line_user_id:null,content:'skip',created_at:Date.now()+1000+i});
  const inbox=await import('./lineReceipts');
  const write=vi.spyOn(inbox,'receive').mockRejectedValueOnce(Error('synthetic inbox failure'));
  await expect(f.sync()).rejects.toThrow('synthetic inbox failure');
  expect(f.sqlite.prepare('SELECT count(*) n FROM line_sync_outbox WHERE synced=0').get().n).toBe(101);
  write.mockRestore();
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(new URL(url).searchParams.has('cursor'))throw Error('page interrupted');
    return f.wire(url,init);
  });
  await expect(f.sync()).rejects.toThrow('page interrupted');
  expect(await f.jobs()).toHaveLength(100);
  expect(f.modelInputs).toHaveLength(0);
  vi.stubGlobal('fetch',f.wire);
  await f.sync();
  expect((await f.jobs()).filter(j=>j.state==='stored')).toHaveLength(1);
  expect(f.modelInputs).toHaveLength(1);
  expect(await DB.getMessagesByCharId(f.id,true)).toHaveLength(0);
});

it('keeps raw text out of requests while BYOK is absent and expires pending text on a later sweep',async()=>{
  const f=await setup('ttl');
  await f.signed('ttl');
  localStorage.removeItem('os_memory_palace_config');
  await f.sync();
  expect((await f.jobs()).some(j=>j.text===f.marker)).toBe(true);
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+8*86400000);
  f.settings();
  await f.sync();
  expect((await f.jobs()).some(j=>j.state==='expired' && !j.text)).toBe(true);
  expect(f.modelInputs).toHaveLength(0);
});

it('seals existing mirrors once, rejects delayed signed legacy events and recalls only fresh private text',async()=>{
  const f=await setup('legacy-cutover');
  const {id,marker,char}=f;
  let clock=Date.now();
  vi.spyOn(Date,'now').mockImplementation(()=>clock);
  const cutoff=clock+360_000;
  f.env.LINE_MEMORY_CUTOVER_MS=String(cutoff);
  const archived=await DB.saveMessage({charId:id,role:'user',type:'text',content:'舊來源不明甲',
    metadata:{source:'line',lineEventId:'old-local'}});
  const pending=await DB.saveMessage({charId:id,role:'assistant',type:'text',content:'舊來源不明乙',metadata:{source:'line'}});
  await DB.saveMessage({charId:id,role:'user',type:'text',content:'App 自己的原文仍在'});
  await setReliableMemoryPalaceHighWaterMark(id,archived);
  // No V1 ACK or pull under a cutover Worker, before the local receipt exists.
  await expect(f.sync()).rejects.toThrow();
  // 正在整理記憶時不搬，也不動任何資料；她不必自己開手動維護。
  const { lockMemoryForTurnRevision }=await import('./memoryPalace/pipeline');
  const unlock=lockMemoryForTurnRevision(id)!;
  await expect(migrateLegacyLineMirrors(f.config,id)).rejects.toThrow('正在整理記憶');
  unlock();
  expect(await DB.getMessagesByCharId(id,true)).toHaveLength(3);
  const sealed=await migrateLegacyLineMirrors(f.config,id);
  expect(sealed).toMatchObject({cutoff, archived:2});
  expect(await migrateLegacyLineMirrors(f.config,id)).toEqual(sealed);
  const db=await openDB();
  const saved=await new Promise<any[]>((resolve,reject)=>{
    const req=db.transaction('line_legacy_mirrors').objectStore('line_legacy_mirrors')
      .getAll(IDBKeyRange.bound([id,1],[id,Number.MAX_SAFE_INTEGER]));
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
  });
  expect(saved.map(x=>x.message.id)).toEqual([archived,pending]);
  expect(await DB.getMessagesByCharId(id,true)).toHaveLength(1);
  expect(await getReliableMemoryPalaceHighWaterMark(id)).toBe(archived);
  await expect(f.sync()).rejects.toThrow('切換時間未到');
  await f.signed('received-before-cutover',{type:'user',userId:'fixture-owner'},'切換前收到',cutoff+1);
  clock=cutoff+1000;
  f.settings();
  await f.signed('delayed-old',{type:'user',userId:'fixture-owner'},'舊事件晚到',cutoff-1);
  await f.signed('at-boundary',{type:'user',userId:'fixture-owner'},'正好同毫秒',cutoff);
  await f.signed('group-after',{type:'group',groupId:'G',userId:'fixture-owner'},'哥哥 群組文字',cutoff+1);
  await f.signed('unknown-after',{userId:'fixture-owner'},'來源不明',cutoff+1);
  await f.signed('new-after',{type:'user',userId:'fixture-owner'},marker,cutoff+1);
  f.mode.loseAck=true;
  await expect(f.sync()).rejects.toThrow('ACK lost');
  const pendingJobs=await f.jobs();
  expect(pendingJobs.filter(j=>j.text!==undefined).map(j=>[j.eventId,j.role ?? 'user'])).toEqual([['new-after','user'],['new-after','assistant']]);
  expect(pendingJobs.find(j=>j.eventId==='new-after')).toMatchObject({state:'pending',scope:sealed.scope,text:marker});
  expect(f.modelInputs).toHaveLength(0);
  f.mode.loseAck=false;
  await f.sync();
  await f.sync();
  expect(f.modelInputs.filter(x=>x.includes('LINE 私訊・使用者引文'))).toHaveLength(1);
  // The scoped character reply is quoted under its own header, never as the owner's words.
  expect(f.modelInputs.some(x=>x.includes('LINE 私訊・角色回覆引文'))).toBe(true);
  const node=(await MemoryNodeDB.getByCharId(id)).find(n=>n.content===marker)!;
  const seen=vi.fn();
  expect((await f.jobs()).find(j=>j.eventId==='new-after')).toMatchObject({state:'stored',nodes:[node.id]});
  expect((await MemoryVectorDB.getAllByCharId(id)).some(v=>v.memoryId===node.id)).toBe(true);
  expect((await DB.getMessagesByCharId(id,true)).map(m=>m.content)).toEqual(['App 自己的原文仍在']);
  expect(await getReliableMemoryPalaceHighWaterMark(id)).toBe(archived);
  const question={charId:id,role:'user',type:'text',content:'雨天我要去哪拿第二把傘？',timestamp:clock,id:10000} as const;
  const result=await buildChatRequestPayload({char:{...char,memories:[],refinedMemories:{},activeMemoryMonths:[],mountedWorldbooks:[]},
    scene:'chat.private',recallEntryPoint:'chat_app',userProfile:{name:'測試者'} as never,groups:[],emojis:[],categories:[],
    contextLimit:20,historyMsgs:[question],contextHighWaterMark:archived,
    realtimeConfig:{weatherEnabled:false,newsEnabled:false} as never,onRecallReceipt:seen});
  expect(seen.mock.calls.flatMap(([ids])=>ids)).toContain(node.id);
  expect(result.palaceRecall?.memoryPalaceInjection).toContain(marker);
  expect(JSON.stringify(result.cleanedApiMessages)).not.toContain(marker);
  expect(JSON.stringify(result.fullMessages)).not.toContain('舊來源不明');
  for(let i=0;i<31;i++)await DB.saveMessage({charId:id,role:'user',type:'text',content:'普通聊天 '+i});
  const normal=await processNewMessagesWithAutoArchive([],id,char.name,emb,llm,'測試者',false,undefined,{waterline});
  expect(normal?.stored).toBe(1);
  expect(await getReliableMemoryPalaceHighWaterMark(id)).toBeGreaterThan(archived);
  expect((await MemoryNodeDB.getByCharId(id)).filter(n=>n.content===marker).map(n=>n.id)).toEqual([node.id]);
  expect(f.modelInputs.every(x=>!x.includes('舊來源不明'))).toBe(true);
  // Rotating the verified owner/deployment binding can't reuse the old local seal.
  f.env.LINE_MEMORY_GENERATION=crypto.randomUUID();
  await expect(f.sync()).rejects.toThrow('綁定已變更');
},30000);

it('allows a late first migration when the cutover already passed',async()=>{
  const f=await setup('legacy-cutover-late');
  const {id}=f;
  let clock=Date.now();
  vi.spyOn(Date,'now').mockImplementation(()=>clock);
  const cutoff=clock-360_000;
  f.env.LINE_MEMORY_CUTOVER_MS=String(cutoff);
  const archived=await DB.saveMessage({charId:id,role:'user',type:'text',content:'舊來源不明甲',
    metadata:{source:'line',lineEventId:'old-local'}});
  const pending=await DB.saveMessage({charId:id,role:'assistant',type:'text',content:'舊來源不明乙',metadata:{source:'line'}});
  await DB.saveMessage({charId:id,role:'user',type:'text',content:'App 自己的原文仍在'});
  await setReliableMemoryPalaceHighWaterMark(id,archived);
  // 切換時間已過：舊版會擋「距切換少於五分鐘」，遲到的首次遷移應放行。
  f.settings(true);
  const sealed=await migrateLegacyLineMirrors(f.config,id);
  expect(sealed).toMatchObject({cutoff, archived:2});
  expect(await migrateLegacyLineMirrors(f.config,id)).toEqual(sealed);
  expect(await DB.getMessagesByCharId(id,true)).toHaveLength(1);
},30000);

it('names the missing Worker cutover value when a redeploy drops it, and resumes once it is set back', async () => {
  const f = await setup('cutover-var-dropped');
  const cutoff = Date.now() - 360_000;
  f.env.LINE_MEMORY_CUTOVER_MS = String(cutoff);
  f.settings(true);
  await migrateLegacyLineMirrors(f.config, f.id);
  f.settings();
  await f.sync();
  // A redeploy that wipes the variable leaves the Worker on v1: this device must stop, and say how to fix it.
  delete f.env.LINE_MEMORY_CUTOVER_MS;
  const error = String(await f.sync().catch(e => e));
  expect(error).toContain('LINE_MEMORY_CUTOVER_MS');
  expect(error).toContain(String(cutoff));
  f.env.LINE_MEMORY_CUTOVER_MS = String(cutoff);
  await expect(f.sync()).resolves.toBeDefined();
}, 30000);

it('says which Worker setting blocks the one-time migration instead of a bare "not ready"', async () => {
  const f = await setup('cutover-migrate-errors');
  f.settings(true);
  await expect(migrateLegacyLineMirrors(f.config, f.id)).rejects.toThrow('沒有設定切換時間');
  f.env.LINE_MEMORY_CUTOVER_MS = 'not-a-timestamp';
  await expect(migrateLegacyLineMirrors(f.config, f.id)).rejects.toThrow('13 位');
}, 30000);

it('an old device saves its LINE records by itself on the first sync, then pulls new ones; a pre-cutover Worker waits', async () => {
  const f = await setup('cutover-no-seal');
  const { readLineLegacyCutover } = await import('./lineLegacyMigration');
  f.settings();
  const old = await DB.saveMessage({charId: f.id, role: 'user', type: 'text', content: '舊副本', metadata: {source: 'line', lineEventId: 'old'}});
  const pushed = await DB.saveMessage({charId: f.id, role: 'assistant', type: 'text', content: 'App 發去 LINE 的', metadata: {source: 'line', linePush: true}});
  const card = await DB.saveMessage({charId: f.id, role: 'system', type: 'text', content: '已加日程', metadata: {source: 'line', lineAction: 'd:0'}});
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('topic_boxes', 'readwrite');
    tx.objectStore('topic_boxes').put({id: 'group-topic-fixture', charId: 'g', groupId: 'g', sourceStartMessageId: old - 1, sourceEndMessageId: old + 1});
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
  });
  f.env.LINE_MEMORY_CUTOVER_MS = String(Date.now() + 360_000);
  await expect(f.sync()).rejects.toThrow('切換時間還沒到');
  expect(await readLineLegacyCutover(f.id)).toBeUndefined();
  f.env.LINE_MEMORY_CUTOVER_MS = String(Date.now() - 360_000);
  await f.signed('after-seal');
  expect((await f.sync()).pulled).toBeGreaterThan(0);
  expect(await readLineLegacyCutover(f.id)).toMatchObject({archived: 1});
  // App 自己的訊息留在私聊，也不會擋住下一次同步。
  expect((await DB.getMessagesByCharId(f.id, true)).map(m => m.id)).toEqual([pushed, card]);
  await expect(f.sync()).resolves.toMatchObject({pulled: 0});
}, 30000);

it('requires explicit maintenance to verify a rotated cutover binding and keeps the original boundary', async () => {
  const f = await setup('replay-cutover-rebind');
  const cutoff = Date.now() - 360_000;
  const eventId = 'fixture-cutover-deleted';
  f.env.LINE_MEMORY_CUTOVER_MS = String(cutoff);
  f.settings(true);
  const sealed = await migrateLegacyLineMirrors(f.config, f.id);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await f.sync();
  const pending = (await f.jobs()).find(job => job.state === 'pending' && job.role !== 'assistant')!;
  await deleteLineConversationMemory(f.id, `receipt:${pending.key}`);
  f.replayFromRestoredWorker(eventId);
  await f.signed(eventId, undefined, undefined, undefined, bot);
  await expect(f.sync()).rejects.toThrow('綁定已變更');
  f.env.LINE_MEMORY_CUTOVER_MS = String(cutoff - 1);
  await expect(migrateLegacyLineMirrors(f.config, f.id)).rejects.toThrow('保存收據與綁定不符');
  f.env.LINE_MEMORY_CUTOVER_MS = String(cutoff);
  const mirrorId = await DB.saveMessage({charId: f.id, role: 'user', type: 'text', content: '舊版測試', metadata: {source: 'line'}});
  await expect(migrateLegacyLineMirrors(f.config, f.id)).rejects.toThrow('仍有舊版寫入');
  expect((await DB.getMessagesByCharId(f.id, true)).map(row => row.id)).toEqual([mirrorId]);
  await DB.deleteMessage(mirrorId);
  const verified = await migrateLegacyLineMirrors(f.config, f.id);
  expect(verified.scope).not.toBe(sealed.scope);
  expect(verified.cutoff).toBe(sealed.cutoff);
  f.settings();
  await f.sync();
  // The owner's deleted quote never comes back; the reply to it is its own receipt.
  expect((await f.jobs()).some(job => job.eventId === eventId && job.role !== 'assistant' && job.state !== 'excluded')).toBe(false);
  // The replayed reply pairs with the deleted quote's source, so it stays a read-only record.
  expect((await f.jobs()).filter(job => job.eventId === eventId && job.role === 'assistant' && job.scope === verified.scope)
    .map(job => job.state)).toEqual(['opted_out']);
  expect(f.modelInputs).toHaveLength(0);
});

it('keeps the ordinary message and does not create a cutover receipt when a live reply points to it',async()=>{
  const f=await setup('legacy-reference');
  f.env.LINE_MEMORY_CUTOVER_MS=String(Date.now()+360_000);
  f.settings(true);
  const legacy=await DB.saveMessage({charId:f.id,role:'user',type:'text',content:'合成的舊原文',metadata:{source:'line'}});
  await DB.saveMessage({charId:f.id,role:'assistant',type:'text',content:'App 回覆',
    replyTo:{id:legacy,content:'合成的舊原文',name:'測試者'}});
  await expect(migrateLegacyLineMirrors(f.config,f.id)).rejects.toThrow('直接引用');
  expect(await DB.getMessagesByCharId(f.id,true)).toHaveLength(2);
  const { readLineLegacyCutover }=await import('./lineLegacyMigration');
  expect(await readLineLegacyCutover(f.id)).toBeUndefined();
});

it('rolls back intact after a conflicting archive insert instead of deleting any source message',async()=>{
  const f=await setup('legacy-aborted-transaction');
  f.env.LINE_MEMORY_CUTOVER_MS=String(Date.now()+360_000);
  f.settings(true);
  const first=await DB.saveMessage({charId:f.id,role:'user',type:'text',content:'合成第一筆',metadata:{source:'line'}});
  const second=await DB.saveMessage({charId:f.id,role:'user',type:'text',content:'合成第二筆',metadata:{source:'line'}});
  const db=await openDB();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction('line_legacy_mirrors','readwrite');
    tx.objectStore('line_legacy_mirrors').add({id:second,charId:f.id});
    tx.oncomplete=()=>resolve(); tx.onabort=()=>reject(tx.error);
  });
  await expect(migrateLegacyLineMirrors(f.config,f.id)).rejects.toThrow();
  expect((await DB.getMessagesByCharId(f.id,true)).map(row=>row.id)).toEqual([first,second]);
  const { readLineLegacyCutover }=await import('./lineLegacyMigration');
  expect(await readLineLegacyCutover(f.id)).toBeUndefined();
  const firstCopy=await new Promise((resolve,reject)=>{
    const req=db.transaction('line_legacy_mirrors').objectStore('line_legacy_mirrors').get([f.id,first]);
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
  });
  expect(firstCopy).toBeUndefined();
});


it('omits old derived snapshot text at the Worker read boundary during cutover',async()=>{
  const f=await setup('legacy-snapshot');
  const old='只能留在舊快照的合成資料';
  const existing=(await getSnapshot(f.db,f.id))!;
  await putSnapshot(f.db,{...existing,char:{...existing.char,memories:[{date:'2026-12-01',summary:old}],
    refinedMemories:{m:old}, impression:old, memoryPalaceInjection:old},
    recentMessages:[{role:'user',content:old}],recallSummary:old,innerState:old},Date.now());
  expect(JSON.stringify(await getSnapshot(f.db,f.id))).toContain(old);
  const safe=await getSnapshot(f.db,f.id,true);
  expect(JSON.stringify(safe)).not.toContain(old);
  expect(safe?.char.id).toBe(f.id);
  expect(safe?.recentMessages).toEqual([]);
});

it('clears LINE receipts in retry states and ACKs a replay without running native extraction again', async () => {
  const f = await setup('clear-and-retry');
  await f.signed('clear-stored');
  await f.sync();
  expect(await MemoryNodeDB.getByCharId(f.id)).toHaveLength(1);
  f.mode.provider = true;
  await f.signed('clear-retry', undefined, f.marker + ' 另一筆');
  await f.sync();
  const retry = (await f.jobs()).find(job => job.eventId === 'clear-retry' && job.state === 'provider');
  expect(retry).toBeDefined();
  f.settings(true);
  await f.signed('clear-pending', undefined, f.marker + ' 尚未整理');
  await f.sync();
  const list = await listLineConversationMemories(f.id);
  expect(list.map(row => row.status)).toEqual(expect.arrayContaining(['stored','provider','pending']));
  f.settings();
  await DB.saveMessage({charId:f.id, role:'user', type:'text', content:'不是 LINE 的普通聊天'});
  const ordinaryChat = await DB.getMessagesByCharId(f.id,true);
  const roleBefore = await DB.getCharacter(f.id);
  const book = {id:'line-test-worldbook',title:'合成世界書',content:'原樣保留',category:'fixture',createdAt:1,updatedAt:1};
  await DB.saveWorldbook(book);
  await DB.saveAsset('fixture-backup','合成備份內容');
  const configBefore = localStorage.getItem('sully_line_channel_v1');
  await deleteAllLineConversationMemories(f.id, list.map(row => row.id));
  expect(await DB.getMessagesByCharId(f.id,true)).toEqual(ordinaryChat);
  expect(await DB.getCharacter(f.id)).toEqual(roleBefore);
  expect(await DB.getAllWorldbooks()).toContainEqual(book);
  expect(await DB.getAsset('fixture-backup')).toBe('合成備份內容');
  expect(localStorage.getItem('sully_line_channel_v1')).toBe(configBefore);
  expect(await f.jobs()).toEqual([]);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual([]);
  expect(await MemoryVectorDB.getAllByCharId(f.id)).toEqual([]);
  const oldCalls = f.modelInputs.length;
  f.mode.provider = false;
  // Re-deliver the same verified outbox rows under the same IDs, including the former retry.
  f.sqlite.prepare('UPDATE line_sync_outbox SET synced=0 WHERE character_id=?').run(f.id);
  expect((await f.sync()).pulled).toBe(6);
  expect(f.sqlite.prepare('SELECT count(*) AS n FROM line_sync_outbox WHERE synced=0').get().n).toBe(0);
  expect(f.modelInputs).toHaveLength(oldCalls);
  expect(await f.jobs()).toEqual([]);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual([]);
}, 15000);

it('acks LINE receipts as terminal while opted out and never imports the paused backlog on resume', async () => {
  const f = await setup('pause-no-backlog');
  f.settings(true);
  await f.signed('paused-queued');
  await f.sync();
  expect((await f.jobs()).some(job=>job.eventId==='paused-queued' && job.state==='pending')).toBe(true);
  const ms = Date.now();
  saveLineChannel({...f.config, memoryImportEnabled:false});
  await f.signed('paused-direct', undefined, f.marker + ' 暫停中', ms);
  await f.sync();
  expect(f.sqlite.prepare('SELECT count(*) AS n FROM line_sync_outbox WHERE synced=0').get().n).toBe(0);
  const paused = (await f.jobs()).filter(job=>job.eventId?.startsWith('paused-') && job.state!=='excluded');
  expect(paused).toHaveLength(2);
  expect(paused.every(job=>job.state==='opted_out' && !job.original && !job.text)).toBe(true);
  // This message remains on the Worker until after opt-in, but was received during opt-out.
  await f.signed('paused-late-pull', undefined, f.marker + ' 延遲同步', ms);
  f.settings();
  saveLineChannel({...f.config, memoryImportEnabled:true});
  await f.sync();
  expect((await f.jobs()).some(job=>job.eventId==='paused-late-pull' && job.state==='opted_out')).toBe(true);
  expect(f.modelInputs).toHaveLength(0);
  expect(await MemoryNodeDB.getByCharId(f.id)).toEqual([]);
  await f.signed('resumed-new', undefined, f.marker, Date.now()+50);
  await f.sync();
  expect(f.modelInputs).toHaveLength(1);
  expect((await f.jobs()).some(job=>job.eventId==='resumed-new' && job.state==='stored')).toBe(true);
}, 15000);
