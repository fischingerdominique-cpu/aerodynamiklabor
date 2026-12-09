import test from "node:test";
import assert from "node:assert/strict";
import { minimapArrowRotation } from "./minimap-orientation.js";

const tipAngle = rotation => rotation - Math.PI / 2;
const near = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

test("static minimap arrows point along the car heading", () => {
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, .73]) {
    assert.ok(Math.abs(near(tipAngle(minimapArrowRotation(yaw)), yaw)) < 1e-10);
  }
});

test("rotating minimap arrows stay aligned relative to the player", () => {
  const playerYaw = -.42;
  for (const yaw of [0, Math.PI / 2, Math.PI, -.9]) {
    const mapRotation = -playerYaw - Math.PI / 2;
    const expected = yaw - playerYaw - Math.PI / 2;
    assert.ok(Math.abs(near(tipAngle(minimapArrowRotation(yaw, mapRotation)), expected)) < 1e-10);
  }
});
