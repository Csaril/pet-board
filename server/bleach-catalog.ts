import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { CharacterSheet } from '../src/shared/board.js';
import {
  BLEACH_ABILITY_REIATSU_NOTE_LENGTH,
  BLEACH_ABILITY_TAGS_MAX,
  BLEACH_ABILITY_TAG_LENGTH,
  BLEACH_CATALOG_SECTION_DEFINITIONS,
  bleachCatalogSection,
  bleachCatalogTierAllowed,
  isBleachCatalogScope,
  isBleachCatalogTier,
  type BleachCatalog,
  type BleachCatalogCategory,
  type BleachCatalogEntry,
  type BleachCatalogScope,
  type BleachCatalogSectionId,
  type BleachCatalogSettings,
  type BleachCatalogTier,
} from '../src/shared/bleach-catalog.js';
import {
  bleachWtmMechanicCatalogEntries,
  bleachWtmMechanicDefinition,
  bleachWtmMechanicIdFromCatalogEntryId,
} from '../src/modules/system/bleach-wtm/mechanics.js';
import { BLEACH_WTM_CATALOG_SEED_ENTRIES } from '../src/modules/system/bleach-wtm/catalog-seed.js';
import { BLEACH_WTM_LIMITS } from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import { BLEACH_WTM_LATEST_VERSION, BLEACH_WTM_SYSTEM_ID } from '../src/modules/system/bleach-wtm/module.js';
import { BoardCommandError } from './errors.js';
import type { Identity, RoomStore } from './store.js';

const SYSTEM_ID = BLEACH_WTM_SYSTEM_ID;
const SYSTEM_VERSION = BLEACH_WTM_LATEST_VERSION;
const SYSTEM_MISMATCH = 'SYSTEM_MISMATCH';
const SEED_VERSION = '4';
const MAX_CATALOG_ENTRIES = 200;
const LEGACY_SEED_DESCRIPTION = 'Тестовая запись каталога. Не влияет на игровые правила';

type Db = Database.Database;

interface EntryRow {
  id: string;
  section: string;
  category_id: string | null;
  tier: number | null;
  image_asset_id: string | null;
  name: string;
  description: string;
  order_index: number;
  created_at: string;
  mechanic_id?: string | null;
  ability_type?: string | null;
  tags?: string | null;
  reiatsu_cost_note?: string | null;
}

interface CategoryRow {
  id: string;
  scope: string;
  parent_id: string | null;
  section_id: string | null;
  name: string;
  order_index: number;
}

const SECTION_IDS = BLEACH_CATALOG_SECTION_DEFINITIONS.map((section) => section.id) as BleachCatalogSectionId[];
const SECTION_SQL = SECTION_IDS.map((id) => `'${id}'`).join(', ');

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BoardCommandError(`${label} должен быть объектом.`);
  return value as Record<string, unknown>;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new BoardCommandError(`Недопустимое значение ${label}.`);
  return value;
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
  if (!isBleachCatalogTier(value)) throw new BoardCommandError('Укажите Tier личной способности от 0 до 5.');
  return value;
}

/* ---------- Schema and one-time seed ---------- */

/**
 * Room-local Bleach-WTM catalog. The table is independent from character
 * sheets, so a copied preset is a standalone ability snapshot.
 */
