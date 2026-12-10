/** Coalesces requests into one animation frame and can cancel queued work. */
export function createFrameBatcher(
  callback: () => void,
  requestFrame: (callback: FrameRequestCallback) => number = (frameCallback) => requestAnimationFrame(frameCallback),
  cancelFrame: (handle: number) => void = (handle) => cancelAnimationFrame(handle),
): { request: () => void; cancel: () => void } {
  let frame: number | undefined;
  let generation = 0;

  return {
    request() {
      if (frame !== undefined) return;
      const scheduledGeneration = generation;
      frame = requestFrame(() => {
        if (scheduledGeneration !== generation) return;
        frame = undefined;
        callback();
      });
    },
    cancel() {
      generation += 1;
      if (frame === undefined) return;
      cancelFrame(frame);
      frame = undefined;
    },
  };
}
