import { findSystemMetadata } from '../src/modules/manifest.js';
import type { RoomStore } from './store.js';
import { loadSystemServer } from './system-registry.js';

/** Lets the pinned system refresh an existing initiative after a mutation. */
export async function reconcileSystemInitiative(store: RoomStore): Promise<void> {
  const fixed = store.fixedSystem;
  if (!fixed) return;
  const metadata = findSystemMetadata(fixed.id, fixed.version);
  if (!metadata) return;
  const module = await loadSystemServer(fixed.id, fixed.version);
  await module.reconcileInitiative?.({ store });
}
