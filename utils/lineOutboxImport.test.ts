import { describe, expect, it, vi } from 'vitest';
import { getLineImportCursor, importLineOutbox, recordLineImportCursor, type LineOutboxImportRow } from './lineOutboxImport';

const make = (id: number, createdAt = 1000): LineOutboxImportRow => ({
  id, createdAt, eventId: 'e' + id, role:'user', content:'fixture '+id, lineUserId: null,
});

describe('LINE outbox pagination and commit boundary', () => {
  it('continues over the same timestamp and stores the last nonempty cursor, not null', async () => {
    const first = make(1), second = make(2);
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({rows:[first],nextCursor:{createdAt:1000,id:1}})
      .mockResolvedValueOnce({rows:[second],nextCursor:null});
    const order: string[] = [];
    const saveRow = vi.fn(async (row: LineOutboxImportRow) => {
      order.push('commit '+row.id); return {id:50+row.id,inserted:row.id===2};
    });
    const acknowledge = vi.fn(async (ids: number[])=>{order.push('ack '+ids[0]);});
    const recordImportCursor = vi.fn(cursor=>order.push('cursor '+cursor.id));
    expect(await importLineOutbox(null,{fetchPage, saveRow, acknowledge, recordImportCursor}))
      .toEqual({pulled:2,saved:1});
    expect(fetchPage.mock.calls.map(call=>call[0])).toEqual([null,{createdAt:1000,id:1}]);
    expect(order).toEqual(['commit 1','ack 1','cursor 1','commit 2','ack 2','cursor 2']);
  });
  it('does not ACK or advance a partially failed IDB page', async () => {
    const fetchPage = vi.fn(async ()=>({rows:[make(1),make(2)],nextCursor:null}));
    const saveRow = vi.fn().mockResolvedValueOnce({id:51,inserted:true}).mockRejectedValueOnce(new Error('fixture quota'));
    const acknowledge = vi.fn(); const recordImportCursor = vi.fn();
    await expect(importLineOutbox(null,{fetchPage,saveRow,acknowledge,recordImportCursor})).rejects.toThrow('fixture quota');
    expect(acknowledge).not.toHaveBeenCalled(); expect(recordImportCursor).not.toHaveBeenCalled();
  });
  it('replays a local commit after ACK failure without counting it again', async () => {
    const persisted = new Set<number>();
    const fetchPage = vi.fn(async()=>({rows:[make(1)],nextCursor:null}));
    const saveRow = vi.fn(async (r: LineOutboxImportRow)=>{
      const inserted=!persisted.has(r.id); persisted.add(r.id); return {id:51,inserted};
    });
    const acknowledge = vi.fn().mockRejectedValueOnce(new Error('lost ACK')).mockResolvedValueOnce(undefined);
    const recordImportCursor = vi.fn();
    const port = {fetchPage,saveRow,acknowledge,recordImportCursor};
    await expect(importLineOutbox(null,port)).rejects.toThrow('lost ACK');
    expect(recordImportCursor).not.toHaveBeenCalled();
    expect(await importLineOutbox(null,port)).toEqual({pulled:1,saved:0});
    expect(recordImportCursor).toHaveBeenCalledWith({createdAt:1000,id:1});
  });
  it('fails closed on a cursor that skips unseen rows or returns no progress', async () => {
    const saveRow=vi.fn(), acknowledge=vi.fn(), recordImportCursor=vi.fn();
    for(const page of [{rows:[make(1)],nextCursor:{createdAt:1000,id:2}},{rows:[],nextCursor:{createdAt:1000,id:1}}]){
      await expect(importLineOutbox(null,{fetchPage:async()=>page,saveRow,acknowledge,recordImportCursor})).rejects.toThrow('下一頁游標');
    }
    expect(saveRow).not.toHaveBeenCalled();
  });
});

it('stores an import-only cursor per Worker and character, never the Memory Palace waterline', () => {
  const data = new Map<string,string>([['mp_lastMsgId_c','127'],['sully_line_sync_watermark_v1','{"c":99999}']]);
  const storage = {getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);}};
  const url = 'https://demo.invalid';
  expect(getLineImportCursor(url,'c',storage)).toBeNull();
  recordLineImportCursor(url,'c',{createdAt:500,id:10},storage);
  recordLineImportCursor(url,'c',{createdAt:500,id:9},storage);
  expect(getLineImportCursor(url+'/','c',storage)).toEqual({createdAt:500,id:10});
  expect(getLineImportCursor(url,'other',storage)).toBeNull();
  expect(getLineImportCursor('https://different.invalid','c',storage)).toBeNull();
  expect(data.get('mp_lastMsgId_c')).toBe('127');
  expect(data.get('sully_line_sync_watermark_v1')).toBe('{"c":99999}');
});
