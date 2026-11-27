/**
 * Nechronica memory-fragment catalog.
 *
 * The catalog is an external XLSX file, not a TypeScript list: the GM can add
 * new rows to the workbook without rebuilding the application. This module
 * deliberately uses only Node built-ins (ZIP + zlib + a tiny XML reader), so
 * the project does not need another runtime dependency just for one sheet.
 */
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { NECHRONICA_LIMITS } from '../../../src/modules/system/nechronica/schema.js';
import { BoardCommandError } from '../../errors.js';

export interface MemoryFragment {
  number: number;
  name: string;
  content: string;
}

const CATALOG_FILE_NAMES = [
  'Mwemory fragments.xlsx',
  'Memory Framents.xlsx',
  'Memory Fragments.xlsx',
  'Memory Framents',
  'Memory Fragments',
] as const;

const MODULE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

type ZipEntry = { method: number; compressedSize: number; localHeaderOffset: number };

interface MemoryCatalog {
  fragments: readonly MemoryFragment[];
  byNumber: ReadonlyMap<number, MemoryFragment>;
}

let catalog: MemoryCatalog | undefined;

function catalogCandidates(): string[] {
  const candidates = new Set<string>();
  const configured = process.env.NECHRONICA_MEMORY_FRAGMENTS_FILE?.trim();
  if (configured) candidates.add(resolve(configured));
  const roots = [
    process.cwd(),
    MODULE_ROOT,
    resolve(process.cwd(), 'dist-server'),
    // When the compiled module lives in dist-server, also look next to the
    // repository checkout. The build copies the workbook into dist-server,
    // but this fallback keeps `npm start` useful for local experiments.
    resolve(MODULE_ROOT, '..'),
  ];
  for (const root of roots) {
    for (const name of CATALOG_FILE_NAMES) candidates.add(resolve(root, name));
  }
  return [...candidates];
}

function findCatalogFile(): string {
  for (const candidate of catalogCandidates()) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // An unreadable candidate must not hide a later, readable one.
    }
  }
  throw new BoardCommandError(
    'Каталог фрагментов воспоминаний не найден на сервере. '
    + 'Ожидается файл «Mwemory fragments.xlsx» в корне проекта или рядом с production-сборкой.',
  );
}

/* ---------- Minimal XLSX reader ---------- */

