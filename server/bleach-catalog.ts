import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { CharacterSheet } from '../src/shared/board.js';
import {
  BLEACH_CATALOG_SECTION_DEFINITIONS,
  bleachCatalogSection,
  isBleachCatalogTier,
  type BleachCatalog,
  type BleachCatalogEntry,
  type BleachCatalogScope,
  type BleachCatalogSectionId,
  type BleachCatalogTier,
} from '../src/shared/bleach-catalog.js';
import {
  bleachWtmMechanicCatalogEntries,
  bleachWtmMechanicDefinition,
  bleachWtmMechanicIdFromCatalogEntryId,
} from '../src/modules/system/bleach-wtm/mechanics.js';
import { BLEACH_WTM_LIMITS } from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import { BLEACH_WTM_LATEST_VERSION, BLEACH_WTM_SYSTEM_ID } from '../src/modules/system/bleach-wtm/module.js';
import { BoardCommandError } from './errors.js';
import type { Identity, RoomStore } from './store.js';

const SYSTEM_ID = BLEACH_WTM_SYSTEM_ID;
const SYSTEM_VERSION = BLEACH_WTM_LATEST_VERSION;
const SYSTEM_MISMATCH = 'SYSTEM_MISMATCH';
const SEED_VERSION = '1';
const MAX_CATALOG_ENTRIES = 200;
const SEED_DESCRIPTION = 'Тестовая запись каталога. Не влияет на игровые правила';

type Db = Database.Database;

interface EntryRow {
  id: string;
  section: string;
  tier: number | null;
  image_asset_id: string | null;
  name: string;
  description: string;
  order_index: number;
  created_at: string;
}

