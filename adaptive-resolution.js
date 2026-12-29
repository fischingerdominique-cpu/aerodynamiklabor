export function createAdaptiveResolution({ initial = 1, min = .68, max = 1, slowMs = 23, fastMs = 14, slowFrames = 10, fastFrames = 180, step = .08 } = {}) {
  let scale = Math.max(min, Math.min(max, initial));
  let slow = 0, fast = 0;
  return Object.freeze({
    get value() { return scale; },
    observe(frameMs) {
      if (!Number.isFinite(frameMs) || frameMs < 0) return scale;
      if (frameMs > slowMs) {
        slow++;
        fast = 0;
        if (slow >= slowFrames) { scale = Math.max(min, scale - step); slow = 0; }
      } else if (frameMs < fastMs) {
        fast++;
        slow = 0;
        if (fast >= fastFrames) { scale = Math.min(max, scale + step * .5); fast = 0; }
      } else {
        slow = 0;
        fast = 0;
      }
      return scale;
    }
  });
}

export function getGraphicsPixelBudget(quality) {
  return ({
    niedrig: 700000,
    mittel: 1500000,
    hoch: 2600000,
    ultra: 4200000
  })[quality] ?? 700000;
}

export function getGraphicsEffectBudget(quality) {
  const profiles = {
    niedrig: { smoke: 60, sparks: 24, pixelRatio: 1 },
    mittel: { smoke: 100, sparks: 48, pixelRatio: 1.15 },
    hoch: { smoke: 150, sparks: 72, pixelRatio: 1.35 },
    ultra: { smoke: 210, sparks: 100, pixelRatio: 1.5 }
  };
  return Object.freeze({ ...(profiles[quality] ?? profiles.niedrig) });
}

globalThis.R1AdaptiveResolution = Object.freeze({ createAdaptiveResolution, getGraphicsPixelBudget, getGraphicsEffectBudget });
