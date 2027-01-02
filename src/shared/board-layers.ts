/**
 * Shared ordering and visibility rules for layer folders.
 *
 * A folder is only an organisational container: layers keep their IDs,
 * properties and objects. At the root a layer or folder occupies one slot;
 * a folder expands to its layers in their own order, preserving the overall
 * painting order.
 */

export interface LayerOrderable {
  id: string;
  orderIndex: number;
  folderId?: string | null;
}

export interface FolderOrderable {
  id: string;
  orderIndex: number;
}

export interface LayerVisibility {
  visible: boolean;
  folderId?: string | null;
}

export interface FolderVisibility {
  id: string;
  visible: boolean;
}

export type LayerRootEntry<T extends LayerOrderable, F extends FolderOrderable> =
  | { kind: 'layer'; id: string; orderIndex: number; layer: T }
  | { kind: 'folder'; id: string; orderIndex: number; folder: F };

/** Root-level entries (root layers and folders) in ascending render order. */
export function rootEntriesForScene<T extends LayerOrderable, F extends FolderOrderable>(
  layers: readonly T[],
  folders: readonly F[],
): Array<LayerRootEntry<T, F>> {
  const folderIds = new Set(folders.map((folder) => folder.id));
  const entries: Array<LayerRootEntry<T, F>> = [];
  for (const layer of layers) {
    if (!layer.folderId || !folderIds.has(layer.folderId)) {
      entries.push({ kind: 'layer', id: layer.id, orderIndex: layer.orderIndex, layer });
    }
  }
  for (const folder of folders) {
    entries.push({ kind: 'folder', id: folder.id, orderIndex: folder.orderIndex, folder });
  }
  entries.sort((left, right) => {
    if (left.orderIndex !== right.orderIndex) return left.orderIndex - right.orderIndex;
    if (left.kind === right.kind) return 0;
    return left.kind === 'layer' ? -1 : 1;
  });
  return entries;
}

/**
 * Layers in effective global render order, bottom to top. A folder's layers
 * appear together at the folder's root position and keep their inner order.
 * Orphaned layers (whose folder is missing) stay at the root instead of
 * disappearing.
 */
export function orderSceneLayers<T extends LayerOrderable, F extends FolderOrderable>(
  layers: readonly T[],
  folders: readonly F[],
): T[] {
  const ordered: T[] = [];
  for (const entry of rootEntriesForScene(layers, folders)) {
    if (entry.kind === 'layer') {
      ordered.push(entry.layer);
      continue;
    }
    const children = layers
      .filter((layer) => layer.folderId === entry.folder.id)
      .sort((left, right) => left.orderIndex - right.orderIndex);
    ordered.push(...children);
  }
  return ordered;
}

/** A folder's visibility gates its layers without changing their own flags. */
export function isLayerEffectivelyVisible(
  layer: LayerVisibility,
  folders: readonly FolderVisibility[],
): boolean {
  if (!layer.visible) return false;
  if (!layer.folderId) return true;
  const folder = folders.find((entry) => entry.id === layer.folderId);
  return folder ? folder.visible : true;
}
