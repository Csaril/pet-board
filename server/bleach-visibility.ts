import type { CharacterSheet } from '../src/shared/board.js';
import {
  calculateBleachWtmDerived as calculateV3Derived,
  createDefaultAttributes as createV3Attributes,
  createDefaultBleachWtmV3SheetData,
  createDefaultSkills as createV3Skills,
  parseBleachWtmV3SheetData,
  type BleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import {
  calculateBleachWtmDerived as calculateV4Derived,
  createDefaultAttributes as createV4Attributes,
  createDefaultBleachWtmV4SheetData,
  createDefaultSkills as createV4Skills,
  parseBleachWtmV4SheetData,
  type BleachWtmV4SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.3.0.js';
import { BLEACH_WTM_V4_SHEET_SCHEMA_VERSION } from '../src/modules/system/bleach-wtm/module.js';

const BLEACH_WTM_SYSTEM_ID = 'bleach-wtm';

/**
 * Builds the only Bleach-WTM payload a player may receive for an NPC token:
 * public resources, Reiryoku level, Speed and the frozen derived maximums.
 * Attributes, skills, abilities, effects, notes, expenses and gallery images
 * are never copied into the projection.
 */
function restrictedV3(source: BleachWtmV3SheetData): BleachWtmV3SheetData {
  const derived = calculateV3Derived(source);
  return {
    schemaVersion: source.schemaVersion,
    images: [],
    reiryokuLevel: source.reiryokuLevel,
    attributes: createV3Attributes(),
    skills: createV3Skills(),
    modifiers: { hp: 0, reiatsu: 0, speed: 0, strength: 0 },
    resources: { hp: source.resources.hp, reiatsu: source.resources.reiatsu },
    weaponDamageModifier: 0,
    experienceAvailable: 0,
    experienceExpenses: [],
    abilities: [],
    effects: [],
    customCounters: [],
    viewer: {
      restricted: true,
      maxHp: derived.maxHp,
      maxReiatsu: derived.maxReiatsu,
      speed: derived.speed,
    },
  };
}

function emptyV3(): BleachWtmV3SheetData {
  return {
    ...createDefaultBleachWtmV3SheetData(),
    resources: { hp: 0, reiatsu: 0 },
    viewer: { restricted: true, maxHp: 0, maxReiatsu: 0, speed: 0 },
  };
}

function restrictedV4(source: BleachWtmV4SheetData): BleachWtmV4SheetData {
  const derived = calculateV4Derived(source);
  return {
    schemaVersion: source.schemaVersion,
    images: [],
    reiryokuLevel: source.reiryokuLevel,
    attributes: createV4Attributes(),
    skills: createV4Skills(),
    modifiers: { hp: 0, reiatsu: 0, speed: 0, strength: 0 },
    resources: { hp: source.resources.hp, reiatsu: source.resources.reiatsu, revancha: 0, combo: 0, dragonScales: 0, ginto: 0, firstTransformation: false, secondTransformation: false },
    weaponDamageModifier: 0,
    experienceAvailable: 0,
    experienceExpenses: [],
    abilities: [],
    effects: [],
    customCounters: [],
    viewer: {
      restricted: true,
      maxHp: derived.maxHp,
      maxReiatsu: derived.maxReiatsu,
      speed: derived.speed,
    },
  };
}

function emptyV4(): BleachWtmV4SheetData {
  return {
    ...createDefaultBleachWtmV4SheetData(),
    resources: { hp: 0, reiatsu: 0, revancha: 0, combo: 0, dragonScales: 0, ginto: 0, firstTransformation: false, secondTransformation: false },
    viewer: { restricted: true, maxHp: 0, maxReiatsu: 0, speed: 0 },
  };
}

/**
 * Server-side projection for Bleach-WTM token sheets.
 *
 * GMs keep the full sheet. Players receive only the allowed combat values and
 * the token identity that is already carried by the core `CharacterSheet`
 * fields. The projection is applied in every path that hands a sheet to a
 * viewer, so snapshots, WebSocket updates and HTTP sheet endpoints agree.
 */
export function projectBleachSheetForViewer(sheet: CharacterSheet, role: 'gm' | 'player'): CharacterSheet {
  if (role === 'gm' || sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.kind !== 'token') return sheet;

  const schema = sheet.schemaVersion >= BLEACH_WTM_V4_SHEET_SCHEMA_VERSION ? 4 : 3;
  let systemData: BleachWtmV3SheetData | BleachWtmV4SheetData;
  if (schema === 4) {
    try {
      systemData = restrictedV4(parseBleachWtmV4SheetData(sheet.systemData));
    } catch {
      systemData = emptyV4();
    }
  } else {
    try {
      systemData = restrictedV3(parseBleachWtmV3SheetData(sheet.systemData));
    } catch {
      systemData = emptyV3();
    }
  }

  return {
    ...sheet,
    characteristics: { might: 0, insight: 0, glory: 0, will: 0 },
    fate: 0,
    counters: [],
    abilities: [],
    systemData,
  };
}
