import {
  NECHRONICA_BASIC_SET_QUANTITIES,
  NECHRONICA_SEED_ABILITIES,
  NECHRONICA_SEED_BODY_PRESETS,
  NECHRONICA_SEED_GROUPS,
} from './modules/nechronica/catalog-seed.js';

const LEGACY_TEST_GROUP_IDS: readonly string[] = [
  'ncat-p-pos-1', 'ncat-p-pos-2', 'ncat-p-cls-1', 'ncat-p-cls-2',
  'ncat-n-pos-1', 'ncat-n-pos-2', 'ncat-n-cls-1', 'ncat-n-cls-2',
];

const LEGACY_TEST_ABILITY_IDS: readonly string[] = [
  'ncat-p-pos-1-a', 'ncat-p-pos-2-a', 'ncat-p-cls-1-a', 'ncat-p-cls-2-a',
  'ncat-n-pos-1-a', 'ncat-n-pos-2-a', 'ncat-n-cls-1-a', 'ncat-n-cls-2-a',
];

const LEGACY_TEST_BODY_IDS: readonly string[] = [
  ...[
    'ncat-basic-head-1', 'ncat-basic-head-2',
    'ncat-basic-arms-1', 'ncat-basic-arms-2',
    'ncat-basic-torso-1', 'ncat-basic-torso-2',
    'ncat-basic-legs-1', 'ncat-basic-legs-2',
  ],
  ...(['p', 'n'] as const).flatMap((scope) =>
    (['arm', 'mut', 'enh'] as const).flatMap((cat) =>
      ([1, 2, 3] as const).flatMap((tier) =>
        (['ordinary', 'dod', 'hidden'] as const).map((type) => `ncat-${scope}-${cat}-t${tier}-${type}`),
      ),
    ),
  ),
];
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { BoardFontFamily, CharacterSheet } from '../src/shared/board.js';
import { isBoardFontFamily } from '../src/shared/fonts.js';
import {
  NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
  NECHRONICA_DEFAULT_ABILITY_NAME_FONT,
  NECHRONICA_DEFAULT_BODY_NAME_FONT,
  NECHRONICA_LIMITS,
} from '../src/modules/system/nechronica/schema.js';
import {
  isNechronicaCatalogAbilityType,
  isNechronicaCatalogBodyCategory,
  isNechronicaCatalogBodyType,
  isNechronicaCatalogGroupKind,
  isNechronicaCatalogPlacement,
  isNechronicaCatalogScope,
  isNechronicaCatalogTier,
  isNechronicaCatalogZone,
  type NechronicaCatalog,
  type NechronicaCatalogAbilityPreset,
  type NechronicaCatalogAbilityType,
  type NechronicaCatalogBodyCategory,
  type NechronicaCatalogBodyPreset,
  type NechronicaCatalogBodyType,
  type NechronicaCatalogGroup,
  type NechronicaCatalogGroupKind,
  type NechronicaCatalogPlacement,
  type NechronicaCatalogScope,
  type NechronicaCatalogSettings,
  type NechronicaCatalogTier,
  type NechronicaCatalogZone,
} from '../src/shared/nechronica-catalog.js';
import { BoardCommandError } from './errors.js';
import type { Identity, RoomStore } from './store.js';

const SYSTEM_ID = 'nechronica';
const SYSTEM_MISMATCH = 'SYSTEM_MISMATCH';
const SEED_VERSION = '2';
const MAX_CATALOG_ENTRIES = 200;
const FONT_VALUES = "('default', 'amatic', 'caveat')";

type Db = Database.Database;

interface GroupRow {
  id: string;
  scope: string;
  kind: string;
  name: string;
  order_index: number;
}

interface AbilityRow {
  id: string;
  scope: string;
  group_id: string;
  group_kind: string;
  type: string;
  image_asset_id: string | null;
  name: string;
  source: string;
  ability_type: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  name_font_family: string;
  effect_font_family: string;
  order_index: number;
}

interface BodyRow {
  id: string;
  scope: string;
  category: string;
  tier: number | null;
  type: string;
  placement: string;
  image_asset_id: string | null;
  name: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  name_font_family: string;
  order_index: number;
}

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

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new BoardCommandError(`Недопустимое значение ${label}.`);
  return value;
}

function fontFamily(value: unknown, fallback: BoardFontFamily, label: string): BoardFontFamily {
  if (value === undefined || value === null) return fallback;
  if (!isBoardFontFamily(value)) throw new BoardCommandError(`${label}: недопустимый шрифт.`);
  return value;
}

function assetIdValue(value: unknown, store: RoomStore, identity: Identity, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 64) throw new BoardCommandError(`${label}: выберите изображение.`);
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function scopeValue(value: unknown): NechronicaCatalogScope {
  if (!isNechronicaCatalogScope(value)) throw new BoardCommandError('Неизвестный раздел каталога.');
  return value;
}

function bodyScopeValue(value: unknown): NechronicaCatalogScope | 'shared' {
  if (value === 'shared') return value;
  return scopeValue(value);
}

function groupKindValue(value: unknown): NechronicaCatalogGroupKind {
  if (!isNechronicaCatalogGroupKind(value)) throw new BoardCommandError('Неизвестная категория каталога.');
  return value;
}

function abilityTypeValue(value: unknown): NechronicaCatalogAbilityType {
  if (!isNechronicaCatalogAbilityType(value)) throw new BoardCommandError('Неизвестный тип способности каталога.');
  return value;
}

function bodyTypeValue(value: unknown): NechronicaCatalogBodyType {
  if (!isNechronicaCatalogBodyType(value)) throw new BoardCommandError('Неизвестный тип записи каталога.');
  return value;
}

function bodyCategoryValue(value: unknown): NechronicaCatalogBodyCategory {
  if (!isNechronicaCatalogBodyCategory(value)) throw new BoardCommandError('Неизвестная категория части тела.');
  return value;
}

function placementValue(value: unknown): NechronicaCatalogPlacement {
  if (!isNechronicaCatalogPlacement(value)) throw new BoardCommandError('Неизвестное размещение части тела.');
  return value;
}

function tierValue(value: unknown): NechronicaCatalogTier | null {
  if (value === null) return null;
  if (!isNechronicaCatalogTier(value)) throw new BoardCommandError('Неизвестный уровень Tier.');
  return value;
}

