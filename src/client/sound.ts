const VOLUME_STORAGE_KEY = 'tabletop-sound-volume';
const DEFAULT_VOLUME_PERCENT = 70;

const activeInstances = new Set<HTMLAudioElement>();
let currentVolumePercent = loadInitialVolume();
let unlockAttached = false;
let audioUnlocked = false;

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME_PERCENT;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function loadInitialVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw === null) return DEFAULT_VOLUME_PERCENT;
    return clampPercent(Number.parseInt(raw, 10));
  } catch {
    return DEFAULT_VOLUME_PERCENT;
  }
}

export function getSoundVolume(): number {
  return currentVolumePercent;
}

export function setSoundVolume(percent: number): number {
  currentVolumePercent = clampPercent(percent);
  try {
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(currentVolumePercent));
  } catch {
    // Ignore storage quota/privacy mode errors; in-memory volume still applies.
  }
  const normalized = currentVolumePercent / 100;
  for (const audio of activeInstances) {
    audio.volume = normalized;
    audio.muted = currentVolumePercent <= 0;
  }
  return currentVolumePercent;
}

export function attachAudioUnlock(): void {
  if (unlockAttached || typeof document === 'undefined') return;
  unlockAttached = true;
  const unlock = (): void => {
    audioUnlocked = true;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      try {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
        void ctx.close().catch(() => undefined);
      } catch {
        // Ignore AudioContext unlock errors.
      }
    }
    document.removeEventListener('pointerdown', unlock);
    document.removeEventListener('keydown', unlock);
  };
  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock, { passive: true });
}

export function playSoundUrl(url: string): void {
  attachAudioUnlock();
  if (!url) return;
  try {
    const audio = new Audio(url);
    audio.preload = 'auto';
    audio.volume = currentVolumePercent / 100;
    audio.muted = currentVolumePercent <= 0;
    const cleanup = (): void => {
      activeInstances.delete(audio);
      audio.removeEventListener('ended', cleanup);
      audio.removeEventListener('error', cleanup);
    };
    audio.addEventListener('ended', cleanup);
    audio.addEventListener('error', cleanup);
    activeInstances.add(audio);
    if (currentVolumePercent <= 0) return;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (!audioUnlocked) {
          cleanup();
        } else {
          cleanup();
        }
      });
    }
  } catch {
    // Ignore audio construction errors in restricted environments.
  }
}
