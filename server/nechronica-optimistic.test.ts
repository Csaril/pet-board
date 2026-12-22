import assert from 'node:assert/strict';
import test from 'node:test';
import { NechronicaOptimisticSheets } from '../src/modules/system/nechronica/optimistic-sheet.js';
import {
  createDefaultNechronicaSheetData,
  type NechronicaSheetData,
} from '../src/modules/system/nechronica/schema.js';

function serverSheet(currentAp: number, approval: number): NechronicaSheetData {
  const data = createDefaultNechronicaSheetData();
  data.profile.currentAp = currentAp;
  data.profile.approval = approval;
  data.abilities.push({
    id: 'ability-1',
    imageAssetId: null,
    name: 'Slash',
    source: '',
    type: 'ordinary',
    timing: '',
    cost: '',
    range: '',
    effect: '',
    used: false,
    nameFontFamily: 'default',
    effectFontFamily: 'default',
  });
  return data;
}

function setAp(store: NechronicaOptimisticSheets, sheetId: string, raw: unknown, value: number): number {
  const token = store.begin(sheetId, raw, (draft) => { draft.profile.currentAp = value; });
  assert.notEqual(token, undefined);
  return token!;
}

function setApproval(store: NechronicaOptimisticSheets, sheetId: string, raw: unknown, value: number): number {
  const token = store.begin(sheetId, raw, (draft) => { draft.profile.approval = value; });
  assert.notEqual(token, undefined);
  return token!;
}

test('rejecting one Nechronica command preserves another optimistic change', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);

  const apToken = setAp(store, 'sheet-1', raw, 3);
  const approvalToken = setApproval(store, 'sheet-1', raw, 1);

  const optimistic = store.display('sheet-1');
  assert.equal(optimistic?.profile.currentAp, 3);
  assert.equal(optimistic?.profile.approval, 1);
  assert.equal(store.pendingCount('sheet-1'), 2);

  store.reject('sheet-1', apToken);

  const afterReject = store.display('sheet-1');
  assert.equal(afterReject?.profile.currentAp, 5, 'the rejected change rolls back to the server value');
  assert.equal(afterReject?.profile.approval, 1, 'the other in-flight change survives');
  assert.equal(store.pendingCount('sheet-1'), 1);

  store.confirm('sheet-1', approvalToken);
  store.syncServer('sheet-1', serverSheet(5, 1));
  assert.equal(store.has('sheet-1'), false, 'an acknowledged frame clears the overlay');
  assert.equal(store.display('sheet-1'), undefined);
});

test('both concurrent Nechronica commands stay optimistic until the server frame arrives', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);
  const apToken = setAp(store, 'sheet-1', raw, 3);
  const approvalToken = setApproval(store, 'sheet-1', raw, 1);

  store.confirm('sheet-1', apToken);
  store.confirm('sheet-1', approvalToken);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1')?.profile.currentAp, 3, 'a confirmed change stays visible until the frame');
  assert.equal(store.display('sheet-1')?.profile.approval, 1);

  store.syncServer('sheet-1', serverSheet(3, 1));
  assert.equal(store.has('sheet-1'), false);
});

test('rapid Nechronica changes keep the last value and roll back only the rejection', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);

  const first = setAp(store, 'sheet-1', raw, 4);
  const second = setAp(store, 'sheet-1', raw, 3);
  const third = setAp(store, 'sheet-1', raw, 2);
  assert.equal(store.display('sheet-1')?.profile.currentAp, 2);

  store.reject('sheet-1', second);
  assert.equal(store.display('sheet-1')?.profile.currentAp, 2);
  assert.equal(store.pendingCount('sheet-1'), 2);

  store.confirm('sheet-1', first);
  store.confirm('sheet-1', third);
  store.syncServer('sheet-1', serverSheet(2, 2));
  assert.equal(store.has('sheet-1'), false);
});

test('a server update between Nechronica commands becomes the new optimistic base', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);
  const apToken = setAp(store, 'sheet-1', raw, 3);

  // Another participant changed Favor while our AP command is in flight.
  store.syncServer('sheet-1', serverSheet(5, 1));
  const display = store.display('sheet-1');
  assert.equal(display?.profile.currentAp, 3, 'the pending local change is reapplied on the new base');
  assert.equal(display?.profile.approval, 1, 'the newer server value is kept');

  store.reject('sheet-1', apToken);
  assert.equal(store.display('sheet-1'), undefined, 'with no mutations left the raw server sheet is used');
});

test('Nechronica optimistic draft supports collection updates and deletions', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);

  const used = store.begin('sheet-1', raw, (draft) => {
    const ability = draft.abilities.find((entry) => entry.id === 'ability-1');
    assert.ok(ability);
    ability.used = true;
  });
  assert.notEqual(used, undefined);
  assert.equal(store.display('sheet-1')?.abilities[0]?.used, true);

  const deleted = store.begin('sheet-1', raw, (draft) => {
    draft.abilities = draft.abilities.filter((entry) => entry.id !== 'ability-1');
  });
  assert.notEqual(deleted, undefined);
  assert.equal(store.display('sheet-1')?.abilities.length, 0);

  // Rejecting the delete restores the ability while keeping the Used mark.
  store.reject('sheet-1', deleted!);
  const restored = store.display('sheet-1');
  assert.equal(restored?.abilities.length, 1);
  assert.equal(restored?.abilities[0]?.used, true);
});

test('settling the same Nechronica command twice cannot decrement in-flight state twice', () => {
  const store = new NechronicaOptimisticSheets();
  const raw = serverSheet(5, 2);
  const token = setAp(store, 'sheet-1', raw, 3);
  assert.equal(store.pendingCount('sheet-1'), 1);

  store.reject('sheet-1', token);
  store.reject('sheet-1', token);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1'), undefined);

  const another = setAp(store, 'sheet-1', raw, 4);
  store.confirm('sheet-1', another);
  store.confirm('sheet-1', another);
  assert.equal(store.pendingCount('sheet-1'), 0);
  assert.equal(store.display('sheet-1')?.profile.currentAp, 4);
});