function assertKeys(command: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(['type', 'requestId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError('Некорректная команда каталога Nechronica.');
  }
}

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/* ---------- Schema and seed ---------- */

/**
 * Creates the room-local catalog tables. Called once when the room database is
 * opened. The tables are deliberately independent from `character_sheets`, so
 * sheets never depend on the catalog after a preset is copied into them.
 */
export function ensureNechronicaCatalogSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nechronica_catalog_groups (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('player', 'npc')),
      kind TEXT NOT NULL CHECK (kind IN ('position', 'class')),
      name TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS nechronica_catalog_groups_scope
      ON nechronica_catalog_groups(scope, kind, order_index);

    CREATE TABLE IF NOT EXISTS nechronica_catalog_abilities (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('player', 'npc')),
      group_id TEXT NOT NULL REFERENCES nechronica_catalog_groups(id) ON DELETE RESTRICT,
      type TEXT NOT NULL CHECK (type IN ('ordinary', 'special', 'dod', 'hidden')),
      image_asset_id TEXT REFERENCES assets(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      ability_type TEXT NOT NULL DEFAULT '',
      timing TEXT NOT NULL DEFAULT '',
      cost TEXT NOT NULL DEFAULT '',
      range TEXT NOT NULL DEFAULT '',
      effect TEXT NOT NULL DEFAULT '',
      name_font_family TEXT NOT NULL DEFAULT 'amatic' CHECK (name_font_family IN ${FONT_VALUES}),
      effect_font_family TEXT NOT NULL DEFAULT 'default' CHECK (effect_font_family IN ${FONT_VALUES}),
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS nechronica_catalog_abilities_group
      ON nechronica_catalog_abilities(group_id, order_index);
    CREATE INDEX IF NOT EXISTS nechronica_catalog_abilities_scope
      ON nechronica_catalog_abilities(scope, type, order_index);
    CREATE INDEX IF NOT EXISTS nechronica_catalog_abilities_asset
      ON nechronica_catalog_abilities(image_asset_id);

    CREATE TABLE IF NOT EXISTS nechronica_catalog_body_presets (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('player', 'npc', 'shared')),
      category TEXT NOT NULL CHECK (category IN ('armaments', 'mutations', 'enhancements', 'basic')),
      tier INTEGER CHECK (tier IN (1, 2, 3)),
      type TEXT NOT NULL CHECK (type IN ('ordinary', 'dod', 'hidden')),
      placement TEXT NOT NULL CHECK (placement IN ('head', 'arms', 'torso', 'legs', 'any')),
      image_asset_id TEXT REFERENCES assets(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      timing TEXT NOT NULL DEFAULT '',
      cost TEXT NOT NULL DEFAULT '',
      range TEXT NOT NULL DEFAULT '',
      effect TEXT NOT NULL DEFAULT '',
      name_font_family TEXT NOT NULL DEFAULT 'amatic' CHECK (name_font_family IN ${FONT_VALUES}),
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (
        (category = 'basic' AND scope = 'shared' AND tier IS NULL AND type = 'ordinary'
          AND placement IN ('head', 'arms', 'torso', 'legs'))
        OR
        (category <> 'basic' AND scope IN ('player', 'npc') AND tier IN (1, 2, 3))
      )
    );
    CREATE INDEX IF NOT EXISTS nechronica_catalog_body_category
      ON nechronica_catalog_body_presets(category, scope, tier, order_index);
    CREATE INDEX IF NOT EXISTS nechronica_catalog_body_asset
      ON nechronica_catalog_body_presets(image_asset_id);

    CREATE TABLE IF NOT EXISTS nechronica_catalog_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      allow_special_abilities INTEGER NOT NULL DEFAULT 0 CHECK (allow_special_abilities IN (0, 1)),
      allow_dod_abilities INTEGER NOT NULL DEFAULT 0 CHECK (allow_dod_abilities IN (0, 1)),
      allow_dod_armaments INTEGER NOT NULL DEFAULT 0 CHECK (allow_dod_armaments IN (0, 1)),
      allow_dod_mutations INTEGER NOT NULL DEFAULT 0 CHECK (allow_dod_mutations IN (0, 1)),
      allow_dod_enhancements INTEGER NOT NULL DEFAULT 0 CHECK (allow_dod_enhancements IN (0, 1))
    );
    INSERT OR IGNORE INTO nechronica_catalog_settings (id) VALUES (1);

    CREATE TABLE IF NOT EXISTS nechronica_catalog_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

interface SeedGroup {
  id: string;
  scope: NechronicaCatalogScope;
  kind: NechronicaCatalogGroupKind;
  name: string;
}

interface SeedAbility {
  id: string;
  groupId: string;
  type: NechronicaCatalogAbilityType;
  name: string;
}

const SEED_GROUPS: readonly SeedGroup[] = [
  { id: 'ncat-p-pos-1', scope: 'player', kind: 'position', name: 'Тестовая позиция «Авангард»' },
  { id: 'ncat-p-pos-2', scope: 'player', kind: 'position', name: 'Тестовая позиция «Поддержка»' },
  { id: 'ncat-p-cls-1', scope: 'player', kind: 'class', name: 'Тестовый класс «Штурм»' },
  { id: 'ncat-p-cls-2', scope: 'player', kind: 'class', name: 'Тестовый класс «Защита»' },
  { id: 'ncat-n-pos-1', scope: 'npc', kind: 'position', name: 'Тестовая NPC-позиция «Хищник»' },
  { id: 'ncat-n-pos-2', scope: 'npc', kind: 'position', name: 'Тестовая NPC-позиция «Страж»' },
  { id: 'ncat-n-cls-1', scope: 'npc', kind: 'class', name: 'Тестовый NPC-класс «Стая»' },
  { id: 'ncat-n-cls-2', scope: 'npc', kind: 'class', name: 'Тестовый NPC-класс «Кошмар»' },
];

const SEED_ABILITIES: readonly SeedAbility[] = [
  { id: 'ncat-p-pos-1-a', groupId: 'ncat-p-pos-1', type: 'ordinary', name: 'Тестовая способность позиции «Авангард»' },
  { id: 'ncat-p-pos-2-a', groupId: 'ncat-p-pos-2', type: 'special', name: 'Тестовая особая способность позиции «Поддержка»' },
  { id: 'ncat-p-cls-1-a', groupId: 'ncat-p-cls-1', type: 'dod', name: 'Тестовая DoD-способность класса «Штурм»' },
  { id: 'ncat-p-cls-2-a', groupId: 'ncat-p-cls-2', type: 'hidden', name: 'Тестовая скрытая способность класса «Защита»' },
  { id: 'ncat-n-pos-1-a', groupId: 'ncat-n-pos-1', type: 'ordinary', name: 'Тестовая NPC-способность позиции «Хищник»' },
  { id: 'ncat-n-pos-2-a', groupId: 'ncat-n-pos-2', type: 'special', name: 'Тестовая особая NPC-способность позиции «Страж»' },
  { id: 'ncat-n-cls-1-a', groupId: 'ncat-n-cls-1', type: 'dod', name: 'Тестовая DoD-способность NPC-класса «Стая»' },
  { id: 'ncat-n-cls-2-a', groupId: 'ncat-n-cls-2', type: 'hidden', name: 'Тестовая скрытая NPC-способность NPC-класса «Кошмар»' },
];

const SEED_BODY_PLACEMENTS: readonly NechronicaCatalogPlacement[] = ['head', 'arms', 'torso', 'legs', 'any', 'head', 'torso', 'arms', 'legs'];

const BODY_CATEGORY_NAMES: Record<'armaments' | 'mutations' | 'enhancements', string> = {
  armaments: 'Armament',
  mutations: 'Mutation',
  enhancements: 'Enhancement',
};

const BODY_TYPE_NAMES: Record<NechronicaCatalogBodyType, string> = {
  ordinary: 'Обычный',
  dod: 'DoD',
  hidden: 'Скрытый',
};

const TIER_NAMES: Record<NechronicaCatalogTier, string> = { 1: 'Tier I', 2: 'Tier II', 3: 'Tier III' };

const BASIC_SEED_PARTS: readonly { id: string; zone: NechronicaCatalogZone; name: string }[] = [
  { id: 'ncat-basic-head-1', zone: 'head', name: 'Тестовая базовая голова: Основная' },
  { id: 'ncat-basic-head-2', zone: 'head', name: 'Тестовая базовая голова: Запасная' },
  { id: 'ncat-basic-arms-1', zone: 'arms', name: 'Тестовые базовые руки: Основные' },
  { id: 'ncat-basic-arms-2', zone: 'arms', name: 'Тестовые базовые руки: Запасные' },
  { id: 'ncat-basic-torso-1', zone: 'torso', name: 'Тестовый базовый торс: Основной' },
  { id: 'ncat-basic-torso-2', zone: 'torso', name: 'Тестовый базовый торс: Запасной' },
  { id: 'ncat-basic-legs-1', zone: 'legs', name: 'Тестовые базовые ноги: Основные' },
  { id: 'ncat-basic-legs-2', zone: 'legs', name: 'Тестовые базовые ноги: Запасные' },
];

function nextOrder(db: Db, table: string, where: string, ...params: unknown[]): number {
  return (db.prepare(`SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM ${table} WHERE ${where}`).get(...params) as { next: number }).next;
}

/**
 * Seeds the placeholder catalog exactly once per room. The stored version row
 * means a preset deleted by the GM is never restored on a later restart.
 */
export function ensureNechronicaCatalogSeeded(db: Db): void {
  const seeded = db.prepare('SELECT value FROM nechronica_catalog_meta WHERE key = ?').get('seed_version') as { value: string } | undefined;
  if (seeded?.value === SEED_VERSION) return;

  db.transaction(() => {
    if (seeded?.value === '1') {
      const deleteAbility = db.prepare('DELETE FROM nechronica_catalog_abilities WHERE id = ?');
      for (const id of LEGACY_TEST_ABILITY_IDS) deleteAbility.run(id);

      const deleteBody = db.prepare('DELETE FROM nechronica_catalog_body_presets WHERE id = ?');
      for (const id of LEGACY_TEST_BODY_IDS) deleteBody.run(id);

      // Удаляем тестовые группы только если в них не осталось пользовательских способностей.
      const deleteEmptyGroup = db.prepare(`DELETE FROM nechronica_catalog_groups
        WHERE id = ? AND NOT EXISTS (
          SELECT 1 FROM nechronica_catalog_abilities WHERE group_id = ?
        )`);
      for (const id of LEGACY_TEST_GROUP_IDS) deleteEmptyGroup.run(id, id);
    }

    const insertGroup = db.prepare(`INSERT OR IGNORE INTO nechronica_catalog_groups
      (id, scope, kind, name, order_index) VALUES (?, ?, ?, ?, ?)`);
    for (const group of NECHRONICA_SEED_GROUPS) {
      insertGroup.run(group.id, group.scope, group.kind, group.name, group.orderIndex);
    }

    const insertAbility = db.prepare(`INSERT OR IGNORE INTO nechronica_catalog_abilities
      (id, scope, group_id, type, image_asset_id, name, source, ability_type, timing, cost, range, effect,
       name_font_family, effect_font_family, order_index)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const ability of NECHRONICA_SEED_ABILITIES) {
      insertAbility.run(
        ability.id, ability.scope, ability.groupId, ability.type,
        ability.name, ability.source, ability.abilityType,
        ability.timing, ability.cost, ability.range, ability.effect,
        NECHRONICA_DEFAULT_ABILITY_NAME_FONT, NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
        ability.orderIndex,
      );
    }

    const insertBody = db.prepare(`INSERT OR IGNORE INTO nechronica_catalog_body_presets
      (id, scope, category, tier, type, placement, image_asset_id, name, timing, cost, range, effect,
       name_font_family, order_index)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`);
    for (const preset of NECHRONICA_SEED_BODY_PRESETS) {
      insertBody.run(
        preset.id, preset.scope, preset.category, preset.tier, preset.type, preset.placement,
        preset.name, preset.timing, preset.cost, preset.range, preset.effect,
        NECHRONICA_DEFAULT_BODY_NAME_FONT, preset.orderIndex,
      );
    }

    db.prepare('INSERT OR REPLACE INTO nechronica_catalog_meta (key, value) VALUES (?, ?)').run('seed_version', SEED_VERSION);
  })();
}

/* ---------- Row mapping and filtering ---------- */

function toGroup(row: GroupRow): NechronicaCatalogGroup {
  return {
    id: row.id,
    scope: row.scope as NechronicaCatalogScope,
    kind: row.kind as NechronicaCatalogGroupKind,
    name: row.name,
    orderIndex: row.order_index,
  };
}

function toAbility(row: AbilityRow): NechronicaCatalogAbilityPreset {
  return {
    id: row.id,
    scope: row.scope as NechronicaCatalogScope,
    groupId: row.group_id,
    groupKind: row.group_kind as NechronicaCatalogGroupKind,
    type: row.type as NechronicaCatalogAbilityType,
    imageAssetId: row.image_asset_id,
    name: row.name,
    source: row.source,
    abilityType: row.ability_type,
    timing: row.timing,
    cost: row.cost,
    range: row.range,
    effect: row.effect,
    nameFontFamily: (isBoardFontFamily(row.name_font_family) ? row.name_font_family : NECHRONICA_DEFAULT_ABILITY_NAME_FONT),
    effectFontFamily: (isBoardFontFamily(row.effect_font_family) ? row.effect_font_family : NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT),
    orderIndex: row.order_index,
  };
}

function toBody(row: BodyRow): NechronicaCatalogBodyPreset {
  return {
    id: row.id,
    scope: row.scope as NechronicaCatalogScope | 'shared',
    category: row.category as NechronicaCatalogBodyCategory,
    tier: row.tier as NechronicaCatalogTier | null,
    type: row.type as NechronicaCatalogBodyType,
    placement: row.placement as NechronicaCatalogPlacement,
    imageAssetId: row.image_asset_id,
    name: row.name,
    timing: row.timing,
    cost: row.cost,
    range: row.range,
    effect: row.effect,
    nameFontFamily: (isBoardFontFamily(row.name_font_family) ? row.name_font_family : NECHRONICA_DEFAULT_BODY_NAME_FONT),
    orderIndex: row.order_index,
  };
}

function listGroups(db: Db): NechronicaCatalogGroup[] {
  return (db.prepare('SELECT * FROM nechronica_catalog_groups ORDER BY scope ASC, kind ASC, order_index ASC, created_at ASC, id ASC')
    .all() as GroupRow[]).map(toGroup);
}

function listAbilities(db: Db): NechronicaCatalogAbilityPreset[] {
  return (db.prepare(`SELECT ability.*, grp.kind AS group_kind
    FROM nechronica_catalog_abilities AS ability
    JOIN nechronica_catalog_groups AS grp ON grp.id = ability.group_id
    ORDER BY ability.scope ASC, grp.kind ASC, ability.group_id ASC, ability.order_index ASC, ability.created_at ASC, ability.id ASC`)
    .all() as AbilityRow[]).map(toAbility);
}

function listBodyPresets(db: Db): NechronicaCatalogBodyPreset[] {
  return (db.prepare(`SELECT * FROM nechronica_catalog_body_presets
    ORDER BY category ASC, scope ASC, tier ASC, order_index ASC, created_at ASC, id ASC`)
    .all() as BodyRow[]).map(toBody);
}

interface SettingsRow {
  allow_special_abilities: number;
  allow_dod_abilities: number;
  allow_dod_armaments: number;
  allow_dod_mutations: number;
  allow_dod_enhancements: number;
}

function readSettings(db: Db): NechronicaCatalogSettings {
  const row = db.prepare('SELECT * FROM nechronica_catalog_settings WHERE id = 1').get() as SettingsRow | undefined;
  return {
    allowSpecialAbilities: Number(row?.allow_special_abilities) === 1,
    allowDodAbilities: Number(row?.allow_dod_abilities) === 1,
    allowDodArmaments: Number(row?.allow_dod_armaments) === 1,
    allowDodMutations: Number(row?.allow_dod_mutations) === 1,
    allowDodEnhancements: Number(row?.allow_dod_enhancements) === 1,
  };
}

function abilityVisibleToPlayers(type: NechronicaCatalogAbilityType, settings: NechronicaCatalogSettings): boolean {
  if (type === 'ordinary') return true;
  if (type === 'special') return settings.allowSpecialAbilities;
  if (type === 'dod') return settings.allowDodAbilities;
  return false;
}

function bodyVisibleToPlayers(preset: NechronicaCatalogBodyPreset, settings: NechronicaCatalogSettings): boolean {
  if (preset.category === 'basic') return true;
  if (preset.scope !== 'player') return false;
  if (preset.type === 'ordinary') return true;
  if (preset.type !== 'dod') return false;
  if (preset.category === 'armaments') return settings.allowDodArmaments;
  if (preset.category === 'mutations') return settings.allowDodMutations;
  return settings.allowDodEnhancements;
}

/**
 * Builds the per-identity catalog view used by both the HTTP snapshot and the
 * WebSocket room state. Filtering happens before serialization, so a player
 * never receives hidden or NPC rows in any form.
 */
export function getNechronicaCatalogFor(store: RoomStore, identity: Identity): NechronicaCatalog | undefined {
  if (store.roomSystem.id !== SYSTEM_ID) return undefined;
  ensureNechronicaCatalogSeeded(store.db);
  const groups = listGroups(store.db);
  const abilities = listAbilities(store.db);
  const bodyPresets = listBodyPresets(store.db);
  const settings = readSettings(store.db);
  if (identity.role === 'gm') return { groups, abilities, bodyPresets, settings };
  return {
    groups: groups.filter((group) => group.scope === 'player'),
    abilities: abilities.filter((ability) => ability.scope === 'player' && abilityVisibleToPlayers(ability.type, settings)),
    bodyPresets: bodyPresets.filter((preset) => bodyVisibleToPlayers(preset, settings)),
  };
}

/** True when an asset is the image of a catalog preset the identity may see. */
export function isNechronicaCatalogAssetReadable(db: Db, assetId: string, identity: Identity): boolean {
  if (identity.role === 'gm') return true;
  const row = db.prepare(`SELECT 1
    FROM nechronica_catalog_abilities AS ability
    JOIN nechronica_catalog_settings AS settings ON settings.id = 1
    WHERE ability.image_asset_id = @id
      AND ability.scope = 'player'
      AND (
        ability.type = 'ordinary'
        OR (ability.type = 'special' AND settings.allow_special_abilities = 1)
        OR (ability.type = 'dod' AND settings.allow_dod_abilities = 1)
      )
    UNION ALL
    SELECT 1
    FROM nechronica_catalog_body_presets AS preset
    JOIN nechronica_catalog_settings AS settings ON settings.id = 1
    WHERE preset.image_asset_id = @id
      AND (
        preset.category = 'basic'
        OR (
          preset.scope = 'player'
          AND (
            preset.type = 'ordinary'
            OR (
              preset.type = 'dod'
              AND (
                (preset.category = 'armaments' AND settings.allow_dod_armaments = 1)
                OR (preset.category = 'mutations' AND settings.allow_dod_mutations = 1)
                OR (preset.category = 'enhancements' AND settings.allow_dod_enhancements = 1)
              )
            )
          )
        )
      )
    LIMIT 1`).get({ id: assetId });
  return Boolean(row);
}

/* ---------- GM management commands ---------- */

function requireNechronicaRoom(store: RoomStore): void {
  if (store.roomSystem.id !== SYSTEM_ID) {
    throw new BoardCommandError('Каталог доступен только в комнате Nechronica.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function requireGm(identity: Identity): void {
  if (identity.role !== 'gm') throw new BoardCommandError('Управлять каталогом может только ведущий.', { statusCode: 403 });
}

function getGroup(db: Db, id: string): GroupRow | undefined {
  return db.prepare('SELECT * FROM nechronica_catalog_groups WHERE id = ?').get(id) as GroupRow | undefined;
}

function getAbility(db: Db, id: string): AbilityRow | undefined {
  return db.prepare(`SELECT ability.*, grp.kind AS group_kind
    FROM nechronica_catalog_abilities AS ability
    JOIN nechronica_catalog_groups AS grp ON grp.id = ability.group_id
    WHERE ability.id = ?`).get(id) as AbilityRow | undefined;
}

function getBody(db: Db, id: string): BodyRow | undefined {
  return db.prepare('SELECT * FROM nechronica_catalog_body_presets WHERE id = ?').get(id) as BodyRow | undefined;
}

interface AbilityFields {
  imageAssetId: string | null;
  name: string;
  source: string;
  abilityType: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  nameFontFamily: BoardFontFamily;
  effectFontFamily: BoardFontFamily;
}

function abilityFields(input: Record<string, unknown>, store: RoomStore, identity: Identity): AbilityFields {
  return {
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение способности'),
    name: text(input.name ?? '', 'Название способности', NECHRONICA_LIMITS.name),
    source: text(input.source ?? '', 'Источник способности', NECHRONICA_LIMITS.source),
    abilityType: text(input.abilityType ?? '', 'Тип способности', NECHRONICA_LIMITS.type),
    timing: text(input.timing ?? '', 'Тайминг способности', NECHRONICA_LIMITS.timing),
    cost: text(input.cost ?? '', 'Цена способности', NECHRONICA_LIMITS.cost),
    range: text(input.range ?? '', 'Дистанция способности', NECHRONICA_LIMITS.range),
    effect: text(input.effect ?? '', 'Эффект способности', NECHRONICA_LIMITS.effect),
    nameFontFamily: fontFamily(input.nameFontFamily, NECHRONICA_DEFAULT_ABILITY_NAME_FONT, 'Шрифт названия способности'),
    effectFontFamily: fontFamily(input.effectFontFamily, NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT, 'Шрифт эффекта способности'),
  };
}

interface BodyFields {
  imageAssetId: string | null;
  name: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  nameFontFamily: BoardFontFamily;
}

function bodyFields(input: Record<string, unknown>, store: RoomStore, identity: Identity): BodyFields {
  return {
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение части тела'),
    name: text(input.name ?? '', 'Название части тела', NECHRONICA_LIMITS.name),
    timing: text(input.timing ?? '', 'Тайминг части тела', NECHRONICA_LIMITS.timing),
    cost: text(input.cost ?? '', 'Цена части тела', NECHRONICA_LIMITS.cost),
    range: text(input.range ?? '', 'Дистанция части тела', NECHRONICA_LIMITS.range),
    effect: text(input.effect ?? '', 'Эффект части тела', NECHRONICA_LIMITS.effect),
    nameFontFamily: fontFamily(input.nameFontFamily, NECHRONICA_DEFAULT_BODY_NAME_FONT, 'Шрифт названия части тела'),
  };
}

function validateBodyCombination(
  scope: NechronicaCatalogScope | 'shared',
  category: NechronicaCatalogBodyCategory,
  tier: NechronicaCatalogTier | null,
  type: NechronicaCatalogBodyType,
  placement: NechronicaCatalogPlacement,
): void {
  if (category === 'basic') {
    if (scope !== 'shared' || tier !== null || type !== 'ordinary' || placement === 'any') {
      throw new BoardCommandError('Базовые части не имеют раздела Player/NPC, Tier, типа и размещения «Любая».');
    }
    return;
  }
  if (scope === 'shared') throw new BoardCommandError('Раздел «Общий» доступен только базовым частям.');
  if (tier === null) throw new BoardCommandError('Для Armaments, Mutations и Enhancements укажите Tier I, II или III.');
}

function insertAbility(db: Db, group: GroupRow, type: NechronicaCatalogAbilityType, fields: AbilityFields): string {
  const id = randomUUID();
  const order = nextOrder(db, 'nechronica_catalog_abilities', 'group_id = ?', group.id);
  db.prepare(`INSERT INTO nechronica_catalog_abilities
    (id, scope, group_id, type, image_asset_id, name, source, ability_type, timing, cost, range, effect,
     name_font_family, effect_font_family, order_index)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, group.scope, group.id, type, fields.imageAssetId, fields.name, fields.source, fields.abilityType,
      fields.timing, fields.cost, fields.range, fields.effect, fields.nameFontFamily, fields.effectFontFamily, order);
  return id;
}

function insertBody(
  db: Db,
  scope: NechronicaCatalogScope | 'shared',
  category: NechronicaCatalogBodyCategory,
  tier: NechronicaCatalogTier | null,
  type: NechronicaCatalogBodyType,
  placement: NechronicaCatalogPlacement,
  fields: BodyFields,
): string {
  const id = randomUUID();
  const order = nextOrder(db, 'nechronica_catalog_body_presets', 'category = ? AND scope = ? AND COALESCE(tier, 0) = ?', category, scope, tier ?? 0);
  db.prepare(`INSERT INTO nechronica_catalog_body_presets
    (id, scope, category, tier, type, placement, image_asset_id, name, timing, cost, range, effect, name_font_family, order_index)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, scope, category, tier, type, placement, fields.imageAssetId, fields.name,
      fields.timing, fields.cost, fields.range, fields.effect, fields.nameFontFamily, order);
  return id;
}

/**
 * Executes a GM-only catalog management command. Returns a small result object
 * so the client can distinguish an acknowledged command from a rejected one.
 */
export function executeNechronicaCatalogCommand(store: RoomStore, identity: Identity, raw: unknown): unknown {
  requireNechronicaRoom(store);
  requireGm(identity);
  ensureNechronicaCatalogSeeded(store.db);
  const command = objectValue(raw, 'Команда каталога');
  const db = store.db;
  switch (command.type) {
    case 'catalog:group:create': {
      assertKeys(command, ['scope', 'kind', 'name']);
      const scope = scopeValue(command.scope);
      const kind = groupKindValue(command.kind);
      const name = text(command.name, 'Название группы', NECHRONICA_LIMITS.name, false);
      const id = randomUUID();
      const order = nextOrder(db, 'nechronica_catalog_groups', 'scope = ? AND kind = ?', scope, kind);
      db.prepare('INSERT INTO nechronica_catalog_groups (id, scope, kind, name, order_index) VALUES (?, ?, ?, ?, ?)')
        .run(id, scope, kind, name, order);
      return { id };
    }
    case 'catalog:group:rename': {
      assertKeys(command, ['id', 'name']);
      const id = text(command.id, 'ID группы', 64, false);
      if (!getGroup(db, id)) throw new BoardCommandError('Группа каталога не найдена.');
      const name = text(command.name, 'Название группы', NECHRONICA_LIMITS.name, false);
      db.prepare('UPDATE nechronica_catalog_groups SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(name, id);
      return { ok: true };
    }
    case 'catalog:group:delete': {
      assertKeys(command, ['id']);
      const id = text(command.id, 'ID группы', 64, false);
      if (!getGroup(db, id)) throw new BoardCommandError('Группа каталога не найдена.');
      const count = (db.prepare('SELECT COUNT(*) AS count FROM nechronica_catalog_abilities WHERE group_id = ?').get(id) as { count: number }).count;
      if (count > 0) {
        throw new BoardCommandError('Сначала удалите или переместите способности этой группы. Автоматическое удаление вложенных записей запрещено.');
      }
      db.prepare('DELETE FROM nechronica_catalog_groups WHERE id = ?').run(id);
      return { ok: true };
    }
    case 'catalog:ability:create': {
      assertKeys(command, ['groupId', 'catalogType', 'item']);
      const groupId = text(command.groupId, 'ID группы', 64, false);
      const group = getGroup(db, groupId);
      if (!group) throw new BoardCommandError('Группа каталога не найдена.');
      const type = abilityTypeValue(command.catalogType);
      const item = objectValue(command.item, 'Способность');
      return { id: insertAbility(db, group, type, abilityFields(item, store, identity)) };
    }
    case 'catalog:ability:update': {
      assertKeys(command, ['id', 'changes']);
      const id = text(command.id, 'ID способности', 64, false);
      const current = getAbility(db, id);
      if (!current) throw new BoardCommandError('Способность каталога не найдена.');
      const changes = objectValue(command.changes, 'Изменения способности');
      const allowed = new Set([
        'groupId', 'catalogType', 'imageAssetId', 'name', 'source', 'abilityType', 'timing', 'cost', 'range',
        'effect', 'nameFontFamily', 'effectFontFamily',
      ]);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения способности каталога содержат неизвестное поле.');
      }
      const groupId = owns(changes, 'groupId') ? text(changes.groupId, 'ID группы', 64, false) : current.group_id;
      const group = getGroup(db, groupId);
      if (!group) throw new BoardCommandError('Группа каталога не найдена.');
      const type = owns(changes, 'catalogType') ? abilityTypeValue(changes.catalogType) : (current.type as NechronicaCatalogAbilityType);
      const fields = abilityFields({
        imageAssetId: owns(changes, 'imageAssetId') ? changes.imageAssetId : current.image_asset_id,
        name: owns(changes, 'name') ? changes.name : current.name,
        source: owns(changes, 'source') ? changes.source : current.source,
        abilityType: owns(changes, 'abilityType') ? changes.abilityType : current.ability_type,
        timing: owns(changes, 'timing') ? changes.timing : current.timing,
        cost: owns(changes, 'cost') ? changes.cost : current.cost,
        range: owns(changes, 'range') ? changes.range : current.range,
        effect: owns(changes, 'effect') ? changes.effect : current.effect,
        nameFontFamily: owns(changes, 'nameFontFamily') ? changes.nameFontFamily : current.name_font_family,
        effectFontFamily: owns(changes, 'effectFontFamily') ? changes.effectFontFamily : current.effect_font_family,
      }, store, identity);
      db.prepare(`UPDATE nechronica_catalog_abilities SET
        scope = ?, group_id = ?, type = ?, image_asset_id = ?, name = ?, source = ?, ability_type = ?,
        timing = ?, cost = ?, range = ?, effect = ?, name_font_family = ?, effect_font_family = ?,
        updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`)
        .run(group.scope, group.id, type, fields.imageAssetId, fields.name, fields.source, fields.abilityType,
          fields.timing, fields.cost, fields.range, fields.effect, fields.nameFontFamily, fields.effectFontFamily, id);
      return { ok: true };
    }
    case 'catalog:ability:delete': {
      assertKeys(command, ['id']);
      const id = text(command.id, 'ID способности', 64, false);
      if (!getAbility(db, id)) throw new BoardCommandError('Способность каталога не найдена.');
      db.prepare('DELETE FROM nechronica_catalog_abilities WHERE id = ?').run(id);
      return { ok: true };
    }
    case 'catalog:body:create': {
      assertKeys(command, ['scope', 'category', 'tier', 'bodyType', 'placement', 'item']);
      const scope = bodyScopeValue(command.scope);
      const category = bodyCategoryValue(command.category);
      const tier = tierValue(command.tier ?? null);
      const type = bodyTypeValue(command.bodyType);
      const placement = placementValue(command.placement);
      validateBodyCombination(scope, category, tier, type, placement);
      const item = objectValue(command.item, 'Часть тела');
      return { id: insertBody(db, scope, category, tier, type, placement, bodyFields(item, store, identity)) };
    }
    case 'catalog:body:update': {
      assertKeys(command, ['id', 'changes']);
      const id = text(command.id, 'ID части тела', 64, false);
      const current = getBody(db, id);
      if (!current) throw new BoardCommandError('Часть тела каталога не найдена.');
      const changes = objectValue(command.changes, 'Изменения части тела');
      const allowed = new Set([
        'scope', 'category', 'tier', 'bodyType', 'placement', 'imageAssetId', 'name', 'timing', 'cost',
        'range', 'effect', 'nameFontFamily',
      ]);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения части тела каталога содержат неизвестное поле.');
      }
      const scope = owns(changes, 'scope') ? bodyScopeValue(changes.scope) : (current.scope as NechronicaCatalogScope | 'shared');
      const category = owns(changes, 'category') ? bodyCategoryValue(changes.category) : (current.category as NechronicaCatalogBodyCategory);
      const tier = owns(changes, 'tier') ? tierValue(changes.tier) : (current.tier as NechronicaCatalogTier | null);
      const type = owns(changes, 'bodyType') ? bodyTypeValue(changes.bodyType) : (current.type as NechronicaCatalogBodyType);
      const placement = owns(changes, 'placement') ? placementValue(changes.placement) : (current.placement as NechronicaCatalogPlacement);
      validateBodyCombination(scope, category, tier, type, placement);
      const fields = bodyFields({
        imageAssetId: owns(changes, 'imageAssetId') ? changes.imageAssetId : current.image_asset_id,
        name: owns(changes, 'name') ? changes.name : current.name,
        timing: owns(changes, 'timing') ? changes.timing : current.timing,
        cost: owns(changes, 'cost') ? changes.cost : current.cost,
        range: owns(changes, 'range') ? changes.range : current.range,
        effect: owns(changes, 'effect') ? changes.effect : current.effect,
        nameFontFamily: owns(changes, 'nameFontFamily') ? changes.nameFontFamily : current.name_font_family,
      }, store, identity);
      db.prepare(`UPDATE nechronica_catalog_body_presets SET
        scope = ?, category = ?, tier = ?, type = ?, placement = ?, image_asset_id = ?, name = ?,
        timing = ?, cost = ?, range = ?, effect = ?, name_font_family = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`)
        .run(scope, category, tier, type, placement, fields.imageAssetId, fields.name,
          fields.timing, fields.cost, fields.range, fields.effect, fields.nameFontFamily, id);
      return { ok: true };
    }
    case 'catalog:body:delete': {
      assertKeys(command, ['id']);
      const id = text(command.id, 'ID части тела', 64, false);
      if (!getBody(db, id)) throw new BoardCommandError('Часть тела каталога не найдена.');
      db.prepare('DELETE FROM nechronica_catalog_body_presets WHERE id = ?').run(id);
      return { ok: true };
    }
    case 'catalog:settings:update': {
      assertKeys(command, ['changes']);
      const changes = objectValue(command.changes, 'Настройки каталога');
      const columns: Record<keyof NechronicaCatalogSettings, string> = {
        allowSpecialAbilities: 'allow_special_abilities',
        allowDodAbilities: 'allow_dod_abilities',
        allowDodArmaments: 'allow_dod_armaments',
        allowDodMutations: 'allow_dod_mutations',
        allowDodEnhancements: 'allow_dod_enhancements',
      };
      const keys = Object.keys(changes) as Array<keyof NechronicaCatalogSettings>;
      if (!keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(columns, key))) {
        throw new BoardCommandError('Настройки каталога содержат неизвестное поле.');
      }
      const values = keys.map((key) => boolean(changes[key], key));
      db.prepare(`UPDATE nechronica_catalog_settings SET ${keys.map((key) => `${columns[key]} = ?`).join(', ')} WHERE id = 1`)
        .run(...values.map((value) => Number(value)));
      return { ok: true };
    }
    default:
      throw new BoardCommandError('Неизвестная команда каталога Nechronica.');
  }
}

/* ---------- Adding presets to sheets ---------- */

export type ResolvedCatalogAddition =
  | { kind: 'ability'; preset: Record<string, unknown> }
  | {
      kind: 'body';
      preset: Record<string, unknown>;
      zone: NechronicaCatalogZone;
      /** Present only for basic parts; used solely for set deduplication. */
      basicPresetId: string | null;
    };

function abilityInput(row: AbilityRow): Record<string, unknown> {
  return {
    imageAssetId: row.image_asset_id,
    name: row.name,
    source: row.source,
    type: row.ability_type,
    timing: row.timing,
    cost: row.cost,
    range: row.range,
    effect: row.effect,
    nameFontFamily: row.name_font_family,
    effectFontFamily: row.effect_font_family,
  };
}

function bodyInput(row: BodyRow): Record<string, unknown> {
  return {
    imageAssetId: row.image_asset_id,
    name: row.name,
    timing: row.timing,
    cost: row.cost,
    range: row.range,
    effect: row.effect,
    nameFontFamily: row.name_font_family,
  };
}

function assertAbilityUsable(
  identity: Identity,
  sheet: CharacterSheet,
  row: AbilityRow,
  settings: NechronicaCatalogSettings,
): void {
  if (identity.role === 'gm') {
    if (row.scope === 'npc' && sheet.kind !== 'token') {
      throw new BoardCommandError('Мастерские пресеты можно добавлять только в лист NPC-токена.');
    }
    return;
  }
  if (row.scope !== 'player') throw new BoardCommandError('Этот пресет недоступен игрокам.');
  if (row.type === 'hidden') throw new BoardCommandError('Скрытые пресеты доступны только ведущему.');
  if (row.type === 'special' && !settings.allowSpecialAbilities) {
    throw new BoardCommandError('Ведущий не разрешил игрокам добавлять особые способности.');
  }
  if (row.type === 'dod' && !settings.allowDodAbilities) {
    throw new BoardCommandError('Ведущий не разрешил игрокам добавлять способности DoD.');
  }
}

function assertBodyUsable(
  identity: Identity,
  sheet: CharacterSheet,
  row: BodyRow,
  settings: NechronicaCatalogSettings,
): void {
  if (identity.role === 'gm') {
    if (row.scope === 'npc' && sheet.kind !== 'token') {
      throw new BoardCommandError('Мастерские пресеты можно добавлять только в лист NPC-токена.');
    }
    return;
  }
  if (row.category === 'basic') return;
  if (row.scope !== 'player') throw new BoardCommandError('Этот пресет недоступен игрокам.');
  if (row.type === 'hidden') throw new BoardCommandError('Скрытые пресеты доступны только ведущему.');
  if (row.type !== 'dod') return;
  const allowed = row.category === 'armaments' ? settings.allowDodArmaments
    : row.category === 'mutations' ? settings.allowDodMutations
      : settings.allowDodEnhancements;
  if (!allowed) throw new BoardCommandError('Ведущий не разрешил игрокам добавлять DoD-записи этой категории.');
}

function resolveBodyZone(row: BodyRow, requested: unknown): NechronicaCatalogZone {
  if (row.category === 'basic') {
    if (!isNechronicaCatalogZone(row.placement)) throw new BoardCommandError('Базовая часть содержит некорректное размещение.');
    return row.placement;
  }
  if (row.placement === 'any') {
    if (!isNechronicaCatalogZone(requested)) throw new BoardCommandError('Выберите часть тела для размещения записи.');
    return requested;
  }
  if (!isNechronicaCatalogZone(row.placement)) throw new BoardCommandError('Запись каталога содержит некорректное размещение.');
  return row.placement;
}

/**
 * Validates catalog entries for a sheet add and converts every preset into the
 * plain field set expected by the version-specific `newAbility`/`newBodyPart`.
 * The caller performs the actual copy and sheet save inside its own version
 * module, so the frozen sheet schemas stay untouched.
 */
function isBasicCountMap(
  existing: ReadonlySet<string> | ReadonlyMap<string, number>,
): existing is ReadonlyMap<string, number> {
  return typeof (existing as ReadonlyMap<string, number>).get === 'function';
}

function normalizeBasicCounts(
  existing: ReadonlySet<string> | ReadonlyMap<string, number>,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (isBasicCountMap(existing)) {
    for (const [id, count] of existing) {
      if (count > 0) counts.set(id, count);
    }
    return counts;
  }
  for (const id of existing) counts.set(id, Number.MAX_SAFE_INTEGER);
  return counts;
}

export function resolveCatalogAdditions(
  store: RoomStore,
  identity: Identity,
  sheet: CharacterSheet,
  rawEntries: unknown,
  existingBasic: ReadonlySet<string> | ReadonlyMap<string, number>,
): { additions: ResolvedCatalogAddition[]; skipped: number } {
  requireNechronicaRoom(store);
  ensureNechronicaCatalogSeeded(store.db);
  if (!Array.isArray(rawEntries) || rawEntries.length === 0 || rawEntries.length > MAX_CATALOG_ENTRIES) {
    throw new BoardCommandError('Некорректный список записей каталога.');
  }
  const settings = readSettings(store.db);
  const additions: ResolvedCatalogAddition[] = [];
  const basicCounts = normalizeBasicCounts(existingBasic);
  let skipped = 0;

  for (const rawEntry of rawEntries) {
    const entry = objectValue(rawEntry, 'Запись каталога');
    if (entry.kind === 'basic-set') {
      const basicRows = store.db.prepare(
        "SELECT * FROM nechronica_catalog_body_presets WHERE category = 'basic' ORDER BY order_index ASC, created_at ASC, id ASC",
      ).all() as BodyRow[];
      const rowsById = new Map(basicRows.map((row) => [row.id, row]));
      for (const [presetId, targetCount] of Object.entries(NECHRONICA_BASIC_SET_QUANTITIES)) {
        const row = rowsById.get(presetId);
        if (!row) throw new BoardCommandError(`В каталоге отсутствует базовая часть набора: ${presetId}.`);
        if (!isNechronicaCatalogZone(row.placement)) throw new BoardCommandError('Базовый набор содержит некорректное размещение.');
        const currentCount = basicCounts.get(row.id) ?? 0;
        const alreadyHave = Math.min(currentCount, targetCount);
        const missing = Math.max(0, targetCount - currentCount);
        skipped += alreadyHave;
        for (let i = 0; i < missing; i += 1) {
          additions.push({ kind: 'body', preset: bodyInput(row), zone: row.placement, basicPresetId: row.id });
        }
        basicCounts.set(row.id, currentCount + missing);
      }
      continue;
    }

    const presetId = text(entry.presetId, 'ID пресета каталога', 64, false);
    if (entry.kind === 'ability') {
      const row = getAbility(store.db, presetId);
      if (!row) throw new BoardCommandError('Способность каталога не найдена.');
      assertAbilityUsable(identity, sheet, row, settings);
      additions.push({ kind: 'ability', preset: abilityInput(row) });
      continue;
    }
    if (entry.kind === 'body') {
      const row = getBody(store.db, presetId);
      if (!row) throw new BoardCommandError('Часть тела каталога не найдена.');
      assertBodyUsable(identity, sheet, row, settings);
      const zone = resolveBodyZone(row, entry.zone);
      additions.push({
        kind: 'body',
        preset: bodyInput(row),
        zone,
        basicPresetId: row.category === 'basic' ? row.id : null,
      });
      if (row.category === 'basic') basicCounts.set(row.id, (basicCounts.get(row.id) ?? 0) + 1);
      continue;
    }
    throw new BoardCommandError('Неизвестный вид записи каталога.');
  }
  return { additions, skipped };
}
