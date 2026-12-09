import test from "node:test";
import assert from "node:assert/strict";
import { cleanName } from "./validation.js";

test("keeps the first uppercase character in a lobby name", () => {
  assert.equal(cleanName("Fahrer"), "Fahrer");
});

test("removes markup and control characters without trimming valid letters", () => {
  assert.equal(cleanName("<Fahrer>\u0001"), "Fahrer");
});

test("keeps the lobby name within its 20 character limit", () => {
  assert.equal(cleanName("ABCDEFGHIJKLMNOPQRSTUV"), "ABCDEFGHIJKLMNOPQRST");
});
