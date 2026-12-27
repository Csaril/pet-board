import { randomUUID } from 'node:crypto';
import type { BoardScene, BoardToken, CharacterSheet, SheetCharacteristicKey } from '../src/shared/board.js';
import { BLEACH_TOKEN_STATUSES, type BleachTokenStatus } from '../src/shared/board.js';
import { SYSTEM_MISMATCH } from './board.js';
import { BoardCommandError } from './errors.js';
import { activeSystemMetadata } from './sheets.js';
import type { Identity, RoomStore } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { reconcileSystemInitiative } from './initiative-sync.js';
import type { SystemTokenImageChanges } from './system-contract.js';
import { objectValue, owns, text } from './validation.js';

type Command = Record<string, unknown> & { type?: string; requestId?: unknown };

const MIN_TOKEN_SIZE = 24;
const MAX_TOKEN_SIZE = 2000;
const DEFAULT_TOKEN_SIZE = 64;
const TOKEN_ALREADY_PLACED = 'TOKEN_ALREADY_PLACED';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Copies the opaque Nechronica payload without interpreting its schema version.
 * Only the per-encounter state is reset, so legacy and current token sheets keep
 * all other fields (including unknown additive ones) byte-for-byte.
 */
function duplicateSheetData(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const clone = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  if (isRecord(clone.profile) && typeof clone.profile.maxAp === 'number') {
    clone.profile.currentAp = clone.profile.maxAp;
  }
  clone.abilities = duplicateEntries(clone.abilities, 'ability');
  clone.bodyParts = isRecord(clone.bodyParts)
    ? Object.fromEntries(Object.entries(clone.bodyParts).map(([zone, entries]) => [zone, duplicateEntries(entries, 'body')]))
    : clone.bodyParts;
  clone.fetters = duplicateEntries(clone.fetters, 'fetter');
  clone.memories = duplicateEntries(clone.memories, 'memory');
  return clone;
}

function duplicateEntries(value: unknown, kind: 'ability' | 'body' | 'fetter' | 'memory'): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) => {
    if (!isRecord(entry)) return entry;
    const next: Record<string, unknown> = { ...entry, id: randomUUID() };
    if (kind === 'ability' || kind === 'body') {
      next.used = false;
      next.hidden = true;
    }
    if (kind === 'body') next.destroyed = false;
    return next;
  });
}

function duplicateTokenName(source: string, taken: Set<string>): string {
  const stem = source.trim() || 'Без имени';
  for (let index = 1; index < 10_000; index += 1) {
    const suffix = index === 1 ? ' (копия)' : ` (копия ${index})`;
    const name = `${stem.slice(0, Math.max(1, 80 - suffix.length)).trimEnd()}${suffix}`;
    if (!taken.has(name)) return name;
  }
  throw new BoardCommandError('Не удалось подобрать имя для копии токена.');
}
function number(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new BoardCommandError(`Недопустимое значение ${label}.`);
  }
  return value;
}
function gmOnly(identity: Identity): void {
  if (identity.role !== 'gm') throw new BoardCommandError('Это действие доступно только ведущему.');
}
/**
 * Tokens are shared core infrastructure. The fixed system opts in through its
 * manifest capability, so adding another token-enabled system never requires
 * duplicating the command handlers.
 */
