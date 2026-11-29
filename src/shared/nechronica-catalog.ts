import type { BoardFontFamily } from './board.js';

/**
 * Shared Nechronica catalog model.
 *
 * The catalog is room-level data. It is stored separately from every sheet, so
 * an added preset is always an independent copy. These types are shared by the
 * server snapshot/filtering code and the client catalog UI.
 */
export const NECHRONICA_CATALOG_SCOPES = ['player', 'npc'] as const;
export type NechronicaCatalogScope = (typeof NECHRONICA_CATALOG_SCOPES)[number];

export const NECHRONICA_CATALOG_GROUP_KINDS = ['position', 'class'] as const;
export type NechronicaCatalogGroupKind = (typeof NECHRONICA_CATALOG_GROUP_KINDS)[number];

export const NECHRONICA_CATALOG_ABILITY_TYPES = ['ordinary', 'special', 'dod', 'hidden'] as const;
export type NechronicaCatalogAbilityType = (typeof NECHRONICA_CATALOG_ABILITY_TYPES)[number];

export const NECHRONICA_CATALOG_BODY_TYPES = ['ordinary', 'dod', 'hidden'] as const;
export type NechronicaCatalogBodyType = (typeof NECHRONICA_CATALOG_BODY_TYPES)[number];

export const NECHRONICA_CATALOG_BODY_CATEGORIES = ['armaments', 'mutations', 'enhancements', 'basic'] as const;
export type NechronicaCatalogBodyCategory = (typeof NECHRONICA_CATALOG_BODY_CATEGORIES)[number];

export const NECHRONICA_CATALOG_PLACEMENTS = ['head', 'arms', 'torso', 'legs', 'any'] as const;
export type NechronicaCatalogPlacement = (typeof NECHRONICA_CATALOG_PLACEMENTS)[number];

export const NECHRONICA_CATALOG_TIERS = [1, 2, 3] as const;
export type NechronicaCatalogTier = (typeof NECHRONICA_CATALOG_TIERS)[number];

export const NECHRONICA_CATALOG_ZONES = ['head', 'arms', 'torso', 'legs'] as const;
export type NechronicaCatalogZone = (typeof NECHRONICA_CATALOG_ZONES)[number];

export const NECHRONICA_CATALOG_SCOPE_LABELS: Record<NechronicaCatalogScope, string> = {
  player: 'Игроки',
  npc: 'NPC',
};

export const NECHRONICA_CATALOG_GROUP_KIND_LABELS: Record<NechronicaCatalogGroupKind, string> = {
  position: 'Позиция',
  class: 'Класс',
};

export const NECHRONICA_CATALOG_ABILITY_TYPE_LABELS: Record<NechronicaCatalogAbilityType, string> = {
  ordinary: 'Обычная',
  special: 'Особая',
  dod: 'DoD',
  hidden: 'Скрытая',
};

export const NECHRONICA_CATALOG_BODY_TYPE_LABELS: Record<NechronicaCatalogBodyType, string> = {
  ordinary: 'Обычная',
  dod: 'DoD',
  hidden: 'Скрытая',
};

export const NECHRONICA_CATALOG_BODY_CATEGORY_LABELS: Record<NechronicaCatalogBodyCategory, string> = {
  armaments: 'Armaments',
  mutations: 'Mutations',
  enhancements: 'Enhancements',
  basic: 'Базовые части',
};

export const NECHRONICA_CATALOG_PLACEMENT_LABELS: Record<NechronicaCatalogPlacement, string> = {
  head: 'Голова',
  arms: 'Руки',
  torso: 'Торс',
  legs: 'Ноги',
  any: 'Любая часть тела',
};

export const NECHRONICA_CATALOG_ZONE_LABELS: Record<NechronicaCatalogZone, string> = {
  head: 'Голова',
  arms: 'Руки',
  torso: 'Торс',
  legs: 'Ноги',
};

