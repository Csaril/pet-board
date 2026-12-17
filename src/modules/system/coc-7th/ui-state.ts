import type { Coc7thSheetData } from './schema.js';

function sameIgnoringMarks(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((entry, index) => sameIgnoringMarks(entry, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).filter((key) => key !== 'skillMarks' && key !== 'marked');
    const rightKeys = Object.keys(rightRecord).filter((key) => key !== 'skillMarks' && key !== 'marked');
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
      if (!sameIgnoringMarks(leftRecord[key], rightRecord[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * True when two parsed sheet snapshots differ only by progression marks
 * (`skillMarks.*` and `customSkills[].marked`). The sheet UI can then update
 * the existing checkboxes in place instead of replacing the scrollable DOM.
 */
export function isCocMarkOnlyUpdate(previous: Coc7thSheetData, next: Coc7thSheetData): boolean {
  return sameIgnoringMarks(previous, next);
}
