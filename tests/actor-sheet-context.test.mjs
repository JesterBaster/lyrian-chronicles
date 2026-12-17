import assert from "node:assert/strict";
import test from "node:test";

/**
 * Runs the sheet's item preparation for real. A name used there without being
 * declared (0.6.51 read `actor` where only `this.document` exists) threw on
 * every render and left every character sheet unable to open, and no test
 * called this method.
 */
class ActorSheetV2Stub {
  constructor(document) {
    this.document = document;
  }
}

const originalFoundry = globalThis.foundry;
const originalGame = globalThis.game;
globalThis.foundry = {
  applications: {
    api: { HandlebarsApplicationMixin: (Base) => class extends Base {} },
    sheets: { ActorSheetV2: ActorSheetV2Stub }
  }
};
globalThis.game = { i18n: { localize: (key) => key, format: (key) => key } };

const { LyrianActorSheet } = await import("../module/sheets/actor-sheet.mjs");

test.after(() => {
  globalThis.foundry = originalFoundry;
  globalThis.game = originalGame;
});

const item = (id, type, system = {}, flags = {}) => ({
  id, type, name: id, system,
  getFlag: (scope, key) => flags[key] ?? null
});

function actor(type, items = []) {
  const system = {
    equipment: { weapons: [], weaponConflicts: [], modEffects: [], mainHand: null, offHand: null },
    turn: {},
    exp: { total: 0, spent: 0, available: 0 },
    spiritCore: 0,
    universalDamageType: "physical",
    hp: { maxBonus: 2 },
    defences: { guardBonus: 1 }
  };
  return {
    type,
    system,
    _source: { system: { hp: { maxBonus: 2 }, mana: {}, ap: {}, rp: {}, defences: { guardBonus: 1 } } },
    items: Object.assign([...items], { get(id) { return items.find((entry) => entry.id === id); } })
  };
}

for (const type of ["character", "npc"]) {
  test(`a ${type} sheet prepares its items without throwing`, () => {
    const sheet = new LyrianActorSheet(actor(type, [
      item("sword", "weapon", { equipped: false, damageType: "physical" }),
      item("coat", "armor", {}),
      item("strike", "ability", { timing: "action" })
    ]));
    const context = { system: sheet.document.system, isCharacter: type === "character", isNPC: type !== "character" };
    assert.doesNotThrow(() => sheet._prepareItems(context));
    assert.ok(Array.isArray(context.bonusFields) && context.bonusFields.length > 0);
    assert.deepEqual(context.modEffects, []);
    assert.equal(context.weaponRows.length, 1);
  });
}
