/** Minimal shape needed to prepare a board collection for ordered rendering. */
export interface LayerRenderItem {
  layerId: string;
  orderIndex: number;
}

/**
 * Groups items for visible layers while preserving the order produced by the
 * former per-layer `filter(...).sort(orderIndex)` path.
 *
 * The comparator does not depend on the layer. Sorting the copied source once
 * is therefore equivalent to sorting each layer's stable subsequence, even
 * when several items share the same orderIndex.
 */
export function groupItemsByVisibleLayer<T extends LayerRenderItem>(
  visibleLayerIds: ReadonlySet<string>,
  items: readonly T[],
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const layerId of visibleLayerIds) grouped.set(layerId, []);

  const sortedItems = [...items].sort((left, right) => left.orderIndex - right.orderIndex);
  for (const item of sortedItems) {
    const layerItems = grouped.get(item.layerId);
    if (layerItems) layerItems.push(item);
  }
  return grouped;
}
