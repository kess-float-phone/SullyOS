import { expect, it } from 'vitest';
import { DB } from './db';

it('reports exactly one actual LINE message insertion, including parallel retry', async () => {
  const row = {charId:'line-outbox-audit',role:'user',type:'text',content:'synthetic fixture'} as const;
  const one = await Promise.all([
    DB.saveMessageOnceWithResult('line:e:user',row),
    DB.saveMessageOnceWithResult('line:e:user',row),
  ]);
  expect(one[0].id).toBe(one[1].id);
  expect(one.map(r=>r.inserted).sort()).toEqual([false,true]);
  expect(await DB.saveMessageOnce('line:e:user',row)).toBe(one[0].id);
  expect(await DB.getMessagesByCharId(row.charId,true)).toHaveLength(1);
});
