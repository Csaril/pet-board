import assert from 'node:assert/strict';
import test from 'node:test';
import { createFrameBatcher } from './frame-batcher.js';

function makeFrames() {
  let nextHandle = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  return {
    callbacks,
    request(callback: FrameRequestCallback) {
      const handle = nextHandle++;
      callbacks.set(handle, callback);
      return handle;
    },
    cancel(handle: number) { callbacks.delete(handle); },
    flushNext() {
      const entry = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
      if (!entry) throw new Error('No animation frame is pending.');
      callbacks.delete(entry[0]);
      entry[1](0);
    },
  };
}

test('one image load requests one redraw on the next frame', () => {
  const frames = makeFrames();
  let redraws = 0;
  const batcher = createFrameBatcher(() => { redraws += 1; }, frames.request, frames.cancel);

  batcher.request();
  assert.equal(frames.callbacks.size, 1);
  frames.flushNext();
  assert.equal(redraws, 1);
  assert.equal(frames.callbacks.size, 0);
});

test('multiple image loads before a frame coalesce into one redraw', () => {
  const frames = makeFrames();
  let redraws = 0;
  const batcher = createFrameBatcher(() => { redraws += 1; }, frames.request, frames.cancel);

  for (let image = 0; image < 30; image += 1) batcher.request();
  assert.equal(frames.callbacks.size, 1);
  frames.flushNext();
  assert.equal(redraws, 1);
});

test('a late image load requests a new redraw after the previous frame', () => {
  const frames = makeFrames();
  let redraws = 0;
  const batcher = createFrameBatcher(() => { redraws += 1; }, frames.request, frames.cancel);

  batcher.request();
  frames.flushNext();
  batcher.request();
  assert.equal(frames.callbacks.size, 1);
  frames.flushNext();
  assert.equal(redraws, 2);
});

test('cancel discards queued work and invalidates an already dequeued frame', () => {
  const callbacks = new Map<number, FrameRequestCallback>();
  let handle = 0;
  let redraws = 0;
  const batcher = createFrameBatcher(
    () => { redraws += 1; },
    (callback) => { const next = handle++; callbacks.set(next, callback); return next; },
    (current) => { callbacks.delete(current); },
  );

  batcher.request();
  const staleCallback = callbacks.get(0)!;
  callbacks.delete(0); // Simulate a callback already dequeued by the browser.
  batcher.cancel();
  staleCallback(0);
  assert.equal(redraws, 0);
  assert.equal(callbacks.size, 0);
});

test('request after cancel schedules a fresh frame', () => {
  const frames = makeFrames();
  let redraws = 0;
  const batcher = createFrameBatcher(() => { redraws += 1; }, frames.request, frames.cancel);

  batcher.request();
  batcher.cancel();
  assert.equal(frames.callbacks.size, 0);
  batcher.request();
  assert.equal(frames.callbacks.size, 1);
  frames.flushNext();
  assert.equal(redraws, 1);
});

test('a stale callback never clears a newer pending frame', () => {
  const callbacks = new Map<number, FrameRequestCallback>();
  let handle = 0;
  let redraws = 0;
  const batcher = createFrameBatcher(
    () => { redraws += 1; },
    (callback) => { const next = handle++; callbacks.set(next, callback); return next; },
    (current) => { callbacks.delete(current); },
  );

  batcher.request();
  const staleCallback = callbacks.get(0)!;
  callbacks.delete(0); // Dequeued by the browser but not executed yet.
  batcher.cancel();
  batcher.request();
  assert.equal(callbacks.size, 1);
  staleCallback(0);
  assert.equal(callbacks.size, 1, 'the stale callback must not clear the fresh frame');
  callbacks.get(1)!(0);
  assert.equal(redraws, 1);
});

test('a request made inside the callback schedules the next frame', () => {
  const frames = makeFrames();
  let redraws = 0;
  let batcher: ReturnType<typeof createFrameBatcher>;
  batcher = createFrameBatcher(() => {
    redraws += 1;
    if (redraws === 1) batcher.request();
  }, frames.request, frames.cancel);

  batcher.request();
  frames.flushNext();
  assert.equal(redraws, 1);
  assert.equal(frames.callbacks.size, 1, 'the late request must not be lost');
  frames.flushNext();
  assert.equal(redraws, 2);
});