export function ensureBleachCatalogSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bleach_catalog_categories (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('player', 'npc')),
      parent_id TEXT REFERENCES bleach_catalog_categories(id) ON DELETE RESTRICT,
      section_id TEXT,
      name TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS bleach_catalog_categories_parent
      ON bleach_catalog_categories(scope, parent_id, order_index);

    CREATE TABLE IF NOT EXISTS bleach_catalog_entries (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK (section IN (${SECTION_SQL})),
      tier INTEGER CHECK (tier BETWEEN 0 AND 5),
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
  const entryColumns = db.prepare('PRAGMA table_info(bleach_catalog_entries)').all() as Array<{ name: string }>;
  if (!entryColumns.some((column) => column.name === 'category_id')) {
    db.exec('ALTER TABLE bleach_catalog_entries ADD COLUMN category_id TEXT REFERENCES bleach_catalog_categories(id) ON DELETE SET NULL');
  }
  migrateBleachCatalogTierZero(db);
  // Ability metadata added in 1.4.0. Existing rows keep null/empty values and
  // remain fully usable as legacy entries.
  const columns = new Set(
    (db.prepare('PRAGMA table_info(bleach_catalog_entries)').all() as Array<{ name: string }>).map((column) => column.name),
  );
  if (!columns.has('mechanic_id')) {
    db.exec('ALTER TABLE bleach_catalog_entries ADD COLUMN mechanic_id TEXT');
  }
  if (!columns.has('ability_type')) {
    db.exec('ALTER TABLE bleach_catalog_entries ADD COLUMN ability_type TEXT');
  }
  if (!columns.has('tags')) {
    db.exec("ALTER TABLE bleach_catalog_entries ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  }
  if (!columns.has('reiatsu_cost_note')) {
    db.exec('ALTER TABLE bleach_catalog_entries ADD COLUMN reiatsu_cost_note TEXT');
  }
}

function migrateBleachCatalogTierZero(db: Db): void {
  const table = db.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'bleach_catalog_entries'`).get() as { sql: string } | undefined;
  if (!table) return;
  const normalizedSql = table.sql.toLowerCase().replace(/\s+/g, '');
  if (!normalizedSql.includes('tierin(1,2,3,4,5)')) return;

  db.transaction(() => {
    db.exec(`
      CREATE TABLE bleach_catalog_entries_tier0 (
        id TEXT PRIMARY KEY,
        section TEXT NOT NULL CHECK (section IN (${SECTION_SQL})),
        tier INTEGER CHECK (tier BETWEEN 0 AND 5),
        image_asset_id TEXT REFERENCES assets(id) ON DELETE RESTRICT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        order_index INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        category_id TEXT REFERENCES bleach_catalog_categories(id) ON DELETE SET NULL
      );
      INSERT INTO bleach_catalog_entries_tier0
        (id, section, category_id, tier, image_asset_id, name, description, order_index, created_at, updated_at)
      SELECT id, section, category_id, tier, image_asset_id, name, description, order_index, created_at, updated_at
      FROM bleach_catalog_entries;
      DROP TABLE bleach_catalog_entries;
      ALTER TABLE bleach_catalog_entries_tier0 RENAME TO bleach_catalog_entries;
      CREATE INDEX bleach_catalog_entries_section
        ON bleach_catalog_entries(section, order_index, created_at, id);
      CREATE INDEX bleach_catalog_entries_asset
        ON bleach_catalog_entries(image_asset_id);
    `);
  })();
}

interface StandardCategory {
  id: string;
  scope: BleachCatalogScope;
  parentId: string | null;
  sectionId: BleachCatalogSectionId | null;
  name: string;
  orderIndex: number;
}

/**
 * Built-in categories belong to the seed version. They are inserted only for a
 * first-time room or during a seed migration; a healthy room must not be
 * written to merely because its catalog was read.
 *
 * Order matters: parents precede children (foreign keys are enabled). The last
 * entry intentionally repeats the NPC branch id; `INSERT OR IGNORE` keeps the
 * branch, exactly as the original bootstrap did.
 */
const STANDARD_CATEGORIES: readonly StandardCategory[] = [
  { id: 'bleach-cat-player', scope: 'player', parentId: null, sectionId: null, name: 'Игроки', orderIndex: 0 },
  { id: 'bleach-cat-npc', scope: 'npc', parentId: null, sectionId: null, name: 'NPC', orderIndex: 1 },
  { id: 'bleach-cat-personal', scope: 'player', parentId: 'bleach-cat-player', sectionId: null, name: 'Личные способности', orderIndex: 0 },
  { id: 'bleach-cat-general', scope: 'player', parentId: 'bleach-cat-player', sectionId: null, name: 'Общие способности', orderIndex: 1 },
  { id: 'bleach-cat-races', scope: 'npc', parentId: 'bleach-cat-npc', sectionId: null, name: 'Расы', orderIndex: 0 },
  { id: 'bleach-cat-npc-general', scope: 'npc', parentId: 'bleach-cat-npc', sectionId: null, name: 'Обобщённые', orderIndex: 1 },
  { id: 'bleach-cat-kido', scope: 'player', parentId: 'bleach-cat-general', sectionId: null, name: 'Кидо', orderIndex: 1 },
  { id: 'bleach-cat-personal-ichigo', scope: 'player', parentId: 'bleach-cat-personal', sectionId: 'personal_ichigo', name: 'Ичиго', orderIndex: 0 },
  { id: 'bleach-cat-personal-rukia', scope: 'player', parentId: 'bleach-cat-personal', sectionId: 'personal_rukia', name: 'Рукия', orderIndex: 1 },
  { id: 'bleach-cat-personal-inoue', scope: 'player', parentId: 'bleach-cat-personal', sectionId: 'personal_inoue', name: 'Иноуэ', orderIndex: 2 },
  { id: 'bleach-cat-personal-chad', scope: 'player', parentId: 'bleach-cat-personal', sectionId: 'personal_chad', name: 'Чад', orderIndex: 3 },
  { id: 'bleach-cat-personal-ishida', scope: 'player', parentId: 'bleach-cat-personal', sectionId: 'personal_ishida', name: 'Исида', orderIndex: 4 },
  { id: 'bleach-cat-techniques', scope: 'player', parentId: 'bleach-cat-general', sectionId: 'techniques', name: 'Приёмы', orderIndex: 0 },
  { id: 'bleach-cat-kido-hado', scope: 'player', parentId: 'bleach-cat-kido', sectionId: 'kido_hado', name: 'Хадо', orderIndex: 0 },
  { id: 'bleach-cat-kido-bakudo', scope: 'player', parentId: 'bleach-cat-kido', sectionId: 'kido_bakudo', name: 'Бакудо', orderIndex: 1 },
  { id: 'bleach-cat-kido-kaido', scope: 'player', parentId: 'bleach-cat-kido', sectionId: 'kido_kaido', name: 'Кайдо', orderIndex: 2 },
  { id: 'bleach-cat-npc-hollow', scope: 'npc', parentId: 'bleach-cat-races', sectionId: 'npc_hollow', name: 'Пустые', orderIndex: 0 },
  { id: 'bleach-cat-npc-shinigami', scope: 'npc', parentId: 'bleach-cat-races', sectionId: 'npc_shinigami', name: 'Шинигами', orderIndex: 1 },
  { id: 'bleach-cat-npc-quincy', scope: 'npc', parentId: 'bleach-cat-races', sectionId: 'npc_quincy', name: 'Квинси', orderIndex: 2 },
  { id: 'bleach-cat-npc-general', scope: 'npc', parentId: 'bleach-cat-npc-general', sectionId: 'npc_general', name: 'Обобщённые', orderIndex: 0 },
];

const STANDARD_CATEGORY_IDS: readonly string[] = [...new Set(STANDARD_CATEGORIES.map((category) => category.id))];

function ensureBleachCatalogCategories(db: Db): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO bleach_catalog_categories
    (id, scope, parent_id, section_id, name, order_index) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const category of STANDARD_CATEGORIES) {
    insert.run(category.id, category.scope, category.parentId, category.sectionId, category.name, category.orderIndex);
  }

  // Bind only entries that have never received a category. A non-null value is
  // either the canonical seed binding or a deliberate GM choice, and must not
  // be reset by a later startup or a repeated read.
  const updateCategory = db.prepare(`UPDATE bleach_catalog_entries
    SET category_id = ? WHERE section = ? AND category_id IS NULL`);
  const categories = db.prepare('SELECT id, section_id FROM bleach_catalog_categories WHERE section_id IS NOT NULL')
    .all() as Array<{ id: string; section_id: string }>;
  for (const category of categories) updateCategory.run(category.id, category.section_id);
}

/** Cheap read-only check used to keep a deleted built-in category repairable. */
function hasAllStandardCategories(db: Db): boolean {
  const present = new Set(
    (db.prepare('SELECT id FROM bleach_catalog_categories').all() as Array<{ id: string }>).map((row) => row.id),
  );
  return STANDARD_CATEGORY_IDS.every((id) => present.has(id));
}

/**
 * Seeds source abilities once per room and removes the previous demo entries.
 *
 * The stored `seed_version` is the single marker of a completed initialization.
 * It is written in the same transaction that creates the standard categories
 * and the seed rows, so a room already at the current version needs no writes
 * at all: a catalog read is answered from the existing rows.
 */
export function ensureBleachCatalogSeeded(db: Db): void {
  const seeded = db.prepare('SELECT value FROM bleach_catalog_meta WHERE key = ?').get('seed_version') as { value: string } | undefined;
  if (seeded?.value === SEED_VERSION) {
    // A GM may delete a built-in category through the UI. Repair that rare case
    // with a read-only check; a healthy room performs no INSERT/UPDATE here.
    if (!hasAllStandardCategories(db)) {
      db.transaction(() => ensureBleachCatalogCategories(db))();
    }
    return;
  }

  db.transaction(() => {
    db.prepare(`DELETE FROM bleach_catalog_entries
      WHERE id LIKE 'bcat-%' OR description = ?`).run(LEGACY_SEED_DESCRIPTION);
    ensureBleachCatalogCategories(db);
    // The old «Игромехан» ability_type was user-editable metadata. Real
    // mechanics are bound only by registered mechanic_id values, so clear
    // that obsolete classification from all stored catalog entries.
    db.prepare('UPDATE bleach_catalog_entries SET ability_type = NULL WHERE ability_type IS NOT NULL').run();

    // Deterministic ids keep sheet copies stable across seed upgrades. The
    // index is per section and only grows at the end, so existing ids never
    // shift when a new seed row is appended.
    const seedRows: Array<{ id: string; entry: (typeof BLEACH_WTM_CATALOG_SEED_ENTRIES)[number]; order: number }> = [];
    const orders = new Map<BleachCatalogSectionId, number>();
    for (const entry of BLEACH_WTM_CATALOG_SEED_ENTRIES) {
      const order = orders.get(entry.section) ?? 0;
      seedRows.push({ id: `bleach-seed-${entry.section}-${order + 1}`, entry, order });
      orders.set(entry.section, order + 1);
    }
    const counts = orders;

    const categories = new Map(
      (db.prepare('SELECT id, section_id FROM bleach_catalog_categories WHERE section_id IS NOT NULL').all() as Array<{ id: string; section_id: string }>)
        .map((category) => [category.section_id as BleachCatalogSectionId, category.id]),
    );
    const insert = db.prepare(`INSERT OR IGNORE INTO bleach_catalog_entries
      (id, section, category_id, tier, image_asset_id, name, description, order_index,
       mechanic_id, ability_type, tags, reiatsu_cost_note)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`);

    const hasCurrentSeed = Boolean(db.prepare("SELECT 1 FROM bleach_catalog_entries WHERE id LIKE 'bleach-seed-%' LIMIT 1").get());
    if (!hasCurrentSeed) {
      // First seed or an upgrade from the legacy demo catalog: move every
      // existing (user-authored) row below the freshly inserted seed block.
      for (const [section, count] of counts) {
        db.prepare(`UPDATE bleach_catalog_entries SET order_index = order_index + ?
          WHERE section = ?`).run(count, section);
      }
      for (const row of seedRows) {
        insert.run(
          row.id,
          row.entry.section,
          categories.get(row.entry.section) ?? null,
          row.entry.tier,
          row.entry.name,
          row.entry.description,
          row.order,
          row.entry.mechanicId ?? null,
          null,
          JSON.stringify(row.entry.tags ?? []),
          row.entry.reiatsuCostNote ?? null,
        );
      }
    } else {
      // An already seeded room keeps its order. Append only genuinely missing
      // seed rows (for example a newly introduced ability) and then refresh
      // the code-backed metadata of existing seed rows.
      for (const row of seedRows) {
        if (db.prepare('SELECT 1 FROM bleach_catalog_entries WHERE id = ?').get(row.id)) continue;
        insert.run(
          row.id,
          row.entry.section,
          categories.get(row.entry.section) ?? null,
          row.entry.tier,
          row.entry.name,
          row.entry.description,
          nextOrder(db, row.entry.section),
          row.entry.mechanicId ?? null,
          null,
          JSON.stringify(row.entry.tags ?? []),
          row.entry.reiatsuCostNote ?? null,
        );
      }
      const update = db.prepare(`UPDATE bleach_catalog_entries SET
        name = ?, description = ?, mechanic_id = ?, ability_type = ?, tags = ?, reiatsu_cost_note = ?,
        updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`);
      for (const row of seedRows) {
        if (!row.entry.mechanicId && !row.entry.tags?.length && !row.entry.reiatsuCostNote) continue;
        update.run(
          row.entry.name,
          row.entry.description,
          row.entry.mechanicId ?? null,
          null,
          JSON.stringify(row.entry.tags ?? []),
          row.entry.reiatsuCostNote ?? null,
          row.id,
        );
      }
    }
    db.prepare('INSERT OR REPLACE INTO bleach_catalog_meta (key, value) VALUES (?, ?)').run('seed_version', SEED_VERSION);
  })();
}

/* ---------- Row mapping and filtering ---------- */

function parseStoredTags(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of parsed) {
    if (typeof value !== 'string') continue;
    const tag = value.trim();
    if (!tag || tag.length > BLEACH_ABILITY_TAG_LENGTH) continue;
    if (tag.toLocaleLowerCase() === 'игромехан') continue;
    const unique = tag.toLowerCase();
    if (seen.has(unique)) continue;
    seen.add(unique);
    result.push(tag);
    if (result.length >= BLEACH_ABILITY_TAGS_MAX) break;
  }
  return result;
}

function toEntry(row: EntryRow): BleachCatalogEntry {
  const section = bleachCatalogSection(row.section)!;
  return {
    id: row.id,
    scope: section.scope,
    tab: section.tab,
    section: section.id,
    categoryId: row.category_id,
    tier: isBleachCatalogTier(row.tier) ? row.tier : null,
    orderIndex: row.order_index,
    name: row.name,
    description: row.description,
    imageAssetId: row.image_asset_id,
    mechanicId: typeof row.mechanic_id === 'string' && row.mechanic_id ? row.mechanic_id : null,
    tags: parseStoredTags(row.tags),
    ...(typeof row.reiatsu_cost_note === 'string' && row.reiatsu_cost_note
      ? { reiatsuCostNote: row.reiatsu_cost_note }
      : {}),
  };
}

function listEntries(db: Db): BleachCatalogEntry[] {
  return (db.prepare('SELECT * FROM bleach_catalog_entries ORDER BY order_index ASC, created_at ASC, id ASC')
    .all() as EntryRow[]).map(toEntry);
}

function listCategories(db: Db): BleachCatalogCategory[] {
  return (db.prepare('SELECT * FROM bleach_catalog_categories ORDER BY scope ASC, order_index ASC, name ASC, id ASC').all() as CategoryRow[])
    .map((row) => ({
      id: row.id,
      scope: row.scope as BleachCatalogScope,
      parentId: row.parent_id,
      name: row.name,
      orderIndex: row.order_index,
      sectionId: row.section_id as BleachCatalogSectionId | null,
    }));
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

/* ---------- Room settings ---------- */

/**
 * All four switches live in the existing key/value meta table, so no schema
 * migration is needed. Missing keys mean "open", which is how every room
 * behaved before the settings existed. The old single high-tier key is kept as
 * a read-only fallback so rooms that used the interim version keep their
 * restrictions after this update.
 */
const TIER_ACCESS_META_KEYS: Record<keyof BleachCatalogSettings, string> = {
  allowTier2: 'allow_tier_2',
  allowTier3: 'allow_tier_3',
  allowTier4: 'allow_tier_4',
  allowTier5: 'allow_tier_5',
};
const LEGACY_HIGH_TIER_KEY = 'allow_high_tier_abilities';

function readSettings(db: Db): BleachCatalogSettings {
  const metaKeys = [...Object.values(TIER_ACCESS_META_KEYS), LEGACY_HIGH_TIER_KEY];
  const rows = db.prepare(`SELECT key, value FROM bleach_catalog_meta
    WHERE key IN (${metaKeys.map(() => '?').join(', ')})`).all(...metaKeys) as Array<{ key: string; value: string }>;
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const legacy = stored.get(LEGACY_HIGH_TIER_KEY);
  const fallback = legacy === undefined ? true : legacy !== '0';
  const read = (field: keyof BleachCatalogSettings): boolean => {
    const value = stored.get(TIER_ACCESS_META_KEYS[field]);
    return value === undefined ? fallback : value !== '0';
  };
  return {
    allowTier2: read('allowTier2'),
    allowTier3: read('allowTier3'),
    allowTier4: read('allowTier4'),
    allowTier5: read('allowTier5'),
  };
}

function writeSettings(db: Db, changes: Partial<BleachCatalogSettings>): void {
  const statement = db.prepare('INSERT OR REPLACE INTO bleach_catalog_meta (key, value) VALUES (?, ?)');
  for (const [field, metaKey] of Object.entries(TIER_ACCESS_META_KEYS) as Array<[keyof BleachCatalogSettings, string]>) {
    const value = changes[field];
    if (value !== undefined) statement.run(metaKey, value ? '1' : '0');
  }
}

function entryAllowedForPlayer(entry: BleachCatalogEntry, settings: BleachCatalogSettings): boolean {
  return bleachCatalogTierAllowed(settings, entry.tier);
}

/**
 * Catalog view for one identity. A player receives only the player scope:
 * NPC rows are filtered before serialization, so they never leave the server.
 * Ranks whose switch is closed are removed from the player snapshot as well as
 * rejected by the add command.
 */
export function getBleachCatalogFor(store: RoomStore, identity: Identity): BleachCatalog | undefined {
  if (store.roomSystem.id !== SYSTEM_ID || store.roomSystem.version !== SYSTEM_VERSION) return undefined;
  ensureBleachCatalogSeeded(store.db);
  const settings = readSettings(store.db);
  const stored = listEntries(store.db);
  const mechanics = bleachWtmMechanicCatalogEntries();
  const all = [...stored, ...mechanics];
  const entries = identity.role === 'gm'
    ? entriesForScope(all, 'player').concat(entriesForScope(all, 'npc'))
    : entriesForScope(all, 'player').filter((entry) => entryAllowedForPlayer(entry, settings));
  const categories = listCategories(store.db).filter((category) => identity.role === 'gm' || category.scope === 'player');
  return { entries: entries.sort(compareEntries), categories, settings };
}

/** True when an asset belongs to a catalog entry the identity is allowed to see. */
export function isBleachCatalogAssetReadable(db: Db, assetId: string, identity: Identity): boolean {
  if (identity.role === 'gm') return true;
  const playerSections = BLEACH_CATALOG_SECTION_DEFINITIONS
    .filter((section) => section.scope === 'player')
    .map((section) => section.id) as string[];
  if (!playerSections.length) return false;
  const placeholders = playerSections.map(() => '?').join(', ');
  const settings = readSettings(db);
  const rows = db.prepare(`SELECT tier FROM bleach_catalog_entries
    WHERE image_asset_id = ? AND section IN (${placeholders})`).all(assetId, ...playerSections) as Array<{ tier: number | null }>;
  return rows.some((row) => bleachCatalogTierAllowed(settings, row.tier as BleachCatalogTier | null));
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

function getCategory(db: Db, id: string): CategoryRow | undefined {
  return db.prepare('SELECT * FROM bleach_catalog_categories WHERE id = ?').get(id) as CategoryRow | undefined;
}

function nextOrder(db: Db, section: BleachCatalogSectionId): number {
  return (db.prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM bleach_catalog_entries WHERE section = ?')
    .get(section) as { next: number }).next;
}

interface EntryFields {
  section: BleachCatalogSectionId;
  categoryId: string | null;
  tier: BleachCatalogTier | null;
  imageAssetId: string | null;
  name: string;
  description: string;
  tags: string[];
  reiatsuCostNote: string | null;
}

function abilityTagsValue(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > BLEACH_ABILITY_TAGS_MAX) {
    throw new BoardCommandError(`Теги способности: допустимо не более ${BLEACH_ABILITY_TAGS_MAX} значений.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') throw new BoardCommandError('Тег способности должен быть текстом.');
    const tag = raw.trim();
    if (!tag || tag.length > BLEACH_ABILITY_TAG_LENGTH) {
      throw new BoardCommandError(`Тег способности: допустимо от 1 до ${BLEACH_ABILITY_TAG_LENGTH} символов.`);
    }
    if (tag.toLocaleLowerCase() === 'игромехан') continue;
    const unique = tag.toLowerCase();
    if (seen.has(unique)) continue;
    seen.add(unique);
    result.push(tag);
  }
  return result;
}

function reiatsuCostNoteValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BoardCommandError('Стоимость Реяцу должна быть текстом.');
  const note = value.trim();
  if (!note) return null;
  if (note.length > BLEACH_ABILITY_REIATSU_NOTE_LENGTH) {
    throw new BoardCommandError(`Стоимость Реяцу: допустимо до ${BLEACH_ABILITY_REIATSU_NOTE_LENGTH} символов.`);
  }
  return note;
}

