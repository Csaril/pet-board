import type { SheetReferenceSnapshot } from '../../../src/shared/board.js';
import type { RoomStore } from '../../store.js';

/** Structural view shared by the current and frozen 1.1.0 memory schemas. */
export interface MemoryReferenceSource {
  id: string;
  name: string;
  number: number;
  imageAssetId?: string | null;
}

/**
 * Memory cards use the same shared-history reference mechanism as abilities,
 * body parts and fetters. The snapshot deliberately omits the memory body: the
 * card is a link, and the body is only shown after the sheet access check.
 */
export function referenceForMemory(memory: MemoryReferenceSource, sheetId: string): SheetReferenceSnapshot {
  return {
    type: 'memory',
    imageAssetId: memory.imageAssetId ?? null,
    name: memory.name || 'Воспоминание',
    source: null,
    timing: null,
    cost: null,
    range: null,
    target: null,
    fetter: null,
    madness: null,
    madnessSpent: null,
    description: '',
    sheetId,
    itemId: memory.id,
    number: memory.number,
  };
}

const MAX_PROCESSED_REQUESTS = 500;
const processedRandomMemoryRequests = new Map<string, string>();

/**
 * A retried WebSocket command must not append a second memory or a second
 * shared message. The key is room-scoped because request ids are client-local.
 */
export function randomMemoryRequestKey(store: RoomStore, sheetId: string, requestId: unknown): string | undefined {
  if (typeof requestId !== 'string' || !requestId) return undefined;
  return `${store.roomDir}\u0000${sheetId}\u0000${requestId}`;
}

export function processedRandomMemory(key: string | undefined): string | undefined {
  return key ? processedRandomMemoryRequests.get(key) : undefined;
}

export function rememberRandomMemory(key: string | undefined, memoryId: string): void {
  if (!key) return;
  processedRandomMemoryRequests.delete(key);
  processedRandomMemoryRequests.set(key, memoryId);
  while (processedRandomMemoryRequests.size > MAX_PROCESSED_REQUESTS) {
    const oldest = processedRandomMemoryRequests.keys().next().value;
    if (oldest === undefined) break;
    processedRandomMemoryRequests.delete(oldest);
  }
}

/** Test helper; production keeps the map for the lifetime of the process. */
export function clearProcessedRandomMemories(): void {
  processedRandomMemoryRequests.clear();
}
