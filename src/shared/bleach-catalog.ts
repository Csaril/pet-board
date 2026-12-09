/**
 * Shared Bleach-WTM catalog model.
 *
 * The catalog is room-level data and is deliberately independent from every
 * sheet. Copying a preset into a sheet produces a standalone ability snapshot,
 * so later catalog edits or deletions never rewrite existing characters.
 */
export const BLEACH_CATALOG_SCOPES = ['player', 'npc'] as const;
export type BleachCatalogScope = (typeof BLEACH_CATALOG_SCOPES)[number];

export const BLEACH_CATALOG_TABS = ['personal', 'general', 'races', 'npc_general'] as const;
export type BleachCatalogTab = (typeof BLEACH_CATALOG_TABS)[number];

export const BLEACH_CATALOG_TIERS = [0, 1, 2, 3, 4, 5] as const;
export type BleachCatalogTier = (typeof BLEACH_CATALOG_TIERS)[number];

/** Canonical tag used to discover Quincy techniques without name matching. */
export const BLEACH_ABILITY_QUINCY_TECHNIQUE_TAG = 'Прием Квинси';
export const BLEACH_ABILITY_TAGS_MAX = 12;
export const BLEACH_ABILITY_TAG_LENGTH = 32;
export const BLEACH_ABILITY_REIATSU_NOTE_LENGTH = 16;

export type BleachCatalogSectionId =
  | 'personal_ichigo'
  | 'personal_rukia'
  | 'personal_inoue'
  | 'personal_chad'
  | 'personal_ishida'
  | 'techniques'
  | 'kido_hado'
  | 'kido_bakudo'
  | 'kido_kaido'
  | 'npc_hollow'
  | 'npc_shinigami'
  | 'npc_quincy'
  | 'npc_general';

export interface BleachCatalogSectionDefinition {
  id: BleachCatalogSectionId;
  scope: BleachCatalogScope;
  tab: BleachCatalogTab;
  /** Optional visual subgroup, e.g. «Кидо» for its three sections. */
  group: 'kido' | null;
  label: string;
  /** True when entries in this section must carry a personal tier. */
  personal: boolean;
  orderIndex: number;
}

export const BLEACH_CATALOG_SECTION_DEFINITIONS: readonly BleachCatalogSectionDefinition[] = [
  { id: 'personal_ichigo', scope: 'player', tab: 'personal', group: null, label: 'Ичиго', personal: true, orderIndex: 0 },
  { id: 'personal_rukia', scope: 'player', tab: 'personal', group: null, label: 'Рукия', personal: true, orderIndex: 1 },
  { id: 'personal_inoue', scope: 'player', tab: 'personal', group: null, label: 'Иноуэ', personal: true, orderIndex: 2 },
  { id: 'personal_chad', scope: 'player', tab: 'personal', group: null, label: 'Чад', personal: true, orderIndex: 3 },
  { id: 'personal_ishida', scope: 'player', tab: 'personal', group: null, label: 'Исида', personal: true, orderIndex: 4 },
  { id: 'techniques', scope: 'player', tab: 'general', group: null, label: 'Приёмы', personal: false, orderIndex: 10 },
  { id: 'kido_hado', scope: 'player', tab: 'general', group: 'kido', label: 'Хадо', personal: false, orderIndex: 11 },
  { id: 'kido_bakudo', scope: 'player', tab: 'general', group: 'kido', label: 'Бакудо', personal: false, orderIndex: 12 },
  { id: 'kido_kaido', scope: 'player', tab: 'general', group: 'kido', label: 'Кайдо', personal: false, orderIndex: 13 },
  { id: 'npc_hollow', scope: 'npc', tab: 'races', group: null, label: 'Пустые', personal: false, orderIndex: 20 },
  { id: 'npc_shinigami', scope: 'npc', tab: 'races', group: null, label: 'Шинигами', personal: false, orderIndex: 21 },
  { id: 'npc_quincy', scope: 'npc', tab: 'races', group: null, label: 'Квинси', personal: false, orderIndex: 22 },
  { id: 'npc_general', scope: 'npc', tab: 'npc_general', group: null, label: 'Обобщённые', personal: false, orderIndex: 30 },
] as const;

