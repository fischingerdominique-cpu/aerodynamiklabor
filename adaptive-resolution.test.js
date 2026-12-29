import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdaptiveResolution, getGraphicsPixelBudget, getGraphicsEffectBudget } from './adaptive-resolution.js';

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
    assert.ok(qualities[i].pixelRatio > qualities[i - 1].pixelRatio);
  }
});

test('unknown effect presets fall back to a conservative immutable profile', () => {
  const budget = getGraphicsEffectBudget('unknown');
  assert.deepEqual(budget, { smoke: 60, sparks: 24, pixelRatio: 1 });
  assert.equal(Object.isFrozen(budget), true);
});
