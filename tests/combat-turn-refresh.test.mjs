import assert from "node:assert/strict";
import test from "node:test";

/** Core calls `_onStartTurn` on one GM's client for every turn that begins. */
globalThis.Combatant = class {};
globalThis.ChatMessage = { create: async () => ({}) };
globalThis.game = { i18n: { localize: (key) => key } };
Number.isNumeric = (value) => typeof value === "number" && Number.isFinite(value);

const core = [];
globalThis.Combat = class {
  async nextTurn() { core.push("nextTurn"); return this; }
  async nextRound() { core.push("nextRound"); return this; }
  async _onStartTurn(combatant) { core.push(`start:${combatant.id}`); }
};

const { LyrianCombat } = await import("../module/documents/combat.mjs");

function combatant(id, refreshes) {
  return { id, actor: { refreshTurn: async () => refreshes.push(id) } };
}

test("a turn that begins refreshes its combatant, after core's own handling", async () => {
  const refreshes = [];
  await new LyrianCombat()._onStartTurn(combatant("a", refreshes), { round: 2, turn: 0 });
  assert.deepEqual(refreshes, ["a"]);
  assert.deepEqual(core, ["start:a"]);
});

test("ending a turn writes nothing to the next combatant from the presser's client", async () => {
  // A player may not update the monster that acts next: refreshing from
  // nextTurn() was refused there and nobody else ran it.
  const own = Object.getOwnPropertyNames(LyrianCombat.prototype);
  assert.ok(!own.includes("nextTurn"));
  assert.ok(!own.includes("nextRound"));
});

test("stepping back and forward does not refresh a turn twice, and a skipped turn not at all", async () => {
  const refreshes = [];
  const flags = {};
  const a = {
    ...combatant("a", refreshes),
    getFlag: (_scope, key) => flags[key], setFlag: async (_scope, key, value) => { flags[key] = value; }
  };
  const combat = new LyrianCombat();
  await combat._onStartTurn(a, { round: 1, turn: 0, skipped: true });
  await combat._onStartTurn(a, { round: 1, turn: 0 });
  await combat._onStartTurn(a, { round: 1, turn: 0 });
  assert.deepEqual(refreshes, ["a"]);
  await combat._onStartTurn(a, { round: 2, turn: 0 });
  assert.deepEqual(refreshes, ["a", "a"]);
});

test("a combatant with no actor is passed over", async () => {
  await new LyrianCombat()._onStartTurn({ id: "x", actor: null }, {});
});