export const BLEACH_CATALOG_TAB_LABELS: Record<BleachCatalogTab, string> = {
  personal: 'Личные способности',
  general: 'Общие способности',
  races: 'Расы',
  npc_general: 'Обобщённые',
};

export const BLEACH_CATALOG_SCOPE_LABELS: Record<BleachCatalogScope, string> = {
  player: 'Игроки',
  npc: 'NPC',
};

export const BLEACH_CATALOG_TIER_LABELS: Record<BleachCatalogTier, string> = {
  0: 'Тир 0',
  1: 'Тир 1',
  2: 'Тир 2',
  3: 'Тир 3',
  4: 'Тир 4',
  5: 'Тир 5',
};

export interface BleachCatalogEntry {
  id: string;
  scope: BleachCatalogScope;
  tab: BleachCatalogTab;
  section: BleachCatalogSectionId;
  categoryId: string | null;
  tier: BleachCatalogTier | null;
  orderIndex: number;
  name: string;
  description: string;
  imageAssetId: string | null;
  /** Non-null only for a registered «Игромех» ability. */
  mechanicId: string | null;
  /** Secondary metadata tags; never a replacement for the type. */
  tags?: string[];
  /** Informational Reiatsu note, e.g. "2" or "x"; never auto-spent. */
  reiatsuCostNote?: string | null;
}

export interface BleachCatalogCategory {
  id: string;
  scope: BleachCatalogScope;
  parentId: string | null;
  name: string;
  orderIndex: number;
  sectionId: BleachCatalogSectionId | null;
}

/**
 * Room-level catalog access rules. Each personal rank from 2 to 5 has its own
 * switch; ranks 0 and 1 are always available to players. Every flag defaults
 * to true for rooms created before these settings existed.
 */
export interface BleachCatalogSettings {
  allowTier2: boolean;
  allowTier3: boolean;
  allowTier4: boolean;
  allowTier5: boolean;
}

/** Single place that maps an ability rank to the room access rules. */
export function bleachCatalogTierAllowed(
  settings: BleachCatalogSettings,
  tier: BleachCatalogTier | null,
): boolean {
  switch (tier) {
    case null:
    case 0:
    case 1:
      return true;
    case 2:
      return settings.allowTier2;
    case 3:
      return settings.allowTier3;
    case 4:
      return settings.allowTier4;
    case 5:
      return settings.allowTier5;
  }
}

export interface BleachCatalog {
  entries: BleachCatalogEntry[];
  categories: BleachCatalogCategory[];
  settings: BleachCatalogSettings;
}

export type BleachCatalogAddEntry = { presetId: string };

export interface BleachCatalogAddResult {
  added: number;
  skipped: number;
}

export function isBleachCatalogScope(value: unknown): value is BleachCatalogScope {
  return typeof value === 'string' && (BLEACH_CATALOG_SCOPES as readonly string[]).includes(value);
}

export function isBleachCatalogTab(value: unknown): value is BleachCatalogTab {
  return typeof value === 'string' && (BLEACH_CATALOG_TABS as readonly string[]).includes(value);
}

export function isBleachCatalogTier(value: unknown): value is BleachCatalogTier {
  return typeof value === 'number' && (BLEACH_CATALOG_TIERS as readonly number[]).includes(value);
}

export function bleachCatalogSection(id: unknown): BleachCatalogSectionDefinition | undefined {
  return BLEACH_CATALOG_SECTION_DEFINITIONS.find((section) => section.id === id);
}

export function bleachCatalogSectionsFor(
  scope: BleachCatalogScope,
  tab: BleachCatalogTab,
): BleachCatalogSectionDefinition[] {
  return BLEACH_CATALOG_SECTION_DEFINITIONS
    .filter((section) => section.scope === scope && section.tab === tab)
    .sort((left, right) => left.orderIndex - right.orderIndex);
}
