import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";
import { VERSIONS } from "../migrations/migrate.mjs";
import { compareVersions } from "../module/rules/versioning.mjs";
import {
  CHARACTER_FILE_UPGRADES, OLDEST_CHARACTER_FILE, characterExportData, characterImportPlan, completeImportPlan,
  upgradeCharacterFile
} from "../module/rules/character-transfer.mjs";

/**
 * A character exported before a system update has to import after it. The files
 * in fixtures/character-exports were written by those versions' own code, with
 * a race, class, breakthrough, weapon, installed Mod and potion each.
 */
const { LyrianActor, owns, restore } = await harness();
test.after(restore);
const { LyrianCharacter } = await import("../module/data/actor.mjs");
const Models = await import("../module/data/item.mjs");
const MODELS = {
  class: Models.LyrianClass, race: Models.LyrianRace, breakthrough: Models.LyrianBreakthrough,
  ability: Models.LyrianAbility, weapon: Models.LyrianWeapon, armor: Models.LyrianArmor,
  gear: Models.LyrianGear, equipment: Models.LyrianEquipment, character: LyrianCharacter
};
const DIR = "tests/fixtures/character-exports/";
const FILES = readdirSync(DIR).filter((file) => file.endsWith(".json"));
const CURRENT = JSON.parse(readFileSync("system.json", "utf8")).version;

/** A document as Foundry builds one: defaults filled in, bad choices replaced. */
class FakeDocument {
  constructor(data, options) {
    assert.deepEqual(options, { strict: false, fallback: true });
    this.data = data;
  }
  toObject() {
    const { schema } = MODELS[this.data.type];
    const valid = (fields, source) => {
      for (const [key, field] of Object.entries(fields)) {
        if (field.fields) valid(field.fields, source[key]);
        else if (Array.isArray(field.choices) && !field.choices.includes(source[key])) source[key] = field.getInitialValue();
      }
      return source;
    };
    return { _id: null, effects: [], flags: {}, ...this.data, system: valid(schema.fields, schema.sourceFrom(this.data.system)) };
  }
}
const CLASSES = { Actor: FakeDocument, Item: FakeDocument };
const plan = (data) => {
  const result = characterImportPlan(data, {
    targetType: "character", minVersion: OLDEST_CHARACTER_FILE, maxVersion: CURRENT, itemTypes: Object.keys(MODELS)
  });
  assert.equal(result.ok, true, result.error);
  return completeImportPlan(result, CLASSES);
};
const missingFields = (fields, source, path = "") => Object.entries(fields).flatMap(([key, field]) => {
  if (source?.[key] === undefined && field.getInitialValue() !== undefined) return [`${path}${key}`];
  return field.fields ? missingFields(field.fields, source[key], `${path}${key}.`) : [];
});

/** What the sheet's import does to the actor, in its order. */
async function importOnto(actor, ready) {
  actor.source = structuredClone(ready.update.system);
  actor.flags = structuredClone(ready.update.flags);
  await actor.deleteEmbeddedDocuments("Item", actor.items.map((item) => item.id));
  actor.add(ready.items.map(({ _id, ...item }) => ({ ...item, id: _id })));
  actor.prepare();
  await actor.syncProgressionFeatures();
  return actor;
}

test("there is a file from each version worth checking", () => {
  assert.deepEqual(FILES, ["0.6.56.json", "0.6.60.json", "0.6.64.json"]);
});

