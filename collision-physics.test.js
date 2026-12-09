import test from "node:test";
import assert from "node:assert/strict";
import { kollision, reifenstapelAuslassen } from "./collision-physics.js";

const car = (overrides = {}) => ({
  x: 0, z: 0, psi: 0, vx: 10, vy: 0, r: 0,
  k: { m: 1000, Iz: 2000 },
  ...overrides
});

const openWorld = { geschlossen: false, hindernisse: () => [] };

test("tire stacks clear the pit entry and pit lane on the pit side", () => {
  const pits = { laenge: 500, rel: s => ((s - 830 + 1000) % 1000) };

  assert.equal(reifenstapelAuslassen(pits, 810, 1000, 1), true, "clears the 30 m approach before entry");
  assert.equal(reifenstapelAuslassen(pits, 830, 1000, 1), true, "clears the lane from its entry");
  assert.equal(reifenstapelAuslassen(pits, 1100, 1000, 1), true, "clears the pit side along the lane");
  assert.equal(reifenstapelAuslassen(pits, 1360, 1000, 1), true, "clears the 30 m approach after the pit exit");
  assert.equal(reifenstapelAuslassen(pits, 1380, 1000, 1), false, "restores stacks after the exit clearance");
  assert.equal(reifenstapelAuslassen(pits, 810, 1000, -1), false, "keeps stacks on the other side");
  assert.equal(reifenstapelAuslassen(pits, 700, 1000, 1), false, "keeps stacks away from the pit");
});

test("multiplayer car contact responds to the other car's velocity", () => {
  const body = car();
  const impact = kollision(body, openWorld, [{ x: 3, z: 0, psi: 0, vx: 0, vz: 0, mass: 1000 }]);

  assert.ok(impact > 0);
  assert.ok(body.vx > 0 && body.vx < 8, `expected a rebound, got ${body.vx} m/s`);
});

test("tire stacks produce an elastic contact impulse", () => {
  const body = car({ x: -1.45, z: -5.4, vx: 0, vy: -10 });
  const points = Array.from({ length: 32 }, (_, i) => ({ x: 0, z: 0, psi: 0, kruemmung: i === 1 ? .01 : 0 }));
  const world = {
    ...openWorld,
    geschlossen: true,
    breite: 4,
    auslauf: 1,
    linie: { p: points, ds: 1 },
    strasse: () => ({ s: 1, q: 0, psi: 0 })
  };

  const impact = kollision(body, world);
  const frontContactSpeed = body.vy + body.r * 1.45;

  assert.ok(impact > 8);
  assert.ok(frontContactSpeed > 0, `expected the tire contact point to rebound, got ${frontContactSpeed} m/s`);
});

test("hard rail impacts register a visible track dent", () => {
  const body = car({ vx: 0, vy: 12 });
  const dents = [];
  const world = {
    ...openWorld,
    geschlossen: true,
    breite: 4,
    auslauf: 1,
    strasse: () => ({ s: 12, q: 2.1, psi: 0 }),
    delleLeitplanke: (s, side, speed) => dents.push({ s, side, speed })
  };

  kollision(body, world);

  assert.ok(dents.length > 0);
  assert.equal(dents[0].side, 1);
  assert.ok(dents[0].speed > 8);
});
