import test from "node:test";
import assert from "node:assert/strict";
import { MAX_REMOTE_ENGINE_VOICES, mixRemoteEngines } from "./remote-engine-audio.js";

const listener = { x: 0, z: 0, yaw: 0 };

test("remote engines pan according to their position and fade with distance", () => {
  const [near, far] = mixRemoteEngines([
    { id: "left", x: 0, z: -10 },
    { id: "right", x: 0, z: 40 }
  ], listener);

  assert.ok(near.pan < 0);
  assert.ok(far.pan > 0);
  assert.ok(near.gain > far.gain);
});

test("remote engine mixing ignores paused and distant cars and stays bounded", () => {
  const cars = Array.from({ length: 14 }, (_, i) => ({ id: String(i), x: i + 1, z: 0 }))
    .concat([{ id: "paused", x: 1, z: 0, paused: true }, { id: "far", x: 500, z: 0 }]);

  const mixed = mixRemoteEngines(cars, listener);

  assert.equal(mixed.length, MAX_REMOTE_ENGINE_VOICES);
  assert.equal(mixed[0].id, "0");
  assert.ok(mixed.every(car => !car.paused && car.distance < 180));
});
