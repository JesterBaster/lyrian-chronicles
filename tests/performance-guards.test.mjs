import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Just enough Foundry for the data models to load; only plain methods run.
const field = class {};
globalThis.foundry ??= {
  abstract: { TypeDataModel: class {} },
  data: { fields: new Proxy({}, { get: () => field }) },
  utils: {}
};
const { LyrianAbility } = await import("../module/data/item.mjs");

const ENTRY = readFileSync(new URL("../module/lyrian.mjs", import.meta.url), "utf8");

test("only the client that changed a race or class reconciles its features", () => {
  const start = ENTRY.indexOf('for (const hook of ["createItem", "updateItem", "deleteItem"])');
  assert.notEqual(start, -1, "the progression sync hook is missing");
  const block = ENTRY.slice(start, ENTRY.indexOf("\n}", start));
  // Every client receives these hooks; the user id is their last argument.
  assert.match(block, /Hooks\.on\(hook, async \(item, \.\.\.args\) =>/);
  const guard = block.indexOf("if (args.at(-1) !== game.user.id) return;");
  assert.notEqual(guard, -1, "the hook must skip changes made by another user");
  assert.ok(guard < block.indexOf("syncProgressionFeatures"), "the check must come before the sync");
});

test("ability cost labels read variable costs without building a regex per prepare", () => {
  const label = (system) => {
    const ability = Object.assign(Object.create(LyrianAbility.prototype), {
      apCost: 0, rpCost: 0, manaCost: 0, rawCost: "", keywords: new Set(), timing: "action", ...system
    });
    ability.prepareDerivedData();
    return ability.costLabel;
  };
  assert.equal(label({ apCost: 2 }), "2 AP");
  assert.equal(label({ rawCost: "X AP" }), "X AP");
  assert.equal(label({ rawCost: "-1 AP, X Mana" }), "X AP, X Mana");
  assert.equal(label({ apCost: 1, rawCost: "1 AP, X RP" }), "1 AP, X RP");
  assert.equal(label({ rawCost: "MAX AP" }), "—");
  assert.equal(label({}), "—");

  const source = readFileSync(new URL("../module/data/item.mjs", import.meta.url), "utf8");
  const prepare = source.slice(source.indexOf("class LyrianAbility"));
  assert.doesNotMatch(prepare.slice(0, prepare.indexOf("class LyrianClass")), /new RegExp/);
});
