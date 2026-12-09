import assert from 'node:assert/strict';
import test from 'node:test';
import { groupItemsByVisibleLayer, type LayerRenderItem } from './render-collections.js';

interface Item extends LayerRenderItem {
  id: string;
}

function previousGrouping(
  layers: readonly { id: string; visible: boolean; orderIndex: number }[],
  items: readonly Item[],
): Map<string, Item[]> {
  const result = new Map<string, Item[]>();
  for (const layer of layers.filter((entry) => entry.visible).sort((left, right) => left.orderIndex - right.orderIndex)) {
    result.set(layer.id, items.filter((item) => item.layerId === layer.id).sort((left, right) => left.orderIndex - right.orderIndex));
  }
  return result;
}

function assertEquivalent(layers: readonly { id: string; visible: boolean; orderIndex: number }[], items: readonly Item[]): void {
  const visibleLayers = layers.filter((layer) => layer.visible).sort((left, right) => left.orderIndex - right.orderIndex);
  const expected = previousGrouping(layers, items);
  const actual = groupItemsByVisibleLayer(new Set(visibleLayers.map((layer) => layer.id)), items);
  assert.deepEqual([...actual.keys()], [...expected.keys()]);
  for (const layer of visibleLayers) {
    assert.deepEqual(actual.get(layer.id), expected.get(layer.id), `different item order for ${layer.id}`);
  }
}

test('preserves per-layer order with hidden, empty and missing layers', () => {
  const layers = [
    { id: 'first', visible: true, orderIndex: 2 },
    { id: 'hidden', visible: false, orderIndex: 0 },
    { id: 'empty', visible: true, orderIndex: 1 },
  ];
  const items: Item[] = [
    { id: 'a', layerId: 'first', orderIndex: 3 },
    { id: 'hidden-item', layerId: 'hidden', orderIndex: 0 },
    { id: 'orphan', layerId: 'deleted-layer', orderIndex: 0 },
    { id: 'b', layerId: 'first', orderIndex: 1 },
    { id: 'c', layerId: 'first', orderIndex: 1 },
  ];
  assertEquivalent(layers, items);
  const result = groupItemsByVisibleLayer(new Set(['first', 'empty']), items);
  assert.deepEqual(result.get('first')?.map((item) => item.id), ['b', 'c', 'a']);
  assert.deepEqual(result.get('empty'), []);
});

test('matches the previous algorithm across five independent collections', () => {
  const layers = Array.from({ length: 9 }, (_, index) => ({
    id: `layer-${index}`,
    visible: index % 3 !== 1,
    orderIndex: 8 - index,
  }));
  for (let collection = 0; collection < 5; collection += 1) {
    const items = Array.from({ length: 137 }, (_, index): Item => ({
      id: `${collection}-${index}`,
      layerId: index % 17 === 0 ? 'deleted-layer' : `layer-${(index * 7 + collection) % layers.length}`,
      orderIndex: (index * 11 + collection) % 13,
    }));
    assertEquivalent(layers, items);
  }
});

test('preserves the full order for large collections with equal sort keys', () => {
  const layers = Array.from({ length: 6 }, (_, index) => ({ id: `layer-${index}`, visible: index !== 4, orderIndex: index }));
  const items = Array.from({ length: 10_000 }, (_, index): Item => ({
    id: `item-${index}`,
    layerId: index % 19 === 0 ? 'removed' : `layer-${index % layers.length}`,
    orderIndex: index % 5,
  }));
  assertEquivalent(layers, items);
});

test('returns no groups when there are no visible layers', () => {
  assert.deepEqual(groupItemsByVisibleLayer(new Set(), [{ id: 'orphan', layerId: 'gone', orderIndex: 0 }]), new Map());
});