function readZipEntries(buffer: Buffer): Map<string, ZipEntry> {
  if (buffer.length < 22) throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: файл XLSX слишком короткий.');
  const minEocd = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minEocd; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: не найден ZIP-каталог XLSX.');

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || centralOffset === 0xffffffff) {
    throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: ZIP64 не поддерживается.');
  }
  if (centralOffset >= buffer.length) throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: некорректное смещение ZIP-каталога.');

  const entries = new Map<string, ZipEntry>();
  let offset = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: некорректная запись ZIP-каталога.');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + fileNameLength;
    if (nameEnd > buffer.length) throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: имя файла внутри XLSX выходит за границы архива.');
    const name = buffer.toString('utf8', nameStart, nameEnd);
    entries.set(name, { method, compressedSize, localHeaderOffset });
    offset = nameEnd + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: некорректный локальный заголовок XLSX.');
  }
  const fileNameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + fileNameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: данные XLSX выходят за границы архива.');
  const data = buffer.subarray(dataStart, dataEnd);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    try {
      return inflateRawSync(data);
    } catch {
      throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: не удалось распаковать XLSX.');
    }
  }
  throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: неподдерживаемый метод сжатия XLSX (${entry.method}).`);
}

function decodeXmlText(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? safeFromCodePoint(code, match) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? safeFromCodePoint(code, match) : match;
    }
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
    return named[entity] ?? match;
  });
}

function safeFromCodePoint(code: number, fallback: string): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

function textNodes(xml: string): string {
  // Phonetic hints are not part of the visible cell value.
  const visible = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/gi, '').replace(/<phoneticPr\b[^>]*\/?>/gi, '');
  let result = '';
  for (const match of visible.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)) result += decodeXmlText(match[1] ?? '');
  return result;
}

function sharedStrings(xml: string): string[] {
  const values: string[] = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)) values.push(textNodes(match[1] ?? ''));
  return values;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const character of letters.toUpperCase()) index = index * 26 + (character.charCodeAt(0) - 64);
  return index - 1;
}

function sheetRows(xml: string, shared: readonly string[]): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    const rowXml = rowMatch[1] ?? '';
    const cells: string[] = [];
    let nextColumn = 0;
    for (const cellMatch of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
      const attributes = cellMatch[1] ?? '';
      const inner = cellMatch[2] ?? '';
      const reference = /\br="([A-Z]+)\d+"/i.exec(attributes)?.[1];
      const column = reference ? columnIndex(reference) : nextColumn;
      nextColumn = column + 1;
      const type = /\bt="([^"]+)"/i.exec(attributes)?.[1];
      let value = '';
      if (type === 's') {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner)?.[1];
        const sharedIndex = raw === undefined ? Number.NaN : Number.parseInt(decodeXmlText(raw).trim(), 10);
        value = Number.isInteger(sharedIndex) ? shared[sharedIndex] ?? '' : '';
      } else if (type === 'inlineStr') {
        value = textNodes(inner);
      } else {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner)?.[1];
        value = raw === undefined ? '' : decodeXmlText(raw);
      }
      cells[column] = value;
    }
    rows.push(cells);
  }
  return rows;
}

function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, '').trim().toLowerCase();
}

function headerColumns(rows: string[][]): { headerIndex: number; number: number; name: number; content: number } {
  const numberAliases = new Set(['no', 'number', 'num', '№', 'номер']);
  const nameAliases = new Set(['name', 'title', 'название']);
  const contentAliases = new Set(['description', 'content', 'text', 'описание', 'содержание']);
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const header = (rows[index] ?? []).map(normalizeHeader);
    const number = header.findIndex((value) => numberAliases.has(value));
    const name = header.findIndex((value) => nameAliases.has(value));
    const content = header.findIndex((value) => contentAliases.has(value));
    if (number >= 0 && name >= 0 && content >= 0 && new Set([number, name, content]).size === 3) {
      return { headerIndex: index, number, name, content };
    }
  }
  throw new BoardCommandError(
    'Каталог фрагментов воспоминаний повреждён: не найдены колонки «No», «Name» и «Description».',
  );
}

function parseRecords(rows: string[][], columns: { headerIndex: number; number: number; name: number; content: number }): MemoryFragment[] {
  const fragments: MemoryFragment[] = [];
  const seen = new Set<number>();
  for (let index = columns.headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    const rawNumber = (row[columns.number] ?? '').trim();
    const name = (row[columns.name] ?? '').trim();
    const content = (row[columns.content] ?? '').trim();
    if (!rawNumber && !name && !content) continue;
    const rowLabel = `строка ${index + 1}`;
    if (!rawNumber) throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: ${rowLabel} не содержит номер.`);
    const number = Number(rawNumber.replace(',', '.'));
    if (!Number.isInteger(number) || number < 0 || number > NECHRONICA_LIMITS.number) {
      throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: ${rowLabel} содержит некорректный номер «${rawNumber}».`);
    }
    if (seen.has(number)) throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: номер ${number} повторяется.`);
    if (!name) throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: ${rowLabel} не содержит название.`);
    if (name.length > NECHRONICA_LIMITS.memoryName) {
      throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: название в ${rowLabel} длиннее ${NECHRONICA_LIMITS.memoryName} символов.`);
    }
    if (!content) throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: ${rowLabel} не содержит описание.`);
    if (content.length > NECHRONICA_LIMITS.memoryContent) {
      throw new BoardCommandError(`Каталог фрагментов воспоминаний повреждён: описание в ${rowLabel} длиннее ${NECHRONICA_LIMITS.memoryContent} символов.`);
    }
    seen.add(number);
    fragments.push({ number, name, content });
  }
  if (!fragments.length) throw new BoardCommandError('Каталог фрагментов воспоминаний пуст.');
  return fragments;
}

/** Parses a workbook buffer. Exported for focused catalog tests. */
export function parseMemoryFragmentsWorkbook(buffer: Buffer): MemoryFragment[] {
  const entries = readZipEntries(buffer);
  const sharedEntry = entries.get('xl/sharedStrings.xml');
  const sheetEntry = entries.get('xl/worksheets/sheet1.xml');
  if (!sharedEntry || !sheetEntry) {
    throw new BoardCommandError('Каталог фрагментов воспоминаний повреждён: в XLSX нет обязательных листов.');
  }
  const shared = sharedStrings(readZipEntry(buffer, sharedEntry).toString('utf8'));
  const rows = sheetRows(readZipEntry(buffer, sheetEntry).toString('utf8'), shared);
  return parseRecords(rows, headerColumns(rows));
}

/**
 * Loads, validates and indexes the catalog once per server process. Startup
 * calls this eagerly; the lazy fallback keeps focused unit tests and one-off
 * command handlers working without a separate bootstrap step.
 */
export function initializeMemoryFragments(): readonly MemoryFragment[] {
  if (catalog) return catalog.fragments;
  const path = findCatalogFile();
  let buffer: Buffer;
  try {
    buffer = readFileSync(path);
  } catch {
    throw new BoardCommandError('Каталог фрагментов воспоминаний недоступен на сервере.');
  }
  const fragments = parseMemoryFragmentsWorkbook(buffer);
  catalog = {
    fragments,
    byNumber: new Map(fragments.map((fragment) => [fragment.number, fragment])),
  };
  return catalog.fragments;
}

/** The prepared in-memory list; the XLSX file is not re-read per button press. */
export function loadMemoryFragments(): readonly MemoryFragment[] {
  return catalog?.fragments ?? initializeMemoryFragments();
}

/** O(1) catalog lookup by the stable fragment number. */
export function memoryFragmentByNumber(number: number): MemoryFragment | undefined {
  initializeMemoryFragments();
  return catalog?.byNumber.get(number);
}

export type RandomIndex = (maxExclusive: number) => number;

/**
 * Picks a fragment whose number is absent from `usedNumbers`. The default
 * source is Node's cryptographic `randomInt`; tests may pass a deterministic
 * index function, but the client never supplies the random value.
 */
export function pickRandomMemoryFragment(
  fragments: readonly MemoryFragment[],
  usedNumbers: ReadonlySet<number>,
  random: RandomIndex = (maxExclusive) => randomInt(maxExclusive),
): MemoryFragment | undefined {
  const available = fragments.filter((fragment) => !usedNumbers.has(fragment.number));
  if (!available.length) return undefined;
  const index = random(available.length);
  if (!Number.isInteger(index) || index < 0 || index >= available.length) {
    throw new BoardCommandError('Случайный выбор фрагмента воспоминания завершился ошибкой.');
  }
  return available[index];
}

export function takeRandomMemoryFragment(usedNumbers: ReadonlySet<number>): MemoryFragment | undefined {
  return pickRandomMemoryFragment(loadMemoryFragments(), usedNumbers);
}