const SECTION_IDS = BLEACH_CATALOG_SECTION_DEFINITIONS.map((section) => section.id) as BleachCatalogSectionId[];
const SECTION_SQL = SECTION_IDS.map((id) => `'${id}'`).join(', ');

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BoardCommandError(`${label} должен быть объектом.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, maxLength: number, allowEmpty = true): string {
  if (typeof value !== 'string') throw new BoardCommandError(`${label}: ожидается текст.`);
  const trimmed = value.trim();
  if ((!allowEmpty && trimmed.length < 1) || trimmed.length > maxLength) {
    throw new BoardCommandError(`${label}: допустимо ${allowEmpty ? 'до' : 'от 1 до'} ${maxLength} символов.`);
  }
  return trimmed;
}

function assertKeys(command: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(['type', 'requestId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError('Некорректная команда каталога Bleach-WTM.');
  }
}

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function assetIdValue(value: unknown, store: RoomStore, identity: Identity, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 64) throw new BoardCommandError(`${label}: выберите изображение.`);
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function sectionValue(value: unknown): BleachCatalogSectionId {
  const section = bleachCatalogSection(value);
  if (!section) throw new BoardCommandError('Неизвестный раздел каталога Bleach-WTM.');
  return section.id as BleachCatalogSectionId;
}

function tierForSection(value: unknown, sectionId: BleachCatalogSectionId): BleachCatalogTier | null {
  const section = bleachCatalogSection(sectionId)!;
  if (!section.personal) {
    if (value !== null && value !== undefined) throw new BoardCommandError('Tier задаётся только для личных способностей.');
    return null;
  }
  if (!isBleachCatalogTier(value)) throw new BoardCommandError('Укажите Tier личной способности от 1 до 5.');
  return value;
}

/* ---------- Schema and one-time seed ---------- */

/**
 * Room-local Bleach-WTM catalog. The table is independent from character
 * sheets, so a copied preset is a standalone ability snapshot.
 */
export function ensureBleachCatalogSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bleach_catalog_entries (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK (section IN (${SECTION_SQL})),
      tier INTEGER CHECK (tier IN (1, 2, 3, 4, 5)),
      image_asset_id TEXT REFERENCES assets(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS bleach_catalog_entries_section
      ON bleach_catalog_entries(section, order_index, created_at, id);
    CREATE INDEX IF NOT EXISTS bleach_catalog_entries_asset
      ON bleach_catalog_entries(image_asset_id);

    CREATE TABLE IF NOT EXISTS bleach_catalog_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

/**
 * Seeds exactly two ordinary placeholders for each of the thirteen terminal
 * lists (26 rows total). The stored seed version ensures that a deleted entry
 * never returns after a restart.
 */
export function ensureBleachCatalogSeeded(db: Db): void {
  const seeded = db.prepare('SELECT value FROM bleach_catalog_meta WHERE key = ?').get('seed_version') as { value: string } | undefined;
  if (seeded) return;
  db.transaction(() => {
    const insert = db.prepare(`INSERT OR IGNORE INTO bleach_catalog_entries
      (id, section, tier, image_asset_id, name, description, order_index)
      VALUES (?, ?, ?, NULL, ?, ?, ?)`);
    for (const section of BLEACH_CATALOG_SECTION_DEFINITIONS) {
      for (let index = 0; index < 2; index += 1) {
        const id = `bcat-${section.id}-${index + 1}`;
        const tier = section.personal ? (index === 0 ? 1 : 5) : null;
        const name = `Тестовая запись «${section.label}» ${index + 1}`;
        insert.run(id, section.id, tier, name, SEED_DESCRIPTION, index);
      }
    }
    db.prepare('INSERT OR REPLACE INTO bleach_catalog_meta (key, value) VALUES (?, ?)').run('seed_version', SEED_VERSION);
  })();
}

/* ---------- Row mapping and filtering ---------- */

function toEntry(row: EntryRow): BleachCatalogEntry {
  const section = bleachCatalogSection(row.section)!;
  return {
    id: row.id,
    scope: section.scope,
    tab: section.tab,
    section: section.id,
    tier: isBleachCatalogTier(row.tier) ? row.tier : null,
    orderIndex: row.order_index,
    name: row.name,
    description: row.description,
    imageAssetId: row.image_asset_id,
    mechanicId: null,
  };
}

function listEntries(db: Db): BleachCatalogEntry[] {
  return (db.prepare('SELECT * FROM bleach_catalog_entries ORDER BY order_index ASC, created_at ASC, id ASC')
    .all() as EntryRow[]).map(toEntry);
}

function entryOrder(entry: BleachCatalogEntry): number {
  const section = bleachCatalogSection(entry.section)!;
  return section.orderIndex * 1_000_000 + entry.orderIndex;
}

function compareEntries(left: BleachCatalogEntry, right: BleachCatalogEntry): number {
  const difference = entryOrder(left) - entryOrder(right);
  return difference !== 0 ? difference : left.id.localeCompare(right.id);
}

function entriesForScope(entries: readonly BleachCatalogEntry[], scope: BleachCatalogScope): BleachCatalogEntry[] {
  return entries.filter((entry) => entry.scope === scope);
}

/**
 * Catalog view for one identity. A player receives only the player scope:
 * NPC rows are filtered before serialization, so they never leave the server.
 */
export function getBleachCatalogFor(store: RoomStore, identity: Identity): BleachCatalog | undefined {
  if (store.roomSystem.id !== SYSTEM_ID || store.roomSystem.version !== SYSTEM_VERSION) return undefined;
  ensureBleachCatalogSeeded(store.db);
  const stored = listEntries(store.db);
  const mechanics = bleachWtmMechanicCatalogEntries();
  const all = [...stored, ...mechanics];
  const entries = identity.role === 'gm'
    ? entriesForScope(all, 'player').concat(entriesForScope(all, 'npc'))
    : entriesForScope(all, 'player');
  return { entries: entries.sort(compareEntries) };
}

/** True when an asset belongs to a catalog entry the identity is allowed to see. */
export function isBleachCatalogAssetReadable(db: Db, assetId: string, identity: Identity): boolean {
  if (identity.role === 'gm') return true;
  const playerSections = BLEACH_CATALOG_SECTION_DEFINITIONS
    .filter((section) => section.scope === 'player')
    .map((section) => section.id) as string[];
  if (!playerSections.length) return false;
  const placeholders = playerSections.map(() => '?').join(', ');
  const row = db.prepare(`SELECT 1 FROM bleach_catalog_entries
    WHERE image_asset_id = ? AND section IN (${placeholders}) LIMIT 1`).get(assetId, ...playerSections);
  return Boolean(row);
}

/* ---------- GM management ---------- */

function requireBleachRoom(store: RoomStore): void {
  if (store.roomSystem.id !== SYSTEM_ID || store.roomSystem.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Каталог доступен только в комнате Bleach-WTM 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function requireGm(identity: Identity): void {
  if (identity.role !== 'gm') throw new BoardCommandError('Управлять каталогом может только ведущий.', { statusCode: 403 });
}

function getEntry(db: Db, id: string): EntryRow | undefined {
  return db.prepare('SELECT * FROM bleach_catalog_entries WHERE id = ?').get(id) as EntryRow | undefined;
}

function nextOrder(db: Db, section: BleachCatalogSectionId): number {
  return (db.prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM bleach_catalog_entries WHERE section = ?')
    .get(section) as { next: number }).next;
}

interface EntryFields {
  section: BleachCatalogSectionId;
  tier: BleachCatalogTier | null;
  imageAssetId: string | null;
  name: string;
  description: string;
}

function entryFields(input: Record<string, unknown>, store: RoomStore, identity: Identity, fixedSection?: BleachCatalogSectionId): EntryFields {
  const section = fixedSection ?? sectionValue(input.section);
  return {
    section,
    tier: tierForSection(input.tier ?? null, section),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение записи каталога'),
    name: text(input.name ?? '', 'Название записи каталога', BLEACH_WTM_LIMITS.abilityName, false),
    description: text(input.description ?? '', 'Описание записи каталога', BLEACH_WTM_LIMITS.abilityDescription),
  };
}

function rewriteOrders(db: Db, section: BleachCatalogSectionId, orderedIds: readonly string[]): void {
  const statement = db.prepare('UPDATE bleach_catalog_entries SET order_index = ?, updated_at = CURRENT_TIMESTAMP WHERE section = ? AND id = ?');
  orderedIds.forEach((id, index) => statement.run(index, section, id));
}

/**
 * Moves a stored entry inside its section. Registered mechanics are never
 * stored and therefore cannot be moved, edited or deleted by a GM.
 */
function moveEntry(db: Db, id: string, command: Record<string, unknown>): void {
  const current = getEntry(db, id);
  if (!current) throw new BoardCommandError('Запись каталога не найдена.');
  const section = current.section as BleachCatalogSectionId;
  const siblings = (db.prepare('SELECT id FROM bleach_catalog_entries WHERE section = ? ORDER BY order_index ASC, created_at ASC, id ASC')
    .all(section) as Array<{ id: string }>).map((row) => row.id);
  const index = siblings.indexOf(id);
  if (index < 0) throw new BoardCommandError('Запись каталога не найдена.');
  let target: number;
  if (owns(command, 'beforeId')) {
    const beforeId = text(command.beforeId, 'ID записи каталога', 64, false);
    const beforeIndex = siblings.indexOf(beforeId);
    if (beforeIndex < 0) throw new BoardCommandError('Целевая запись каталога не найдена.');
    // Removing the dragged row first shifts any later insertion point left.
    target = index < beforeIndex ? beforeIndex - 1 : beforeIndex;
  } else {
    const direction = command.direction === 'up' || command.direction === 'down'
      ? command.direction
      : (() => { throw new BoardCommandError('Укажите направление перемещения.'); })();
    target = direction === 'up' ? index - 1 : index + 1;
  }
  if (target < 0 || target >= siblings.length || target === index) return;
  const next = [...siblings];
  next.splice(index, 1);
  next.splice(target, 0, id);
  rewriteOrders(db, section, next);
}

/**
 * Executes a GM-only catalog command. All validation happens on the server;
 * the client only supplies ids and editable display fields.
 */
export function executeBleachCatalogCommand(store: RoomStore, identity: Identity, raw: unknown): unknown {
  requireBleachRoom(store);
  requireGm(identity);
  ensureBleachCatalogSeeded(store.db);
  const command = objectValue(raw, 'Команда каталога');
  const db = store.db;
  switch (command.type) {
    case 'catalog:entry:create': {
      assertKeys(command, ['section', 'tier', 'item']);
      const section = sectionValue(command.section);
      const item = objectValue(command.item, 'Запись каталога');
      const fields = entryFields({ ...item, section, tier: command.tier ?? item.tier }, store, identity, section);
      const id = randomUUID();
      db.prepare(`INSERT INTO bleach_catalog_entries
        (id, section, tier, image_asset_id, name, description, order_index)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, fields.section, fields.tier, fields.imageAssetId, fields.name, fields.description, nextOrder(db, section));
      return { id };
    }
    case 'catalog:entry:update': {
      assertKeys(command, ['id', 'changes']);
      const id = text(command.id, 'ID записи каталога', 64, false);
      const current = getEntry(db, id);
      if (!current) throw new BoardCommandError('Запись каталога не найдена.');
      const changes = objectValue(command.changes, 'Изменения записи каталога');
      const allowed = new Set(['section', 'tier', 'imageAssetId', 'name', 'description']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения записи каталога содержат неизвестное поле.');
      }
      const section = owns(changes, 'section') ? sectionValue(changes.section) : current.section as BleachCatalogSectionId;
      const fields = entryFields({
        section,
        tier: owns(changes, 'tier') ? changes.tier : current.tier,
        imageAssetId: owns(changes, 'imageAssetId') ? changes.imageAssetId : current.image_asset_id,
        name: owns(changes, 'name') ? changes.name : current.name,
        description: owns(changes, 'description') ? changes.description : current.description,
      }, store, identity, section);
      const sectionChanged = section !== current.section;
      db.prepare(`UPDATE bleach_catalog_entries SET
        section = ?, tier = ?, image_asset_id = ?, name = ?, description = ?,
        order_index = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`)
        .run(fields.section, fields.tier, fields.imageAssetId, fields.name, fields.description,
          sectionChanged ? nextOrder(db, section) : current.order_index, id);
      if (sectionChanged) {
        const remaining = (db.prepare('SELECT id FROM bleach_catalog_entries WHERE section = ? AND id <> ? ORDER BY order_index ASC, created_at ASC, id ASC')
          .all(current.section, id) as Array<{ id: string }>).map((row) => row.id);
        rewriteOrders(db, current.section as BleachCatalogSectionId, remaining);
      }
      return { ok: true };
    }
    case 'catalog:entry:delete': {
      assertKeys(command, ['id']);
      const id = text(command.id, 'ID записи каталога', 64, false);
      const current = getEntry(db, id);
      if (!current) throw new BoardCommandError('Запись каталога не найдена.');
      db.transaction(() => {
        db.prepare('DELETE FROM bleach_catalog_entries WHERE id = ?').run(id);
        const remaining = (db.prepare('SELECT id FROM bleach_catalog_entries WHERE section = ? ORDER BY order_index ASC, created_at ASC, id ASC')
          .all(current.section) as Array<{ id: string }>).map((row) => row.id);
        rewriteOrders(db, current.section as BleachCatalogSectionId, remaining);
      })();
      return { ok: true };
    }
    case 'catalog:entry:move': {
      assertKeys(command, ['id', 'direction', 'beforeId']);
      const id = text(command.id, 'ID записи каталога', 64, false);
      moveEntry(db, id, command);
      return { ok: true };
    }
    default:
      throw new BoardCommandError('Неизвестная команда каталога Bleach-WTM.');
  }
}

