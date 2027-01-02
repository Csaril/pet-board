import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { RoomStore } from './store.js';
import { isLayerEffectivelyVisible, orderSceneLayers } from '../src/shared/board-layers.js';

test('folder contents stay in global paint order', () => {
  const layers = [
    { id: 'lighting', orderIndex: 0, folderId: null },
    { id: 'background', orderIndex: 1, folderId: null },
    { id: 'labels', orderIndex: 0, folderId: 'portraits' },
    { id: 'portraits', orderIndex: 1, folderId: 'portraits' },
  ];
  const folders = [
    { id: 'portraits', orderIndex: 2 },
  ];
  assert.deepEqual(orderSceneLayers(layers, folders).map((entry) => entry.id), [
    'lighting',
    'background',
    'labels',
    'portraits',
  ]);
  assert.equal(isLayerEffectivelyVisible({ visible: true, folderId: 'portraits' }, [{ id: 'portraits', visible: false }]), false);
});

test('layer folders keep independent visibility and support root/folder moves', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-layer-folders-'));
  try {
    const store = new RoomStore(dataDir, 'Board');
    const first = store.createLayer('Первый');
    const second = store.createLayer('Второй');
    assert.equal(first.folderId, null);
    assert.equal(second.folderId, null);

    const folder = store.createLayerFolder('Персонажи');
    store.moveLayer(second.id, folder.id);
    assert.equal(store.getLayer(second.id)?.folderId, folder.id);
    assert.equal(store.getLayerFolders()[0]?.name, 'Персонажи');
    assert.equal(store.isLayerEffectivelyVisible(store.getLayer(second.id)!), true);

    store.updateLayerFolder(folder.id, { visible: false });
    assert.equal(store.getLayer(second.id)?.visible, true);
    assert.equal(store.isLayerEffectivelyVisible(store.getLayer(second.id)!), false);

    store.updateLayerFolder(folder.id, { visible: true });
    assert.equal(store.isLayerEffectivelyVisible(store.getLayer(second.id)!), true);

    store.moveLayer(second.id, null);
    assert.equal(store.getLayer(second.id)?.folderId, null);
    store.deleteLayerFolder(folder.id);
    assert.equal(store.getLayerFolder(folder.id), undefined);
    assert.equal(store.getLayer(first.id)?.folderId, null);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('layer folder UI and server commands are wired', () => {
  const app = readFileSync('src/client/app.ts', 'utf8');
  const index = readFileSync('src/pages/index.astro', 'utf8');
  const board = readFileSync('server/board.ts', 'utf8');
  assert.match(index, /id="layer-folder-create"/);
  assert.match(app, /renderLayerFolders/);
  assert.match(app, /layer-folder:create/);
  assert.match(app, /layer-folder:update/);
  assert.match(app, /layer-folder:move/);
  assert.match(app, /layer-folder:delete/);
  assert.match(app, /layer:move/);
  assert.match(app, /event\.stopPropagation\(\)/);
  assert.match(app, /dataset\.collapsed = String\(collapsed\.includes\(folder\.id\)\)/);
  assert.match(app, /folderElement\.dataset\.collapsed === 'true'/);
  assert.match(app, /rect\.top \+ rect\.height \/ 2/);
  assert.match(app, /headerRect\.height \/ 3/);
  assert.match(app, /updateDragScroll/);
  assert.match(board, /case 'layer-folder:create'/);
  assert.match(board, /case 'layer-folder:update'/);
  assert.match(board, /case 'layer-folder:move'/);
  assert.match(board, /case 'layer-folder:delete'/);
  assert.match(board, /case 'layer:move'/);
});

test('root free-space and mixed root folder positions stay atomic', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-layer-root-drop-'));
  try {
    const store = new RoomStore(dataDir, 'Board');
    const a = store.createLayer('A');
    const folderOne = store.createLayerFolder('Папка 1');
    store.createLayer('B');
    const folderTwo = store.createLayerFolder('Папка 2');
    store.createLayer('C');
    const child = store.createLayer('Дочерний', 'all-players', 'board', folderTwo.id);

    store.moveLayer(child.id, null, { targetId: a.id, position: 'before' });
    assert.equal(store.getLayer(child.id)?.folderId, null);

    store.moveLayerFolder(folderTwo.id, { targetId: folderOne.id, position: 'before' });
    const root = store.getLayers().filter((layer) => layer.folderId === null);
    assert.equal(root.some((layer) => layer.id === child.id), true);
    assert.equal(store.getLayerFolder(folderTwo.id)?.name, 'Папка 2');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('same-folder before and after positions stay atomic', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-layer-same-folder-'));
  try {
    const store = new RoomStore(dataDir, 'Board');
    const folder = store.createLayerFolder('Портреты');
    const labels = store.createLayer('Подписи', 'all-players', 'board', folder.id);
    const portraits = store.createLayer('Портреты', 'all-players', 'board', folder.id);
    const photos = store.createLayer('Фотографии', 'all-players', 'board', folder.id);

    store.moveLayer(photos.id, folder.id, { targetId: labels.id, position: 'before' });
    assert.deepEqual(
      store.getLayers().filter((layer) => layer.folderId === folder.id).sort((a, b) => b.orderIndex - a.orderIndex).map((layer) => layer.id),
      [portraits.id, photos.id, labels.id],
    );

    store.moveLayer(photos.id, folder.id, { targetId: labels.id, position: 'after' });
    assert.equal(store.getLayer(photos.id)?.folderId, folder.id);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('layer move is atomic across root and folders', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-layer-moves-'));
  try {
    const store = new RoomStore(dataDir, 'Board');
    store.createLayer('Фон');
    const rootTwo = store.createLayer('Освещение');
    const portraits = store.createLayerFolder('Портреты');
    const characters = store.createLayerFolder('Персонажи');
    const labels = store.createLayer('Подписи', 'all-players', 'board', portraits.id);
    const portrait = store.createLayer('Портреты', 'all-players', 'board', portraits.id);
    const player = store.createLayer('Игроки', 'all-players', 'board', characters.id);
    const enemy = store.createLayer('Противники', 'all-players', 'board', characters.id);

    store.moveLayer(labels.id, null, { targetId: rootTwo.id, position: 'before' });
    assert.equal(store.getLayer(labels.id)?.folderId, null);
    assert.equal(store.getLayer(portraits.id), undefined);
    assert.equal(store.getLayer(portrait.id)?.folderId, portraits.id);
    assert.equal(store.getLayer(player.id)?.folderId, characters.id);
    assert.equal(store.getLayer(enemy.id)?.folderId, characters.id);

    store.moveLayer(portrait.id, characters.id, { targetId: enemy.id, position: 'before' });
    assert.equal(store.getLayer(portrait.id)?.folderId, characters.id);
    const interfolderIds = store.getLayers().filter((layer) => layer.folderId === characters.id).map((layer) => layer.id);
    assert.equal(new Set(interfolderIds).size, 3);
    assert.ok(interfolderIds.includes(player.id));
    assert.ok(interfolderIds.includes(portrait.id));
    assert.ok(interfolderIds.includes(enemy.id));

    store.moveLayer(portrait.id, characters.id, { targetId: player.id, position: 'before' });
    const finalIds = store.getLayers().filter((layer) => layer.folderId === characters.id).map((layer) => layer.id);
    assert.equal(new Set(finalIds).size, 3);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('deleting a non-empty folder preserves and re-roots all child layers', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-layer-folder-delete-'));
  try {
    const store = new RoomStore(dataDir, 'Board');
    const root = store.createLayer('Корень');
    const folder = store.createLayerFolder('Группа');
    const one = store.createLayer('Слой 1', 'all-players', 'board', folder.id);
    const two = store.createLayer('Слой 2', 'gm-only', 'board', folder.id);

    store.deleteLayerFolder(folder.id);

    assert.equal(store.getLayerFolder(folder.id), undefined);
    assert.equal(store.getLayer(one.id)?.folderId, null);
    assert.equal(store.getLayer(two.id)?.folderId, null);
    assert.equal(store.getLayer(root.id)?.name, 'Корень');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