function requireTokenSystem(store: RoomStore): void {
  if (!store.supportsTokens) {
    throw new BoardCommandError('Токены недоступны для игровой системы этой комнаты.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}
function sceneValue(store: RoomStore, identity: Identity, value: unknown): BoardScene {
  const scene: BoardScene = value === undefined ? store.activeScene : value === 'board' ? 'board' : value === 'battle' ? 'battle' : (() => {
    throw new BoardCommandError('Недопустимая сцена.');
  })();
  if (scene === 'battle' && !store.supportsBattleMap) {
    throw new BoardCommandError('Боевая карта доступна только системе, которая её поддерживает.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (identity.role !== 'gm' && scene !== store.activeScene) {
    throw new BoardCommandError('Игрок не может изменять неактивную сцену.');
  }
  return scene;
}
function layerInScene(store: RoomStore, id: string, scene: BoardScene): ReturnType<RoomStore['getLayer']> {
  const layer = store.getLayer(id);
  if (!layer) throw new BoardCommandError('Слой не найден.');
  if (layer.scene !== scene) throw new BoardCommandError('Слой относится к другой сцене.');
  return layer;
}
function square(value: unknown, label: string): number {
  return Math.round(number(value, label, MIN_TOKEN_SIZE, MAX_TOKEN_SIZE));
}
function alreadyPlaced(placement: BoardToken): BoardCommandError {
  return new BoardCommandError(
    placement.tokenId ? 'Этот токен уже размещён на этой сцене.' : 'Токен вашего листа уже размещён на этой сцене.',
    { code: TOKEN_ALREADY_PLACED, statusCode: 409 },
  );
}
/**
 * A token entity or sheet may have one placement per scene. The two scenes are
 * independent: the same character can stand on the main board and on the battle
 * map at the same time, with separate coordinates, size and layer.
 */
function placementInScene(
  store: RoomStore,
  scene: BoardScene,
  predicate: (placement: BoardToken) => boolean,
): BoardToken | undefined {
  return store.getBoardTokens(scene).find(predicate);
}
function tokenSheet(store: RoomStore, identity: Identity, value: unknown): CharacterSheet {
  const id = text(value, 'ID листа', 64);
  const sheet = store.getSheet(id);
  if (!sheet) throw new BoardCommandError('Лист персонажа не найден.');
  if (sheet.kind !== 'character') throw new BoardCommandError('Размещать можно только лист персонажа.');
  if (sheet.assignedPlayerId !== identity.participantId) throw new BoardCommandError('Размещать можно только назначенный вам лист персонажа.');
  const active = store.fixedSystem;
  if (!active || sheet.systemId !== active.id || sheet.systemVersion !== active.version) {
    throw new BoardCommandError('Лист относится к другой игровой системе.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (!sheet.portraitAssetId) throw new BoardCommandError('Для создания токена сначала добавьте портрет персонажа.');
  if (!store.getAsset(sheet.portraitAssetId)) throw new BoardCommandError('Изображение портрета не найдено.');
  return sheet;
}
function playerLayer(store: RoomStore, scene: BoardScene): ReturnType<RoomStore['getLayer']> {
  const layers = store.getLayers(scene).filter((layer) => layer.audience === 'all-players' && layer.visible && !layer.locked);
  if (layers.length > 0) return layers[layers.length - 1];
  return store.createLayer('Токены игроков', 'all-players', scene);
}

/**
 * Finds a free spot for a board copy. Offsets are world units, so the result is
 * independent of the camera zoom and the copy never lands on the source.
 */
const DUPLICATE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [32, 0], [0, 32], [32, 32], [-32, 0], [0, -32], [-32, -32],
  [64, 0], [0, 64], [64, 64], [-64, 0], [0, -64], [-64, -64],
];
function overlaps(placement: BoardToken, x: number, y: number, width: number, height: number): boolean {
  return x < placement.x + placement.width && x + width > placement.x
    && y < placement.y + placement.height && y + height > placement.y;
}
function duplicatePosition(source: BoardToken, placements: BoardToken[]): { x: number; y: number } {
  for (const [dx, dy] of DUPLICATE_OFFSETS) {
    const x = source.x + dx;
    const y = source.y + dy;
    if (!placements.some((placement) => overlaps(placement, x, y, source.width, source.height))) return { x, y };
  }
  const [firstX, firstY] = DUPLICATE_OFFSETS[0]!;
  return { x: source.x + firstX, y: source.y + firstY };
}

/**
 * Shared token commands for every system that declares the `tokens` capability.
 *
 * GM token entities live in `nechronica_tokens` (the historical table name)
 * with a dedicated system-owned sheet; player tokens point directly at the
 * player's assigned sheet. Board placements are stored separately, so moving or
 * resizing never copies token content.
 */
async function executeTokenCommandInner(store: RoomStore, identity: Identity, raw: unknown): Promise<unknown> {
  const command = objectValue(raw, 'Команда') as Command;
  requireTokenSystem(store);
  switch (command.type) {
    case 'token:folder:create': {
      gmOnly(identity);
      if (Object.keys(command).some((key) => !['type', 'requestId', 'name'].includes(key))) {
        throw new BoardCommandError('Некорректная команда создания папки.');
      }
      const name = text(command.name, 'Название папки', 48);
      return { folder: store.createTokenFolder(name) };
    }
    case 'token:folder:rename': {
      gmOnly(identity);
      if (Object.keys(command).some((key) => !['type', 'requestId', 'id', 'name'].includes(key))) {
        throw new BoardCommandError('Некорректная команда переименования папки.');
      }
      const id = text(command.id, 'ID папки', 64);
      const name = text(command.name, 'Название папки', 48);
      if (!store.renameTokenFolder(id, name)) throw new BoardCommandError('Папка токенов не найдена.');
      return;
    }
    case 'token:folder:delete': {
      gmOnly(identity);
      if (Object.keys(command).some((key) => !['type', 'requestId', 'id'].includes(key))) {
        throw new BoardCommandError('Некорректная команда удаления папки.');
      }
      if (!store.deleteTokenFolder(text(command.id, 'ID папки', 64))) {
        throw new BoardCommandError('Папка токенов не найдена.');
      }
      return;
    }
    case 'token:folder:assign': {
      gmOnly(identity);
      if (Object.keys(command).some((key) => !['type', 'requestId', 'tokenId', 'folderId'].includes(key))) {
        throw new BoardCommandError('Некорректная команда распределения токена.');
      }
      const tokenId = text(command.tokenId, 'ID токена', 64);
      if (!store.getToken(tokenId)) throw new BoardCommandError('Токен не найден.');
      const folderId = command.folderId === null ? null : text(command.folderId, 'ID папки', 64);
      if (folderId && !store.getTokenFoldersFor(identity).some((folder) => folder.id === folderId)) {
        throw new BoardCommandError('Папка токенов не найдена.');
      }
      if (!store.setTokenFolder(tokenId, folderId)) throw new BoardCommandError('Не удалось распределить токен по папке.');
      return;
    }
    case 'token:visibility:set': {
      gmOnly(identity);
      if (Object.keys(command).some((key) => !['type', 'requestId', 'tokenId', 'visibleToPlayers'].includes(key))) {
        throw new BoardCommandError('Некорректная команда изменения видимости токена.');
      }
      const tokenId = text(command.tokenId, 'ID токена', 64);
      if (!store.getToken(tokenId)) throw new BoardCommandError('Токен не найден.');
      if (typeof command.visibleToPlayers !== 'boolean') throw new BoardCommandError('Некорректное значение видимости токена.');
      if (!store.setTokenVisibility(tokenId, command.visibleToPlayers)) {
        throw new BoardCommandError('Не удалось изменить видимость токена.');
      }
      return { visibleToPlayers: command.visibleToPlayers };
    }
    case 'token:create': {
      gmOnly(identity);
      const name = text(command.name, 'Название токена', 80);
      const assetId = text(command.assetId, 'ID ресурса', 64);
      if (!store.getAsset(assetId)) throw new BoardCommandError('Изображение токена не найдено.');
      const active = activeSystemMetadata(store);
      const module = await loadSystemServer(active.id, active.version);
      const defaults = module.sheetDefaults();
      const prepared = module.prepareTokenSheet?.(defaults, assetId);
      const sheetId = randomUUID();
      const tokenId = randomUUID();
      store.createToken(
        { id: tokenId, name, assetId: prepared?.tokenAssetId ?? assetId, sheetId },
        {
          id: sheetId, creatorId: identity.participantId, creatorName: identity.name,
          assignedPlayerId: null, assignedPlayerName: null,
          systemId: active.id, systemVersion: active.version, schemaVersion: active.sheetSchemaVersion,
          characterName: name, portraitAssetId: prepared?.portraitAssetId ?? assetId,
          tokenAssetId: prepared?.tokenAssetId ?? null,
          characteristics: defaults.characteristics as Record<SheetCharacteristicKey, number>,
          fate: defaults.fate, systemData: prepared?.systemData ?? defaults.systemData,
        },
      );
      return { tokenId, sheetId };
    }
    case 'token:update': {
      gmOnly(identity);
      const token = store.getToken(text(command.id, 'ID токена', 64));
      if (!token) throw new BoardCommandError('Токен не найден.');
      const changes = objectValue(command.changes, 'Изменения токена');
      if (Object.keys(changes).length === 0 || Object.keys(changes).some((key) => key !== 'name' && key !== 'assetId')) {
        throw new BoardCommandError('Токен содержит недопустимые поля.');
      }
      const patch: { name?: string; assetId?: string } = {};
      if (owns(changes, 'name')) patch.name = text(changes.name, 'Название токена', 80);
      let systemImage: SystemTokenImageChanges | undefined;
      if (owns(changes, 'assetId')) {
        const assetId = text(changes.assetId, 'ID ресурса', 64);
        if (!store.getAsset(assetId)) throw new BoardCommandError('Изображение токена не найдено.');
        const sheet = store.getSheet(token.sheetId);
        const active = activeSystemMetadata(store);
        const module = await loadSystemServer(active.id, active.version);
        if (sheet && module.applyTokenImage) {
          systemImage = module.applyTokenImage(sheet, assetId);
        } else {
          patch.assetId = assetId;
        }
      }
      store.updateToken(token.id, patch);
      if (systemImage) {
        store.updateSheet(token.sheetId, {
          tokenAssetId: systemImage.tokenAssetId,
          ...(systemImage.portraitAssetId !== undefined ? { portraitAssetId: systemImage.portraitAssetId } : {}),
          ...(systemImage.systemData !== undefined ? { systemData: systemImage.systemData } : {}),
        });
      }
      return { tokenId: token.id, sheetId: token.sheetId };
    }
    case 'board-token:status:toggle': {
      const active = activeSystemMetadata(store);
      if (active.id !== 'bleach-wtm' || active.version !== '1.3.0') {
        throw new BoardCommandError('Статусы токенов доступны только в Bleach-WTM 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
      }
      const token = store.getBoardToken(text(command.id, 'ID токена на доске', 64));
      if (!token) throw new BoardCommandError('Токен на доске не найден.');
      const status = text(command.status, 'Статус', 32, false) as BleachTokenStatus;
      if (!(BLEACH_TOKEN_STATUSES as readonly string[]).includes(status)) {
        throw new BoardCommandError('Неизвестный статус токена.');
      }
      const next = token.statuses.includes(status)
        ? token.statuses.filter((entry) => entry !== status)
        : [...token.statuses, status];
      store.updateBoardToken(token.id, { statuses: [...new Set(next)] });
      return { statuses: next };
    }
    case 'token:duplicate': {
      gmOnly(identity);
      const source = store.getToken(text(command.id, 'ID токена', 64));
      if (!source) throw new BoardCommandError('Токен не найден.');
      const sheet = store.getSheet(source.sheetId);
      if (!sheet || sheet.kind !== 'token') throw new BoardCommandError('Лист токена не найден.');
      const active = activeSystemMetadata(store);
      if (sheet.systemId !== active.id || sheet.systemVersion !== active.version) {
        throw new BoardCommandError('Лист относится к другой игровой системе.', { code: SYSTEM_MISMATCH, statusCode: 409 });
      }
      if (!store.getAsset(source.assetId)) throw new BoardCommandError('Изображение токена не найдено.');
      const module = await loadSystemServer(active.id, active.version);
      const name = duplicateTokenName(source.name, new Set(store.getTokens().map((entry) => entry.name)));
      const tokenId = randomUUID();
      const sheetId = randomUUID();
      store.createToken(
        { id: tokenId, name, assetId: source.assetId, sheetId },
        {
          id: sheetId, creatorId: identity.participantId, creatorName: identity.name,
          assignedPlayerId: null, assignedPlayerName: null,
          systemId: sheet.systemId, systemVersion: sheet.systemVersion, schemaVersion: sheet.schemaVersion,
          characterName: name, portraitAssetId: sheet.portraitAssetId,
          tokenAssetId: sheet.tokenAssetId,
          characteristics: { ...sheet.characteristics },
          fate: sheet.fate, fontFamily: sheet.fontFamily,
          systemData: module.duplicateSheetData ? module.duplicateSheetData(sheet.systemData) : duplicateSheetData(sheet.systemData),
        },
      );
      return { tokenId, sheetId };
    }
    case 'token:delete': {
      gmOnly(identity);
      const token = store.getToken(text(command.id, 'ID токена', 64));
      if (!token) throw new BoardCommandError('Токен не найден.');
      store.deleteToken(token.id);
      return;
    }
    case 'token:place': {
      gmOnly(identity);
      const token = store.getToken(text(command.tokenId, 'ID токена', 64));
      if (!token) throw new BoardCommandError('Токен не найден.');
      const scene = sceneValue(store, identity, command.scene);
      const existing = placementInScene(store, scene, (placement) => placement.tokenId === token.id);
      if (existing) throw alreadyPlaced(existing);
      const layer = command.layerId === undefined
        ? store.getLayers(scene)[0]
        : layerInScene(store, text(command.layerId, 'ID слоя', 64), scene);
      if (!layer) throw new BoardCommandError('Слой не найден.');
      if (layer.locked) throw new BoardCommandError('Слой заблокирован.');
      const size = command.size === undefined ? DEFAULT_TOKEN_SIZE : square(command.size, 'size');
      const boardTokenId = randomUUID();
      store.createBoardToken({
        id: boardTokenId, tokenId: token.id, sheetId: null, layerId: layer.id,
        x: command.x === undefined ? 0 : number(command.x, 'x', -10_000_000, 10_000_000),
        y: command.y === undefined ? 0 : number(command.y, 'y', -10_000_000, 10_000_000),
        width: size, height: size,
      });
      return { tokenId: token.id, sheetId: token.sheetId, boardTokenId };
    }
    case 'sheet:token:place': {
      const sheet = tokenSheet(store, identity, command.sheetId);
      const scene = sceneValue(store, identity, command.scene);
      const existing = placementInScene(store, scene, (placement) => placement.sheetId === sheet.id);
      if (existing) throw alreadyPlaced(existing);
      const layer = playerLayer(store, scene);
      if (!layer) throw new BoardCommandError('Нет доступного слоя для токена.');
      const size = command.size === undefined ? DEFAULT_TOKEN_SIZE : square(command.size, 'size');
      const boardTokenId = randomUUID();
      store.createBoardToken({
        id: boardTokenId, tokenId: null, sheetId: sheet.id, layerId: layer.id,
        x: command.x === undefined ? 0 : number(command.x, 'x', -10_000_000, 10_000_000),
        y: command.y === undefined ? 0 : number(command.y, 'y', -10_000_000, 10_000_000),
        width: size, height: size,
      });
      return { sheetId: sheet.id, boardTokenId };
    }
    case 'board-token:update': {
      const token = store.getBoardToken(text(command.id, 'ID токена на доске', 64));
      if (!token) throw new BoardCommandError('Токен на доске не найден.');
      const scene = sceneValue(store, identity, command.scene);
      const layer = layerInScene(store, token.layerId, scene);
      if (!layer) throw new BoardCommandError('Слой токена не найден.');
      if (layer.locked) throw new BoardCommandError('Слой заблокирован.');
      const changes = objectValue(command.changes, 'Изменения токена');
      const allowed = identity.role === 'gm'
        ? new Set(['x', 'y', 'width', 'height', 'layerId'])
        : new Set(['x', 'y']);
      if (Object.keys(changes).length === 0 || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Токен содержит недопустимые поля.');
      }
      if (identity.role === 'player') {
        if (token.ownerId !== identity.participantId) throw new BoardCommandError('Можно двигать только свой токен.');
        if (layer.audience !== 'all-players' || !layer.visible) throw new BoardCommandError('Токен недоступен.');
      }
      const patch: Parameters<RoomStore['updateBoardToken']>[1] = {};
      if (owns(changes, 'x')) patch.x = number(changes.x, 'x', -10_000_000, 10_000_000);
      if (owns(changes, 'y')) patch.y = number(changes.y, 'y', -10_000_000, 10_000_000);
      if (owns(changes, 'width') || owns(changes, 'height')) {
        const size = square(owns(changes, 'width') ? changes.width : changes.height, 'size');
        patch.width = size;
        patch.height = size;
      }
      if (owns(changes, 'layerId')) {
        const target = layerInScene(store, text(changes.layerId, 'Целевой слой', 64), scene);
        if (!target) throw new BoardCommandError('Целевой слой не найден.');
        if (target.locked) throw new BoardCommandError('Целевой слой заблокирован.');
        patch.layerId = target.id;
      }
      store.updateBoardToken(token.id, patch);
      return;
    }
    case 'board-token:duplicate': {
      const source = store.getBoardToken(text(command.id, 'ID токена на доске', 64));
      if (!source) throw new BoardCommandError('Токен на доске не найден.');
      const layer = store.getLayer(source.layerId);
      if (!layer) throw new BoardCommandError('Слой токена не найден.');
      if (layer.locked) throw new BoardCommandError('Слой заблокирован.');
      if (identity.role !== 'gm') {
        if (source.ownerId === null || source.ownerId !== identity.participantId) {
          throw new BoardCommandError('Можно дублировать только свой токен.');
        }
        if (layer.audience !== 'all-players' || !layer.visible) throw new BoardCommandError('Токен недоступен.');
        if (layer.scene !== store.activeScene) throw new BoardCommandError('Игрок не может изменять неактивную сцену.');
      }
      // Only the placement is copied. Both copies keep the same token entity
      // and sheet, so every game-state change stays shared. The source itself
      // is not an obstacle: the first copy appears 32 world units to the right,
      // and only other placements push it to the next deterministic offset.
      const position = duplicatePosition(
        source,
        store.getBoardTokens(layer.scene).filter((entry) => entry.layerId === layer.id && entry.id !== source.id),
      );
      const boardTokenId = randomUUID();
      store.createBoardToken({
        id: boardTokenId,
        tokenId: source.tokenId,
        sheetId: source.tokenId === null ? source.sheetId : null,
        layerId: layer.id,
        x: position.x, y: position.y,
        width: source.width, height: source.height,
        statuses: source.statuses,
      });
      return { boardTokenId, tokenId: source.tokenId, sheetId: source.sheetId };
    }
    case 'board-token:delete': {
      const token = store.getBoardToken(text(command.id, 'ID токена на доске', 64));
      if (!token) throw new BoardCommandError('Токен на доске не найден.');
      if (identity.role !== 'gm' && (token.ownerId === null || token.ownerId !== identity.participantId)) {
        throw new BoardCommandError('Можно убрать с доски только свой токен.');
      }
      const layer = store.getLayer(token.layerId);
      if (layer?.locked) throw new BoardCommandError('Слой заблокирован.');
      if (identity.role !== 'gm' && (!layer || layer.audience !== 'all-players' || !layer.visible)) {
        throw new BoardCommandError('Токен недоступен.');
      }
      // Only the placement is removed. The sheet, portrait and character data
      // stay, so the player can place the same token again later. Library NPC
      // tokens also reset their revealed abilities/body parts inside this call.
      store.deleteBoardToken(token.id);
      return;
    }
    default:
      throw new BoardCommandError('Неизвестная команда токена.');
  }
}

/** Public entry point: refreshes an existing system initiative after a token change. */
export async function executeTokenCommand(store: RoomStore, identity: Identity, raw: unknown): Promise<unknown> {
  const result = await executeTokenCommandInner(store, identity, raw);
  await reconcileSystemInitiative(store);
  return result;
}
