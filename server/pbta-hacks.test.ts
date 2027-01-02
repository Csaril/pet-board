import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RoomStore } from './store.js';

test('PbtA old sheets get magic zero and can update it', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-pbta-magic-'));
  try {
    const store = new RoomStore(dataDir, 'PbtA');
    store.initializeSystem('pbta-2d6', '1.0.0', { hack: 'potteriana' });
    store.createSheet({
      id: 'pbta-old-magic-sheet',
      creatorId: 'gm',
      creatorName: 'Keeper',
      assignedPlayerId: null,
      assignedPlayerName: null,
      systemId: 'pbta-2d6',
      systemVersion: '1.0.0',
      schemaVersion: 1,
      characterName: 'Old character',
      portraitAssetId: null,
      characteristics: { might: 1, insight: 2, glory: 3, will: 4 },
      fate: 0,
      systemData: null,
    });
    const old = store.getSheet('pbta-old-magic-sheet');
    assert.equal(old?.characteristics.magic, 0);
    store.updateSheet('pbta-old-magic-sheet', {
      characteristics: { ...old!.characteristics, magic: 5 },
    });
    assert.equal(store.getSheet('pbta-old-magic-sheet')?.characteristics.magic, 5);
    store.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('PbtA hack config persists in the real room schema', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-pbta-hack-'));
  try {
    const store = new RoomStore(dataDir, 'PbtA');
    store.initializeSystem('pbta-2d6', '1.0.0', { hack: 'cosmoopera' });
    store.updateSystemConfig({ hack: 'potteriana' });
    assert.equal(store.roomSystem.config.hack, 'potteriana');
    store.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('PbtA hacks, portraits, tokens and special records are wired', () => {
  const schema = readFileSync('src/modules/system/pbta-2d6/schema.ts', 'utf8');
  const client = readFileSync('src/modules/system/pbta-2d6/client.ts', 'utf8');
  const server = readFileSync('server/modules/pbta-2d6/server.ts', 'utf8');
  const index = readFileSync('src/pages/index.astro', 'utf8');
  const app = readFileSync('src/client/app.ts', 'utf8');
  const manifest = readFileSync('src/modules/manifest.ts', 'utf8');
  const sheetsServer = readFileSync('server/sheets.ts', 'utf8');
  const serverIndex = readFileSync('server/index.ts', 'utf8');

  assert.match(schema, /cosmoopera/);
  assert.match(schema, /potteriana/);
  assert.match(schema, /Храбрость/);
  assert.match(schema, /Хитрость/);
  assert.match(schema, /Разумность/);
  assert.match(schema, /Верность/);
  assert.match(schema, /Заклинания\/Артефакты/);
  assert.match(schema, /Особое/);
  assert.match(schema, /magic/);
  assert.match(index, /id="pbta-hack-select"/);
  assert.match(app, /room:system:config:set/);
  assert.doesNotMatch(serverIndex.slice(serverIndex.indexOf("if (input.type === 'room:system:config:set')"), serverIndex.indexOf("} else if (input.type === 'room:pov:set')")), /reconcileSystemInitiative/);
  assert.match(app, /const key = `\$\{roomId\}::\$\{system\.id\}@\$\{system\.version\}`/);
  assert.match(sheetsServer, /pbta\|nechronica\|bleach\|coc/);
  assert.match(manifest, /id: 'pbta-2d6'/);
  assert.match(manifest, /capabilities: \{ battleMap: false, tokens: true \}/);

  assert.match(client, /Кадрировать портрет/);
  assert.match(client, /pbta-header-gallery/);
  assert.match(client, /openSheetGallery/);
  assert.match(client, /pbta-sheet-tabs/);
  assert.match(client, /pbta-special-card/);
  assert.match(client, /pbta-special-description-input/);
  assert.match(client, /characteristicHack\.id === 'potteriana'/);
  assert.match(client, /name: 'Магия'/);
  assert.match(client, /nameInput\.addEventListener\('change'/);
  assert.match(client, /apply\.textContent = 'Применить'/);
  assert.match(client, /sheet:pbta:special:reference/);
  assert.match(client, /activePanelBySheet/);
  assert.match(client, /activePanelBySheet\.set/);

  assert.match(server, /sheet:pbta:special:create/);
  assert.match(server, /sheet:pbta:special:update/);
  assert.match(server, /sheet:pbta:special:delete/);
  assert.match(server, /sheet:pbta:special:reference/);
  assert.match(server, /sheet:pbta:image:set/);
  assert.match(server, /sheet:pbta:image:crop/);
  assert.match(server, /prepareTokenSheet/);
});
