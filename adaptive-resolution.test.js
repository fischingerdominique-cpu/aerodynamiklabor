import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdaptiveResolution, getGraphicsPixelBudget, getGraphicsEffectBudget, getGraphicsImpactSparkCount, getGraphicsPixelRatio, getGraphicsAdaptiveMinScale } from './adaptive-resolution.js';

test('adaptive resolution starts at the configured scale', () => {
  const controller = createAdaptiveResolution({ initial: 0.9, min: 0.6, max: 1 });
  assert.equal(controller.value, 0.9);
});

test('sustained slow frames lower scale without crossing minimum', () => {
  const controller = createAdaptiveResolution({
    initial: 0.8, min: 0.6, max: 1, slowMs: 20, slowFrames: 2, step: 0.15
  });
  assert.equal(controller.observe(25), 0.8);
  assert.equal(controller.observe(25), 0.65);
  controller.observe(25);
  assert.equal(controller.observe(25), 0.6);
  controller.observe(25);
  assert.equal(controller.observe(25), 0.6);
});

test('sustained fast frames recover gradually without crossing maximum', () => {
  const controller = createAdaptiveResolution({
    initial: 0.8, min: 0.6, max: 0.9, fastMs: 15, fastFrames: 2, step: 0.2
  });
  controller.observe(10);
  assert.equal(controller.observe(10), 0.9);
  controller.observe(10);
  assert.equal(controller.observe(10), 0.9);
});

test('invalid frame measurements do not change scale', () => {
  const controller = createAdaptiveResolution({ initial: 0.85 });
  for (const value of [NaN, Infinity, -1, '16', null]) {
    assert.equal(controller.observe(value), 0.85);
  }
  assert.equal(controller.value, 0.85);
});

test('neutral frame times reset both hysteresis counters', () => {
  const controller = createAdaptiveResolution({
    initial: 1, min: 0.5, max: 1, slowMs: 20, fastMs: 14, slowFrames: 2
  });
  controller.observe(25);
  controller.observe(18);
  assert.equal(controller.observe(25), 1);
});

test('graphics pixel budgets scale with the selected quality preset', () => {
  assert.equal(getGraphicsPixelBudget('niedrig'), 700000);
  assert.equal(getGraphicsPixelBudget('mittel'), 1500000);
  assert.equal(getGraphicsPixelBudget('hoch'), 2600000);
  assert.equal(getGraphicsPixelBudget('ultra'), 4200000);
});

test('unknown graphics presets use the conservative pixel budget', () => {
  assert.equal(getGraphicsPixelBudget('unknown'), 700000);
});

test('effect budgets increase monotonically with quality', () => {
  const qualities = ['niedrig', 'mittel', 'hoch', 'ultra'].map(getGraphicsEffectBudget);
  for (let i = 1; i < qualities.length; i++) {
    assert.ok(qualities[i].smoke > qualities[i - 1].smoke);
    assert.ok(qualities[i].sparks > qualities[i - 1].sparks);
    assert.ok(qualities[i].impactSparks > qualities[i - 1].impactSparks);
    assert.ok(qualities[i].pixelRatio > qualities[i - 1].pixelRatio);
    assert.ok(qualities[i].emissionRate > qualities[i - 1].emissionRate);
  }
});

test('unknown effect presets fall back to a conservative immutable profile', () => {
  const budget = getGraphicsEffectBudget('unknown');
  assert.deepEqual(budget, { smoke: 60, sparks: 24, impactSparks: 12, pixelRatio: 1, emissionRate: 0.65 });
  assert.equal(Object.isFrozen(budget), true);
});

test('effect pixel ratio respects the device and quality caps', () => {
  assert.equal(getGraphicsPixelRatio('ultra', 1280, 720, 2), 1.5);
  assert.equal(getGraphicsPixelRatio('mittel', 1280, 720, 2), 1.15);
  const lowRatio = getGraphicsPixelRatio('niedrig', 1280, 720, 2);
  assert.ok(lowRatio < 1);
  assert.ok(Math.abs(lowRatio - Math.sqrt(700000 / (1280 * 720))) < 0.001);
});

test('effect pixel ratio respects the quality pixel budget on large canvases', () => {
  const ratio = getGraphicsPixelRatio('ultra', 3840, 2160, 2);
  assert.ok(ratio < 1);
  assert.ok(3840 * 2160 * ratio * ratio <= getGraphicsPixelBudget('ultra') + 1);
});

test('impact spark count scales with quality and adaptive resolution', () => {
  assert.equal(getGraphicsImpactSparkCount('niedrig'), 12);
  assert.equal(getGraphicsImpactSparkCount('ultra'), 24);
  assert.equal(getGraphicsImpactSparkCount('ultra', 0.5), 12);
  assert.equal(getGraphicsImpactSparkCount('ultra', 0.7), 17);
  assert.equal(getGraphicsImpactSparkCount('ultra', NaN), 24);
});

test('adaptive resolution scales the effects canvas without exceeding quality caps', () => {
  const full = getGraphicsPixelRatio('ultra', 1280, 720, 2);
  assert.equal(getGraphicsPixelRatio('ultra', 1280, 720, 2, 0.7), full * 0.7);
  assert.equal(getGraphicsPixelRatio('ultra', 1280, 720, 2, 1.5), full);
});

test('invalid dimensions and device ratios use safe defaults', () => {
  assert.equal(getGraphicsPixelRatio('mittel', 0, NaN, 0), 1);
  assert.equal(getGraphicsPixelRatio('mittel', 1280, 720, 2, NaN), getGraphicsPixelRatio('mittel', 1280, 720, 2));
});

test('adaptive resolution clamps invalid configuration to safe bounds', () => {
  const controller = createAdaptiveResolution({
    initial: 4, min: 1.4, max: -2, slowFrames: 0, step: -1
  });
  assert.equal(controller.value, 1);
  const bounded = createAdaptiveResolution({
    initial: -4, min: -2, max: 0.8, slowFrames: 1, step: 0.2
  });
  assert.equal(bounded.value, 0.25);
  assert.equal(bounded.observe(30), 0.25);
});

test('adaptive resolution ignores non-finite tuning values', () => {
  const controller = createAdaptiveResolution({
    initial: NaN, min: NaN, max: Infinity, slowMs: NaN,
    fastMs: Infinity, slowFrames: NaN, fastFrames: Infinity, step: NaN
  });
  assert.equal(controller.value, 1);
  for (let i = 0; i < 10; i++) controller.observe(30);
  assert.equal(controller.value, 0.92);
});

test('adaptive resolution keeps a valid hysteresis band for reversed thresholds', () => {
  const controller = createAdaptiveResolution({
    initial: 1, min: 0.5, max: 1, slowMs: 18, fastMs: 30,
    slowFrames: 2, fastFrames: 2, step: 0.1
  });
  assert.equal(controller.observe(24), 1);
  assert.equal(controller.observe(24), 0.9);
  assert.equal(controller.observe(17), 0.9);
  assert.equal(controller.observe(10), 0.9);
  assert.ok(Math.abs(controller.observe(10) - 0.95) < 1e-9);
});


test('adaptive minimum scales remain available for every quality preset', () => {
  assert.equal(getGraphicsAdaptiveMinScale('niedrig'), 0.72);
  assert.equal(getGraphicsAdaptiveMinScale('mittel'), 0.68);
  assert.equal(getGraphicsAdaptiveMinScale('hoch'), 0.68);
  assert.equal(getGraphicsAdaptiveMinScale('ultra'), 0.62);
  assert.equal(getGraphicsAdaptiveMinScale('unknown'), 0.72);
});