/* ---------- Adding presets to sheets ---------- */

export interface ResolvedBleachCatalogAddition {
  entry: BleachCatalogEntry;
}

function assertEntryUsable(identity: Identity, sheet: CharacterSheet, entry: BleachCatalogEntry): void {
  if (identity.role === 'gm') {
    if (entry.scope === 'npc' && sheet.kind !== 'token') {
      throw new BoardCommandError('NPC-пресеты можно добавлять только в лист NPC-токена.');
    }
    return;
  }
  if (entry.scope !== 'player') throw new BoardCommandError('Этот пресет недоступен игрокам.');
}

function resolveEntry(db: Db, presetId: string): BleachCatalogEntry {
  const mechanicId = bleachWtmMechanicIdFromCatalogEntryId(presetId);
  if (mechanicId) {
    const definition = bleachWtmMechanicDefinition(mechanicId);
    if (!definition) throw new BoardCommandError('Игромех каталога не найден.');
    return {
      id: presetId,
      scope: definition.scope,
      tab: definition.scope === 'player' ? 'personal' : 'races',
      section: definition.section,
      tier: definition.tier,
      orderIndex: definition.orderIndex,
      name: definition.name,
      description: definition.description,
      imageAssetId: null,
      mechanicId: definition.id,
    };
  }
  const row = getEntry(db, presetId);
  if (!row) throw new BoardCommandError('Запись каталога не найдена.');
  if (String(row.section) === '' || !bleachCatalogSection(row.section)) {
    throw new BoardCommandError('Запись каталога повреждена.');
  }
  return toEntry(row);
}

/**
 * Validates requested catalog entries against the target sheet and returns
 * independent copy payloads. The caller creates abilities with new ids; later
 * catalog edits never reach the copied ability.
 */
export function resolveBleachCatalogAdditions(
  store: RoomStore,
  identity: Identity,
  sheet: CharacterSheet,
  rawEntries: unknown,
): { additions: ResolvedBleachCatalogAddition[]; skipped: number } {
  requireBleachRoom(store);
  ensureBleachCatalogSeeded(store.db);
  if (!Array.isArray(rawEntries) || rawEntries.length === 0 || rawEntries.length > MAX_CATALOG_ENTRIES) {
    throw new BoardCommandError('Некорректный список записей каталога.');
  }
  const additions: ResolvedBleachCatalogAddition[] = [];
  for (const rawEntry of rawEntries) {
    const entry = objectValue(rawEntry, 'Запись каталога');
    const presetId = text(entry.presetId, 'ID пресета каталога', 96, false);
    const resolved = resolveEntry(store.db, presetId);
    assertEntryUsable(identity, sheet, resolved);
    additions.push({ entry: resolved });
  }
  return { additions, skipped: 0 };
}
