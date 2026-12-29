import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as moduleApi from './adaptive-resolution.js';

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const marker = '/* Synchronous bootstrap: the classic game script must never depend on a module having finished loading. */';
const markerIndex = html.indexOf(marker);
assert.notEqual(markerIndex, -1, 'synchronous adaptive-resolution bootstrap must exist');

const scriptStart = html.lastIndexOf('<script>', markerIndex);
const scriptEnd = html.indexOf('</script>', markerIndex);
assert.ok(scriptStart >= 0 && scriptEnd > markerIndex, 'bootstrap must be a complete inline script');
const bootstrap = html.slice(scriptStart + '<script>'.length, scriptEnd);
const moduleScriptIndex = html.indexOf('src="./adaptive-resolution.js"');
const classicGameIndex = html.indexOf('/* Sprachpaket Deutsch');
assert.ok(moduleScriptIndex > scriptEnd, 'bootstrap must run before adaptive-resolution module loading');
assert.ok(classicGameIndex > scriptEnd, 'bootstrap must run before the classic game code');

test('startup bootstrap exposes adaptive resolution before deferred modules execute', () => {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(bootstrap, context);
  assert.equal(typeof context.R1AdaptiveResolution.createAdaptiveResolution, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsPixelBudget, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsEffectBudget, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsPixelRatio, 'function');
});

test('startup bootstrap adaptive controller handles slow and fast frames safely', () => {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(bootstrap, context);
  const controller = context.R1AdaptiveResolution.createAdaptiveResolution({
    initial: 1, min: 0.6, slowMs: 20, slowFrames: 2, fastMs: 12, fastFrames: 2, step: 0.1
  });
  assert.equal(controller.value, 1);
  controller.observe(25);
  assert.equal(controller.observe(25), 0.9);
  controller.observe(8);
  assert.ok(Math.abs(controller.observe(8) - 0.95) < 1e-9);
  assert.ok(Math.abs(controller.observe(NaN) - 0.95) < 1e-9);
});

test('startup bootstrap graphics budgets and pixel ratio match the quality presets', () => {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(bootstrap, context);
  const api = context.R1AdaptiveResolution;
  assert.equal(api.getGraphicsPixelBudget('ultra'), 4200000);
  assert.equal(api.getGraphicsEffectBudget('ultra').smoke, 210);
  assert.equal(api.getGraphicsImpactSparkCount('ultra', 0.5), 12);
  const ratio = api.getGraphicsPixelRatio('ultra', 1280, 720, 2, 0.7);
  assert.ok(ratio > 0 && ratio <= 1.05);
});

test('synchronous bootstrap stays behaviorally aligned with the ES module API', () => {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(bootstrap, context);
  const inlineApi = context.R1AdaptiveResolution;
  for (const quality of ['niedrig', 'mittel', 'hoch', 'ultra', 'unknown']) {
    assert.equal(inlineApi.getGraphicsAdaptiveMinScale(quality), moduleApi.getGraphicsAdaptiveMinScale(quality));
    assert.equal(inlineApi.getGraphicsPixelBudget(quality), moduleApi.getGraphicsPixelBudget(quality));
    assert.deepEqual(
      { ...inlineApi.getGraphicsEffectBudget(quality) },
      { ...moduleApi.getGraphicsEffectBudget(quality) }
    );
    for (const scale of [0.5, 0.62, 0.85, 1]) {
      assert.equal(
        inlineApi.getGraphicsImpactSparkCount(quality, scale),
        moduleApi.getGraphicsImpactSparkCount(quality, scale)
      );
      assert.ok(Math.abs(
        inlineApi.getGraphicsPixelRatio(quality, 1920, 1080, 2, scale) -
        moduleApi.getGraphicsPixelRatio(quality, 1920, 1080, 2, scale)
      ) < 1e-12);
    }
  }
  const options = { initial: 0.92, min: 0.6, max: 1, slowMs: 21, fastMs: 13, slowFrames: 3, fastFrames: 4, step: 0.07 };
  const inlineController = inlineApi.createAdaptiveResolution(options);
  const moduleController = moduleApi.createAdaptiveResolution(options);
  for (const frameMs of [16, 25, 27, 24, 8, 8, 8, 8, 15, NaN, 30, 30, 30]) {
    const inlineScale = inlineController.observe(frameMs);
    const moduleScale = moduleController.observe(frameMs);
    assert.ok(Math.abs(inlineScale - moduleScale) < 1e-12);
  }
});
