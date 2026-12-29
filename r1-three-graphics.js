import * as THREE from './vendor/three/three.module.js';
import { getGraphicsEffectBudget, getGraphicsImpactSparkCount, getGraphicsPixelRatio } from './adaptive-resolution.js';

let activeInstance = null;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

function particleSystem(scene, count, kind) {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: kind === 'spark' ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { uPixelRatio: { value: 1 }, uKind: { value: kind === 'spark' ? 1 : 0 } },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      attribute vec3 aColor;
      uniform float uPixelRatio;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vAlpha = aAlpha;
        vColor = aColor;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        gl_PointSize = aSize * uPixelRatio;
      }
    `,
    fragmentShader: `
      uniform float uKind;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p) * 2.0;
        float alpha = uKind > 0.5
          ? (1.0 - smoothstep(0.08, 0.52, d)) * vAlpha
          : exp(-d * d * 4.2) * (1.0 - smoothstep(0.35, 1.0, d)) * vAlpha;
        if (alpha < 0.008) discard;
        vec3 color = uKind > 0.5 ? vColor * (1.0 + 1.8 * (1.0 - d)) : vColor;
        gl_FragColor = vec4(color, alpha);
      }
    `
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = kind === 'spark' ? 3 : 1;
  scene.add(points);
  return { geometry, material, points, count, positions, sizes, alphas, colors };
}

function create(canvas, options = {}) {
  if (activeInstance) activeInstance.dispose();
  const quality = options.quality || 'mittel';
  const budget = getGraphicsEffectBudget(quality);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
    premultipliedAlpha: false,
    depth: false,
    stencil: false
  });
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const smoke = particleSystem(scene, budget.smoke, 'smoke');
  const sparks = particleSystem(scene, budget.sparks, 'spark');
  const smokePool = Array.from({ length: smoke.count }, () => ({ life: 0, maxLife: 1, x: 0, y: 0, vx: 0, vy: 0, size: 20, color: [0.34, 0.37, 0.4] }));
  const sparkPool = Array.from({ length: sparks.count }, () => ({ life: 0, maxLife: 0.5, x: 0, y: 0, vx: 0, vy: 0, size: 3, color: [1, 0.65, 0.25] }));
  let smokeCursor = 0, sparkCursor = 0, smokeBudget = 0, impactCooldown = 0;
  let width = 0, height = 0, pixelRatio = 0, disposed = false;
  let resizeDirty = true, lastDevicePixelRatio = 0, lastAdaptiveScale = 1;
  const resizeTarget = canvas.parentElement || canvas;
  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { resizeDirty = true; })
    : null;
  resizeObserver?.observe(resizeTarget);
  const onWindowResize = () => { resizeDirty = true; };
  window.addEventListener('resize', onWindowResize, { passive: true });

  function resize(adaptiveScale = 1) {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const scale = Number.isFinite(adaptiveScale) && adaptiveScale > 0 ? clamp(adaptiveScale, 0.5, 1) : 1;
    if (!resizeDirty && devicePixelRatio === lastDevicePixelRatio && scale === lastAdaptiveScale) return;
    const rect = resizeTarget.getBoundingClientRect?.();
    const w = Math.max(1, Math.round(rect?.width || canvas.clientWidth || 1));
    const h = Math.max(1, Math.round(rect?.height || canvas.clientHeight || 1));
    const ratio = getGraphicsPixelRatio(quality, w, h, devicePixelRatio, scale);
    resizeDirty = false;
    lastDevicePixelRatio = devicePixelRatio;
    lastAdaptiveScale = scale;
    if (w === width && h === height && Math.abs(ratio - pixelRatio) < 0.001) return;
    width = w; height = h; pixelRatio = ratio;
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h, false);
    const actualRatio = renderer.getPixelRatio();
    smoke.material.uniforms.uPixelRatio.value = actualRatio;
    sparks.material.uniforms.uPixelRatio.value = actualRatio;
  }

  function emit(pool, cursor, point, config) {
    if (!point || point[2] < 0 || point[2] > 1 || point[0] < -0.08 || point[0] > 1.08 || point[1] < -0.08 || point[1] > 1.08) return cursor;
    const p = pool[cursor];
    p.x = point[0] * 2 - 1;
    p.y = 1 - point[1] * 2;
    p.vx = config.vx;
    p.vy = config.vy;
    p.life = p.maxLife = config.life;
    p.size = config.size;
    p.color = config.color;
    return (cursor + 1) % pool.length;
  }

  function updateSystem(system, pool, dt, kind) {
    const pos = system.positions, sizes = system.sizes, alphas = system.alphas, colors = system.colors;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i], k = i * 3;
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (kind === 'smoke') {
          p.vx *= Math.exp(-dt * 0.8);
          p.vy += dt * 0.018;
        } else {
          p.vy -= dt * 0.42;
          p.vx *= Math.exp(-dt * 0.18);
        }
      }
      const alive = p.life > 0;
      const t = alive ? clamp(p.life / p.maxLife, 0, 1) : 0;
      pos[k] = alive ? p.x : 0;
      pos[k + 1] = alive ? p.y : 0;
      pos[k + 2] = 0;
      sizes[i] = alive ? p.size * (kind === 'smoke' ? 0.65 + (1 - t) * 1.15 : 0.65 + t * 0.35) : 0;
      alphas[i] = alive ? (kind === 'smoke' ? Math.sin(Math.PI * t) * 0.25 : t * 0.95) : 0;
      colors[k] = p.color[0]; colors[k + 1] = p.color[1]; colors[k + 2] = p.color[2];
    }
    system.geometry.attributes.position.needsUpdate = true;
    system.geometry.attributes.aSize.needsUpdate = true;
    system.geometry.attributes.aAlpha.needsUpdate = true;
    system.geometry.attributes.aColor.needsUpdate = true;
  }

  function update(frame = {}) {
    if (disposed) return;
    const adaptiveScale = Number.isFinite(frame.adaptiveScale) && frame.adaptiveScale > 0 ? clamp(frame.adaptiveScale, 0.5, 1) : 1;
    resize(adaptiveScale);
    const dt = clamp(Number(frame.dt) || 0, 0, 0.05);
    const car = frame.car || {};
    const project = frame.project;
    if (typeof project === 'function' && Number(frame.speed) > 2) {
      const slip = Math.max(Number(car.schlupfH) || 0, Number(car.schlupfV) || 0);
      const offroad = frame.offroad === true;
      const wetness = clamp(Number(frame.wet) || 0, 0, 1);
      const rain = clamp(Number(frame.rain) || 0, 0, 1);
      const smokeStrength = clamp((slip - 0.12) * 2.6, 0, 1) + (offroad ? 0.65 : 0);
      const sprayStrength = !offroad ? wetness * clamp((Number(frame.speed) - 8) / 28, 0, 1) * (0.3 + rain * 0.7) : 0;
      smokeBudget += dt * budget.emissionRate * adaptiveScale * (smokeStrength * 34 + sprayStrength * 20 + (frame.throttle > 0.72 ? 1.8 : 0));
      const psi = Number(car.psi) || 0;
      const rearX = (Number(car.x) || 0) - Math.cos(psi) * 1.65;
      const rearZ = (Number(car.z) || 0) - Math.sin(psi) * 1.65;
      const y = Math.max(0, Number(car.y) || 0) + 0.24;
      const sideX = Math.sin(psi) * 0.68;
      const sideZ = -Math.cos(psi) * 0.68;
      while (smokeBudget >= 1) {
        smokeBudget -= 1;
        const side = Math.random() < 0.5 ? -1 : 1;
        const point = project([rearX + sideX * side, y, rearZ + sideZ * side]);
        const dust = offroad;
        const spray = !dust && sprayStrength > smokeStrength * 0.6 && sprayStrength > 0.08;
        smokeCursor = emit(smokePool, smokeCursor, point, {
          vx: rand(-0.09, 0.09) - Math.cos(psi) * (spray ? 0.045 : 0.018),
          vy: spray ? rand(0.008, 0.045) : rand(0.025, 0.09),
          life: spray ? rand(0.28, 0.72) : rand(0.75, 1.65),
          size: spray ? rand(9, 18) : rand(15, 30),
          color: dust ? [0.48, 0.36, 0.23] : spray ? [0.62, 0.72, 0.8] : [0.31, 0.34, 0.38]
        });
      }
    }

    impactCooldown = Math.max(0, impactCooldown - dt);
    if ((Number(frame.impact) || 0) > 0.34 && impactCooldown <= 0 && typeof project === 'function') {
      const p = project([(Number(car.x) || 0), (Number(car.y) || 0) + 0.65, (Number(car.z) || 0)]);
      for (let i = 0; i < getGraphicsImpactSparkCount(quality, adaptiveScale); i++) {
        const a = rand(0, Math.PI * 2), v = rand(0.22, 0.9);
        sparkCursor = emit(sparkPool, sparkCursor, p, {
          vx: Math.cos(a) * v, vy: Math.sin(a) * v,
          life: rand(0.18, 0.52), size: rand(2.2, 4.6),
          color: [1, rand(0.35, 0.82), rand(0.08, 0.22)]
        });
      }
      impactCooldown = 0.32;
    }

    updateSystem(smoke, smokePool, dt, 'smoke');
    updateSystem(sparks, sparkPool, dt, 'spark');
    renderer.render(scene, camera);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resizeObserver?.disconnect();
    window.removeEventListener('resize', onWindowResize);
    scene.remove(smoke.points, sparks.points);
    smoke.geometry.dispose(); smoke.material.dispose();
    sparks.geometry.dispose(); sparks.material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    if (activeInstance === api) activeInstance = null;
  }

  const api = { update, dispose };
  activeInstance = api;
  return api;
}

window.R1ThreeGraphics = { create };
