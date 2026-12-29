import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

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
  context.window = context;
  vm.runInNewContext(bootstrap, context);
  assert.equal(typeof context.R1AdaptiveResolution.createAdaptiveResolution, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsPixelBudget, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsEffectBudget, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsPixelRatio, 'function');
});

test('startup bootstrap adaptive controller handles slow and fast frames safely', () => {
  const context = {};
  context.globalThis = context;
  context.window = context;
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
  context.window = context;
  vm.runInNewContext(bootstrap, context);
  const api = context.R1AdaptiveResolution;
  assert.equal(api.getGraphicsPixelBudget('ultra'), 4200000);
  assert.equal(api.getGraphicsEffectBudget('ultra').smoke, 210);
  assert.equal(api.getGraphicsImpactSparkCount('ultra', 0.5), 12);
  const ratio = api.getGraphicsPixelRatio('ultra', 1280, 720, 2, 0.7);
  assert.ok(ratio > 0 && ratio <= 1.05);
});

test('startup bootstrap repairs a missing or incomplete browser global API', () => {
  const context = { R1AdaptiveResolution: {} };
  context.globalThis = context;
  context.window = context;
  vm.runInNewContext(bootstrap, context);
  assert.equal(typeof context.R1AdaptiveResolution.createAdaptiveResolution, 'function');
  assert.equal(typeof context.R1AdaptiveResolution.getGraphicsPixelBudget, 'function');
});

test('head bootstrap exposes the factory before the document body is parsed', () => {
  const headOpen = html.indexOf('<head>');
  const scriptOpen = html.indexOf('<script>', headOpen);
  const scriptClose = html.indexOf('</script>', scriptOpen);
  assert.ok(headOpen >= 0 && scriptOpen > headOpen && scriptClose > scriptOpen,
    'head bootstrap must be the first script in the document');
  const context = {};
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(html.slice(scriptOpen + 8, scriptClose), context);
  assert.equal(typeof context.R1AdaptiveResolution.createAdaptiveResolution, 'function');
  const controller = context.R1AdaptiveResolution.createAdaptiveResolution({ initial: 1, min: 0.5 });
  assert.equal(controller.value, 1);
  assert.equal(typeof controller.observe, 'function');
});

const standaloneHtml = await readFile(new URL('./R1 Aerodynamiklabor (11).html', import.meta.url), 'utf8');

test('standalone HTML entry also bootstraps adaptive resolution in the head', () => {
  const headOpen = standaloneHtml.indexOf('<head>');
  const scriptOpen = standaloneHtml.indexOf('<script>', headOpen);
  const scriptClose = standaloneHtml.indexOf('</script>', scriptOpen);
  assert.ok(headOpen >= 0 && scriptOpen > headOpen && scriptClose > scriptOpen,
    'standalone entry must contain an early head bootstrap');
  const context = {};
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(standaloneHtml.slice(scriptOpen + 8, scriptClose), context);
  assert.equal(typeof context.R1AdaptiveResolution.createAdaptiveResolution, 'function');
});
