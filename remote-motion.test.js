import test from "node:test";
import assert from "node:assert/strict";
import { appendSnapshot, sampleSnapshots, MAX_SNAPSHOTS } from "./remote-motion.js";

const state = (x, yaw = 0, speed = 10) => ({ x, y: 0, z: 0, yaw, speed, rpm: 900, throttle: 0 });

test("interpolates position and speed between buffered snapshots", () => {
  const player = { snapshots: [] };
  appendSnapshot(player, state(0, 0, 0), 100);
  appendSnapshot(player, state(10, 1, 20), 200);
  assert.deepEqual(sampleSnapshots(player.snapshots, 150), { x: 5, y: 0, z: 0, yaw: .5, speed: 10, rpm: 900, throttle: 0 });
});

test("interpolates yaw over the shortest path across the angle boundary", () => {
  const snapshots = [
    { ...state(0, Math.PI - .1), receivedAt: 100 },
    { ...state(0, -Math.PI + .1), receivedAt: 200 }
  ];
  const sample = sampleSnapshots(snapshots, 150);
  assert.ok(Math.abs(Math.abs(sample.yaw) - Math.PI) < 1e-9);
});

test("interpolates remote engine rpm and throttle for audio", () => {
  const player = { snapshots: [] };
  appendSnapshot(player, { x: 0, y: 0, z: 0, yaw: 0, speed: 10, rpm: 1200, throttle: .2 }, 1000);
  appendSnapshot(player, { x: 1, y: 0, z: 0, yaw: 0, speed: 20, rpm: 5200, throttle: .8 }, 1100);

  const state = sampleSnapshots(player.snapshots, 1050);
  assert.equal(state.rpm, 3200);
  assert.equal(state.throttle, .5);
});

test("holds the last known state during packet loss and idle periods", () => {
  const snapshots = [{ ...state(3, .4), receivedAt: 100 }];
  assert.equal(sampleSnapshots(snapshots, 1000), snapshots[0]);
});

test("teleports snap immediately and old snapshots are discarded", () => {
  const player = { snapshots: [] };
  appendSnapshot(player, state(0), 100);
  appendSnapshot(player, state(100), 200);
  assert.equal(player.snapshots.length, 1);
  assert.equal(sampleSnapshots(player.snapshots, 100).x, 100);
});

test("snapshot history stays bounded", () => {
  const player = { snapshots: [] };
  for (let i = 0; i < MAX_SNAPSHOTS + 5; i += 1) appendSnapshot(player, state(i), i * 50);
  assert.equal(player.snapshots.length, MAX_SNAPSHOTS);
  assert.equal(player.snapshots[0].x, 5);
});