export const NECHRONICA_CATALOG_TIER_LABELS: Record<NechronicaCatalogTier, string> = {
  1: 'Tier I',
  2: 'Tier II',
  3: 'Tier III',
};

export interface NechronicaCatalogGroup {
  id: string;
  scope: NechronicaCatalogScope;
  kind: NechronicaCatalogGroupKind;
  name: string;
  orderIndex: number;
}

export interface NechronicaCatalogAbilityPreset {
  id: string;
  scope: NechronicaCatalogScope;
  groupId: string;
  groupKind: NechronicaCatalogGroupKind;
  type: NechronicaCatalogAbilityType;
  imageAssetId: string | null;
  name: string;
  source: string;
  /** Existing Nechronica ability field «Тип», separate from the catalog type. */
  abilityType: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  nameFontFamily: BoardFontFamily;
  effectFontFamily: BoardFontFamily;
  orderIndex: number;
}

export interface NechronicaCatalogBodyPreset {
  id: string;
  scope: NechronicaCatalogScope | 'shared';
  category: NechronicaCatalogBodyCategory;
  tier: NechronicaCatalogTier | null;
  type: NechronicaCatalogBodyType;
  placement: NechronicaCatalogPlacement;
  imageAssetId: string | null;
  name: string;
  timing: string;
  cost: string;
  range: string;
  effect: string;
  nameFontFamily: BoardFontFamily;
  orderIndex: number;
}

export interface NechronicaCatalogSettings {
  allowSpecialAbilities: boolean;
  allowDodAbilities: boolean;
  allowDodArmaments: boolean;
  allowDodMutations: boolean;
  allowDodEnhancements: boolean;
}

export interface NechronicaCatalog {
  groups: NechronicaCatalogGroup[];
  abilities: NechronicaCatalogAbilityPreset[];
  bodyPresets: NechronicaCatalogBodyPreset[];
  /** Present only in the GM snapshot. */
  settings?: NechronicaCatalogSettings;
}

export type NechronicaCatalogAddEntry =
  | { kind: 'ability'; presetId: string }
  | { kind: 'body'; presetId: string; zone?: NechronicaCatalogZone }
  | { kind: 'basic-set' };

export interface NechronicaCatalogAddResult {
  added: number;
  skipped: number;
}

export function isNechronicaCatalogScope(value: unknown): value is NechronicaCatalogScope {
  return typeof value === 'string' && (NECHRONICA_CATALOG_SCOPES as readonly string[]).includes(value);
}

export function isNechronicaCatalogGroupKind(value: unknown): value is NechronicaCatalogGroupKind {
  return typeof value === 'string' && (NECHRONICA_CATALOG_GROUP_KINDS as readonly string[]).includes(value);
}

export function isNechronicaCatalogAbilityType(value: unknown): value is NechronicaCatalogAbilityType {
  return typeof value === 'string' && (NECHRONICA_CATALOG_ABILITY_TYPES as readonly string[]).includes(value);
}

export function isNechronicaCatalogBodyType(value: unknown): value is NechronicaCatalogBodyType {
  return typeof value === 'string' && (NECHRONICA_CATALOG_BODY_TYPES as readonly string[]).includes(value);
}

export function isNechronicaCatalogBodyCategory(value: unknown): value is NechronicaCatalogBodyCategory {
  return typeof value === 'string' && (NECHRONICA_CATALOG_BODY_CATEGORIES as readonly string[]).includes(value);
}

export function isNechronicaCatalogPlacement(value: unknown): value is NechronicaCatalogPlacement {
  return typeof value === 'string' && (NECHRONICA_CATALOG_PLACEMENTS as readonly string[]).includes(value);
}

export function isNechronicaCatalogTier(value: unknown): value is NechronicaCatalogTier {
  return value === 1 || value === 2 || value === 3;
}

export function isNechronicaCatalogZone(value: unknown): value is NechronicaCatalogZone {
  return typeof value === 'string' && (NECHRONICA_CATALOG_ZONES as readonly string[]).includes(value);
}