for (const file of FILES) {
  const data = JSON.parse(readFileSync(DIR + file, "utf8"));

  test(`a character exported by ${file.replace(".json", "")} is given every field this version has`, () => {
    const { plan: ready, replaced } = plan(data);
    assert.deepEqual(replaced, []);
    assert.deepEqual(missingFields(LyrianCharacter.schema.fields, ready.update.system), []);
    for (const item of ready.items) {
      assert.deepEqual(missingFields(MODELS[item.type].schema.fields, item.system), [], item.name);
    }
  });

  test(`a character exported by ${file.replace(".json", "")} arrives whole`, async () => {
    const actor = await importOnto(new LyrianActor({ items: [{ type: "gear", name: "Old rope", system: {} }] }), plan(data).plan);
    assert.equal(actor.system.clim, 1234);
    assert.equal(actor.system.exp.total, 1500);
    assert.equal(actor.system.exp.spent, 650);
    assert.equal(actor.source.stats.power.value, 5);
    assert.equal(actor.source.skills.athletics.rank, 10);
    assert.deepEqual(actor.source.skills.athletics.expertises, [{ name: "Climbing", rank: 4 }]);
    assert.equal(actor.source.crafting.projects[0].name, "New blade");
    assert.equal(owns(actor, "Old rope").length, 0);
    assert.equal(owns(actor, "Fighter")[0].system.abilitiesUnlocked, 4);
    const potion = data.items.at(-1);
    assert.equal(owns(actor, potion.name)[0].system.quantity, 3);

    // Mods and granted abilities name their owner by id.
    const katana = owns(actor, "Katana (One-Handed)")[0];
    const mod = actor.items.find((item) => item.flags["lyrian-chronicles"]?.installedMod);
    assert.equal(mod.flags["lyrian-chronicles"].installedMod.targetItemId, katana.id);
    assert.equal(katana.system.proficient, true);
    assert.deepEqual(actor.items.map((item) => item.name).sort(), data.items.map((item) => item.name).sort(),
      "nothing lost, nothing doubled");

    // And it goes out and comes back in again unchanged.
    const again = characterExportData({
      name: "Old Mira", type: "character", system: actor.source, flags: actor.flags,
      items: actor.items.map((item) => ({ _id: item.id, ...item.toObject() }))
    }, { systemVersion: CURRENT });
    const second = await importOnto(new LyrianActor(), plan(again).plan);
    assert.deepEqual(second.source, actor.source);
    assert.deepEqual(second.items.map((item) => item.id).sort(), actor.items.map((item) => item.id).sort());
  });
}

test("a value this version no longer has is replaced and reported, not fatal", () => {
  const data = JSON.parse(readFileSync(DIR + FILES[0], "utf8"));
  data.items.find((item) => item.type === "weapon").system.group = "laserSword";
  const { plan: ready, replaced } = plan(data);
  assert.deepEqual(replaced, ["Katana (One-Handed): group"]);
  assert.equal(ready.items.length, data.items.length);
  assert.ok(MODELS.weapon.schema.fields.group.choices.includes(ready.items.find((item) => item.type === "weapon").system.group));
});

test("a migration that comes later brings old files forward instead of refusing them", () => {
  const steps = {
    "0.8.0": (data) => { data.system.order.push("0.8.0"); },
    "0.7.0": (data) => { data.system.order.push("0.7.0"); }
  };
  const run = (version) => upgradeCharacterFile({ system: { order: [] } }, version, steps).system.order;
  assert.deepEqual(run("0.6.56"), ["0.7.0", "0.8.0"]);
  assert.deepEqual(run("0.7.0"), ["0.8.0"]);
  assert.deepEqual(run("0.8.0"), []);
});

test("every migration after the oldest readable file says what it does to files", () => {
  const later = VERSIONS.filter((version) => compareVersions(version, OLDEST_CHARACTER_FILE) > 0);
  assert.deepEqual(later.filter((version) => !(version in CHARACTER_FILE_UPGRADES)), [],
    "add it to CHARACTER_FILE_UPGRADES in module/rules/character-transfer.mjs");
});

test("the sheet rebuilds the file's data before it asks or replaces anything", () => {
  const sheet = readFileSync("module/sheets/actor-sheet.mjs", "utf8");
  const handler = sheet.slice(sheet.indexOf("static async #onImportCharacter"));
  const rebuilt = handler.indexOf("completeImportPlan(plan");
  assert.ok(rebuilt > handler.indexOf("characterImportPlan(text"));
  assert.ok(rebuilt < handler.indexOf("DialogV2.confirm"));
});
