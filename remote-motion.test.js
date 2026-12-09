import test from "node:test";
import assert from "node:assert/strict";
import { appendSnapshot, sampleSnapshots, MAX_SNAPSHOTS } from "./remote-motion.js";

const state = (x, yaw = 0, speed = 10) => ({ x, y: 0, z: 0, yaw, speed });

test("interpolates position and speed between buffered snapshots", () => {
  const player = { snapshots: [] };
  appendSnapshot(player, state(0, 0, 0), 100);
  appendSnapshot(player, state(10, 1, 20), 200);
  assert.deepEqual(sampleSnapshots(player.snapshots, 150), { x: 5, y: 0, z: 0, yaw: .5, speed: 10 });
});

test("interpolates yaw over the shortest path across the angle boundary", () => {
  const snapshots = [
    { ...state(0, Math.PI - .1), receivedAt: 100 },
    { ...state(0, -Math.PI + .1), receivedAt: 200 }
  ];
  const sample = sampleSnapshots(snapshots, 150);
  assert.ok(Math.abs(Math.abs(sample.yaw) - Math.PI) < 1e-9);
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