function entryFields(input: Record<string, unknown>, store: RoomStore, identity: Identity, fixedSection?: BleachCatalogSectionId): EntryFields {
  const section = fixedSection ?? sectionValue(input.section);
  const categoryId = typeof input.categoryId === 'string' && input.categoryId
    ? input.categoryId
    : null;
  return {
    section,
    categoryId,
    tier: tierForSection(input.tier ?? null, section),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение записи каталога'),
    name: text(input.name ?? '', 'Название записи каталога', BLEACH_WTM_LIMITS.abilityName, false),
    description: text(input.description ?? '', 'Описание записи каталога', BLEACH_WTM_LIMITS.abilityDescription),
    tags: abilityTagsValue(input.tags),
    reiatsuCostNote: reiatsuCostNoteValue(input.reiatsuCostNote),
  };
}

function rewriteOrders(db: Db, section: BleachCatalogSectionId, orderedIds: readonly string[]): void {
  const statement = db.prepare('UPDATE bleach_catalog_entries SET order_index = ?, updated_at = CURRENT_TIMESTAMP WHERE section = ? AND id = ?');
  orderedIds.forEach((id, index) => statement.run(index, section, id));
}

function inheritedCategorySection(db: Db, categoryId: string): BleachCatalogSectionId | null {
  let category = getCategory(db, categoryId);
  while (category) {
    if (category.section_id) return bleachCatalogSection(category.section_id)?.id ?? null;
    if (!category.parent_id) break;
    category = getCategory(db, category.parent_id);
  }
  return null;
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
    case 'catalog:category:create': {
      assertKeys(command, ['scope', 'parentId', 'name']);
      const scope = isBleachCatalogScope(command.scope)
        ? command.scope
        : (() => { throw new BoardCommandError('Неизвестный раздел каталога Bleach-WTM.'); })();
      const parentId = command.parentId === null ? null : text(command.parentId, 'Родительская категория', 64, false);
      if (parentId) {
        const parent = getCategory(db, parentId);
        if (!parent || parent.scope !== scope) throw new BoardCommandError('Родительская категория не найдена.');
      }
      const name = text(command.name, 'Название категории', 120, false);
      const id = randomUUID();
      const order = (db.prepare(`SELECT COALESCE(MAX(order_index), -1) + 1 AS next
        FROM bleach_catalog_categories WHERE scope = ? AND parent_id IS ?`)
        .get(scope, parentId) as { next: number }).next;
      db.prepare(`INSERT INTO bleach_catalog_categories
        (id, scope, parent_id, section_id, name, order_index) VALUES (?, ?, ?, NULL, ?, ?)`)
        .run(id, scope, parentId, name, order);
      return { id };
    }
    case 'catalog:category:rename': {
      assertKeys(command, ['id', 'name']);
      const id = text(command.id, 'ID категории', 64, false);
      if (!getCategory(db, id)) throw new BoardCommandError('Категория каталога не найдена.');
      const name = text(command.name, 'Название категории', 120, false);
      db.prepare('UPDATE bleach_catalog_categories SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, id);
      return { ok: true };
    }
    case 'catalog:category:delete': {
      assertKeys(command, ['id']);
      const id = text(command.id, 'ID категории', 64, false);
      const category = getCategory(db, id);
      if (!category) throw new BoardCommandError('Категория каталога не найдена.');
      if (category.section_id) throw new BoardCommandError('Встроенную категорию нельзя удалить.');
      const childCount = (db.prepare('SELECT COUNT(*) AS count FROM bleach_catalog_categories WHERE parent_id = ?').get(id) as { count: number }).count;
      const entryCount = (db.prepare('SELECT COUNT(*) AS count FROM bleach_catalog_entries WHERE category_id = ?').get(id) as { count: number }).count;
      if (childCount || entryCount) throw new BoardCommandError('Сначала переместите записи и вложенные категории.');
      db.prepare('DELETE FROM bleach_catalog_categories WHERE id = ?').run(id);
      return { ok: true };
    }
    case 'catalog:entry:create': {
      assertKeys(command, ['section', 'tier', 'item']);
      const section = sectionValue(command.section);
      const item = objectValue(command.item, 'Запись каталога');
      const fields = entryFields({ ...item, section, tier: command.tier ?? item.tier }, store, identity, section);
      if (fields.categoryId) {
        const category = getCategory(db, fields.categoryId);
        if (!category || inheritedCategorySection(db, fields.categoryId) !== section) throw new BoardCommandError('Категория записи не соответствует разделу.');
      } else {
        fields.categoryId = (db.prepare('SELECT id FROM bleach_catalog_categories WHERE section_id = ?').get(section) as { id: string } | undefined)?.id ?? null;
      }
      const id = randomUUID();
      db.prepare(`INSERT INTO bleach_catalog_entries
        (id, section, category_id, tier, image_asset_id, name, description, order_index,
         mechanic_id, ability_type, tags, reiatsu_cost_note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
        .run(
          id,
          fields.section,
          fields.categoryId,
          fields.tier,
          fields.imageAssetId,
          fields.name,
          fields.description,
          nextOrder(db, section),
          null,
          JSON.stringify(fields.tags),
          fields.reiatsuCostNote,
        );
      return { id };
    }
    case 'catalog:entry:update': {
      assertKeys(command, ['id', 'changes']);
      const id = text(command.id, 'ID записи каталога', 64, false);
      const current = getEntry(db, id);
      if (!current) throw new BoardCommandError('Запись каталога не найдена.');
      const changes = objectValue(command.changes, 'Изменения записи каталога');
      const allowed = new Set([
        'section', 'categoryId', 'tier', 'imageAssetId', 'name', 'description',
        'tags', 'reiatsuCostNote',
      ]);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения записи каталога содержат неизвестное поле.');
      }
      const section = owns(changes, 'section') ? sectionValue(changes.section) : current.section as BleachCatalogSectionId;
      const sectionChanged = section !== current.section;
      const fields = entryFields({
        section,
        categoryId: sectionChanged
          ? null
          : (owns(changes, 'categoryId') ? changes.categoryId : current.category_id),
        tier: owns(changes, 'tier') ? changes.tier : current.tier,
        imageAssetId: owns(changes, 'imageAssetId') ? changes.imageAssetId : current.image_asset_id,
        name: owns(changes, 'name') ? changes.name : current.name,
        description: owns(changes, 'description') ? changes.description : current.description,
        tags: owns(changes, 'tags') ? changes.tags : parseStoredTags(current.tags),
        reiatsuCostNote: owns(changes, 'reiatsuCostNote') ? changes.reiatsuCostNote : current.reiatsu_cost_note,
      }, store, identity, section);
      if (fields.categoryId) {
        const category = getCategory(db, fields.categoryId);
        if (!category || inheritedCategorySection(db, fields.categoryId) !== section) throw new BoardCommandError('Категория записи не соответствует разделу.');
      } else {
        fields.categoryId = (db.prepare('SELECT id FROM bleach_catalog_categories WHERE section_id = ?').get(section) as { id: string } | undefined)?.id ?? null;
      }
      db.prepare(`UPDATE bleach_catalog_entries SET
        section = ?, category_id = ?, tier = ?, image_asset_id = ?, name = ?, description = ?,
        ability_type = ?, tags = ?, reiatsu_cost_note = ?,
        order_index = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`)
        .run(
          fields.section,
          fields.categoryId,
          fields.tier,
          fields.imageAssetId,
          fields.name,
          fields.description,
          null,
          JSON.stringify(fields.tags),
          fields.reiatsuCostNote,
          sectionChanged ? nextOrder(db, section) : current.order_index,
          id,
        );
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
    case 'catalog:settings:update': {
      assertKeys(command, ['changes']);
      const changes = objectValue(command.changes, 'Настройки каталога');
      const fields = Object.keys(changes);
      if (fields.length === 0) throw new BoardCommandError('Укажите хотя бы одну настройку каталога.');
      const parsed: Partial<BleachCatalogSettings> = {};
      for (const field of fields) {
        if (!owns(TIER_ACCESS_META_KEYS, field)) {
          throw new BoardCommandError('Настройки каталога содержат неизвестное поле.');
        }
        const key = field as keyof BleachCatalogSettings;
        parsed[key] = boolean(changes[field], 'доступ к рангу способностей');
      }
      writeSettings(db, parsed);
      return { ok: true, settings: readSettings(db) };
    }
    default:
      throw new BoardCommandError('Неизвестная команда каталога Bleach-WTM.');
  }
}

/* ---------- Adding presets to sheets ---------- */

export interface ResolvedBleachCatalogAddition {
  entry: BleachCatalogEntry;
}

function assertEntryUsable(
  identity: Identity,
  sheet: CharacterSheet,
  entry: BleachCatalogEntry,
  settings: BleachCatalogSettings,
): void {
  if (identity.role === 'gm') {
    if (entry.scope === 'npc' && sheet.kind !== 'token') {
      throw new BoardCommandError('NPC-пресеты можно добавлять только в лист NPC-токена.');
    }
    return;
  }
  if (entry.scope !== 'player') throw new BoardCommandError('Этот пресет недоступен игрокам.');
  if (!entryAllowedForPlayer(entry, settings)) {
    throw new BoardCommandError(`Ведущий закрыл игрокам доступ к способностям ${entry.tier}-го ранга.`);
  }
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
      categoryId: null,
      tier: definition.tier,
      orderIndex: definition.orderIndex,
      name: definition.name,
      description: definition.description,
      imageAssetId: null,
      mechanicId: definition.id,
      tags: [],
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
  const settings = readSettings(store.db);
  const additions: ResolvedBleachCatalogAddition[] = [];
  for (const rawEntry of rawEntries) {
    const entry = objectValue(rawEntry, 'Запись каталога');
    const presetId = text(entry.presetId, 'ID пресета каталога', 96, false);
    const resolved = resolveEntry(store.db, presetId);
    assertEntryUsable(identity, sheet, resolved, settings);
    additions.push({ entry: resolved });
  }
  return { additions, skipped: 0 };
}
