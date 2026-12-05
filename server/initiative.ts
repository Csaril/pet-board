import { BoardCommandError, SYSTEM_MISMATCH } from './board.js';
import { activeSystemMetadata } from './sheets.js';
import type { Identity, RoomStore } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { objectValue } from './validation.js';

/**
 * Room-level initiative commands are routed to the pinned system module. The
 * core owns storage, synchronization and the panel; the active system owns the
 * meaning of Speed and resource recovery.
 */
export async function executeInitiativeCommand(
  store: RoomStore,
  identity: Identity,
  raw: unknown,
): Promise<unknown> {
  const command = objectValue(raw, 'Команда') as Record<string, unknown> & { type?: string };
  const active = activeSystemMetadata(store);
  const module = await loadSystemServer(active.id, active.version);
  if (!module.executeInitiativeCommand) {
    throw new BoardCommandError(
      `Система ${active.name} не поддерживает инициативу.`,
      { code: SYSTEM_MISMATCH, statusCode: 409 },
    );
  }
  return module.executeInitiativeCommand({ store, identity, command });
}
