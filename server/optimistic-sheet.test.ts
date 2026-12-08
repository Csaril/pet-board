import assert from 'node:assert/strict';
import test from 'node:test';
import { BleachOptimisticSheets } from '../src/modules/system/bleach-wtm/optimistic-sheet.js';
import {
  createDefaultBleachWtmV4SheetData,
  type BleachWtmV4SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.3.0.js';

function serverSheet(hp: number, reiatsu: number): BleachWtmV4SheetData {
  const data = createDefaultBleachWtmV4SheetData();
  data.resources = { ...data.resources, hp, reiatsu };
  return data;
}

function setHp(store: BleachOptimisticSheets, sheetId: string, raw: unknown, value: number): number {
  const token = store.begin(sheetId, raw, (draft) => { draft.resources.hp = value; });
  assert.notEqual(token, undefined);
  return token!;
}

function setReiatsu(store: BleachOptimisticSheets, sheetId: string, raw: unknown, value: number): number {
  const token = store.begin(sheetId, raw, (draft) => { draft.resources.reiatsu = value; });
  assert.notEqual(token, undefined);
  return token!;
}

test('rejecting one concurrent command preserves the other optimistic change', () => {
  const store = new BleachOptimisticSheets();
  const raw = serverSheet(10, 5);

  const hpToken = setHp(store, 'sheet-1', raw, 4);
  const reiatsuToken = setReiatsu(store, 'sheet-1', raw, 2);

  const optimistic = store.display('sheet-1');
  assert.equal(optimistic?.resources.hp, 4);
  assert.equal(optimistic?.resources.reiatsu, 2);
  assert.equal(store.pendingCount('sheet-1'), 2);

  // HP is rejected while Reiatsu is still in flight.
  store.reject('sheet-1', hpToken);

  const afterReject = store.display('sheet-1');
  assert.equal(afterReject?.resources.hp, 10, 'the rejected change rolls back to the server value');
  assert.equal(afterReject?.resources.reiatsu, 2, 'the other in-flight change survives');
  assert.equal(store.pendingCount('sheet-1'), 1);

  // The surviving command is acknowledged, then its server frame lands.
  const serverWithReiatsu = serverSheet(10, 2);
  store.confirm('sheet-1', reiatsuToken);
  store.syncServer('sheet-1', serverWithReiatsu);
  assert.equal(store.has('sheet-1'), false, 'an acknowledged frame clears the overlay');
  assert.equal(store.display('sheet-1'), undefined);
});

test('both concurrent commands stay optimistic until the server frame arrives', () => {
  const store = new BleachOptimisticSheets();
  const raw = serverSheet(10, 5);
  const hpToken = setHp(store, 'sheet-1', raw, 4);
  const reiatsuToken = setReiatsu(store, 'sheet-1', raw, 2);

  store.confirm('sheet-1', hpToken);
  store.confirm('sheet-1', reiatsuToken);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1')?.resources.hp, 4, 'a confirmed change stays visible until the frame');
  assert.equal(store.display('sheet-1')?.resources.reiatsu, 2);

  store.syncServer('sheet-1', serverSheet(4, 2));
  assert.equal(store.has('sheet-1'), false);
});

test('rapid changes to the same field keep the last value and roll back only the rejection', () => {
  const store = new BleachOptimisticSheets();
  const raw = serverSheet(10, 5);

  const first = store.begin('sheet-1', raw, (draft) => { draft.resources.hp = 9; });
  const second = store.begin('sheet-1', raw, (draft) => { draft.resources.hp = 8; });
  const third = store.begin('sheet-1', raw, (draft) => { draft.resources.hp = 7; });
  assert.notEqual(first, undefined);
  assert.notEqual(second, undefined);
  assert.notEqual(third, undefined);
  assert.equal(store.display('sheet-1')?.resources.hp, 7);

  // The middle click is rejected: the last requested value must stay.
  store.reject('sheet-1', second!);
  assert.equal(store.display('sheet-1')?.resources.hp, 7);
  assert.equal(store.pendingCount('sheet-1'), 2);

  store.confirm('sheet-1', first!);
  store.confirm('sheet-1', third!);
  store.syncServer('sheet-1', serverSheet(7, 5));
  assert.equal(store.has('sheet-1'), false);
});

test('a server update between commands becomes the new optimistic base', () => {
  const store = new BleachOptimisticSheets();
  const raw = serverSheet(10, 5);
  const hpToken = setHp(store, 'sheet-1', raw, 4);

  // Another participant changed Reiatsu while our HP command is in flight.
  store.syncServer('sheet-1', serverSheet(10, 2));
  const display = store.display('sheet-1');
  assert.equal(display?.resources.hp, 4, 'the pending local change is reapplied on the new base');
  assert.equal(display?.resources.reiatsu, 2, 'the newer server value is kept');

  store.reject('sheet-1', hpToken);
  assert.equal(store.display('sheet-1'), undefined, 'with no mutations left the raw server sheet is used');
});

test('settling the same command twice cannot decrement in-flight state twice', () => {
  const store = new BleachOptimisticSheets();
  const raw = serverSheet(10, 5);
  const token = setHp(store, 'sheet-1', raw, 4);
  assert.equal(store.pendingCount('sheet-1'), 1);

  store.reject('sheet-1', token);
  store.reject('sheet-1', token);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1'), undefined);

  const another = setHp(store, 'sheet-1', raw, 3);
  store.confirm('sheet-1', another);
  store.confirm('sheet-1', another);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1')?.resources.hp, 3);
});
