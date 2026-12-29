export function createAdaptiveResolution(options = {}) {
  const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const min = Math.max(0.25, Math.min(1, finite(options.min, .68)));
  const max = Math.max(min, Math.min(1, finite(options.max, 1)));
  const initial = finite(options.initial, 1);
  const slowMs = Math.max(1, finite(options.slowMs, 23));
  // Keep a real hysteresis band even when callers supply reversed thresholds.
  const fastMs = Math.min(slowMs * .9, Math.max(0, finite(options.fastMs, 14)));
  const slowFrames = Math.max(1, Math.floor(finite(options.slowFrames, 10)));
  const fastFrames = Math.max(1, Math.floor(finite(options.fastFrames, 180)));
  const step = Math.max(.001, Math.min(.5, finite(options.step, .08)));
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

export function getGraphicsAdaptiveMinScale(quality) {
  return ({ niedrig: 0.72, mittel: 0.68, hoch: 0.68, ultra: 0.62 })[quality] ?? 0.72;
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
    niedrig: { smoke: 60, sparks: 24, impactSparks: 12, pixelRatio: 1, emissionRate: 0.65 },
    mittel: { smoke: 100, sparks: 48, impactSparks: 16, pixelRatio: 1.15, emissionRate: 0.85 },
    hoch: { smoke: 150, sparks: 72, impactSparks: 20, pixelRatio: 1.35, emissionRate: 1 },
    ultra: { smoke: 210, sparks: 100, impactSparks: 24, pixelRatio: 1.5, emissionRate: 1.15 }
  };
  return Object.freeze({ ...(profiles[quality] ?? profiles.niedrig) });
}

export function getGraphicsImpactSparkCount(quality, adaptiveScale = 1) {
  const count = getGraphicsEffectBudget(quality).impactSparks;
  const scale = Number.isFinite(adaptiveScale) && adaptiveScale > 0 ? Math.max(0.5, Math.min(1, adaptiveScale)) : 1;
  return Math.max(1, Math.ceil(count * scale));
}

export function getGraphicsPixelRatio(quality, width, height, devicePixelRatio = 1, adaptiveScale = 1) {
  const profile = getGraphicsEffectBudget(quality);
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const pixelCap = Math.sqrt(getGraphicsPixelBudget(quality) / (w * h));
  const scale = Number.isFinite(adaptiveScale) && adaptiveScale > 0 ? Math.max(0.5, Math.min(1, adaptiveScale)) : 1;
  return Math.min(dpr, profile.pixelRatio, pixelCap) * scale;
}

globalThis.R1AdaptiveResolution = Object.freeze({ createAdaptiveResolution, getGraphicsAdaptiveMinScale, getGraphicsPixelBudget, getGraphicsEffectBudget, getGraphicsImpactSparkCount, getGraphicsPixelRatio });
