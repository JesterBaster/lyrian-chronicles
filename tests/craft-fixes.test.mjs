import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { isCompatibleModTarget } from "../module/rules/mod-installation.mjs";
import { convertOfficialEquipment } from "../module/rules/equipment-import.mjs";
import { normalizeCraftProject } from "../module/rules/crafting.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const content = (prefix) => fs.readdirSync(path.join(ROOT, "content"))
  .filter((name) => name.startsWith(prefix))
  .flatMap((name) => JSON.parse(read(path.join("content", name))));
const ACTOR = read("module/documents/actor.mjs");
const SHEET = read("module/sheets/actor-sheet.mjs");
const TEMPLATE = read("templates/actor/tab-crafting.hbs");
const SCHEMA = read("module/data/actor.mjs");

const recurve = content("mods").find((entry) => entry.name === "Recurve");
const bow = content("weapons").find((entry) => entry.name === "Bow (Two-Handed)");

test("the rulebook's default is five Crafting Dice", () => {
  assert.equal(normalizeCraftProject({}).craftingDice, 5);
  assert.match(SCHEMA, /craftingDice: int\(5, \{ min: 0 \}\)/);
});

test("a renamed Bow still takes Recurve, through its stock name", () => {
  const converted = convertOfficialEquipment(bow);
  assert.equal(converted.flags["lyrian-chronicles"].officialEquipment.sourceName, "Bow (Two-Handed)");
  const renamed = { ...converted, id: "bow", name: "Bob's Bow" };
  assert.equal(isCompatibleModTarget(recurve, renamed), true);
  // Without the stock name on record, the rename alone would refuse it.
  const bare = structuredClone(renamed);
  delete bare.flags["lyrian-chronicles"].officialEquipment.sourceName;
  assert.equal(isCompatibleModTarget(recurve, bare), false);
});

test("the stock name never lets a Mod onto a different item", () => {
  const converted = convertOfficialEquipment(bow);
  const sword = { ...converted, name: "Sword", type: "weapon" };
  sword.flags["lyrian-chronicles"].officialEquipment.sourceName = "Longsword (One-Handed/Two-Handed)";
  assert.equal(isCompatibleModTarget(recurve, sword), false);
});

test("crafts check Mods against the stock name too, both when fitting and when settling", () => {
  assert.match(ACTOR, /_craftModFits\(mod, target, stockName\)/);
  assert.match(ACTOR, /_craftModFits\(mod, outputData, stockName\)/);
});

test("forged items get their schema defaults before Mods are checked", () => {
  assert.match(ACTOR, /if \(data && data\.type !== "equipment"\) return withSchemaDefaults\(data\);/);
  assert.match(ACTOR, /schema\.getInitialValue\(\)/);
});

test("a craft must know its output before the first action spends anything", () => {
  const start = ACTOR.indexOf("async _craftAction(projectIndex, actionKey, manual = {})");
  const body = ACTOR.slice(start, ACTOR.indexOf("\n  async _resolveCraft", start));
  const check = body.indexOf("LYRIAN.Warn.CraftNoOutput");
  assert.ok(check > 0, "no output check");
  assert.ok(check < body.indexOf("planCraftMaterials("), "checked before materials are spent");
});

test("a craft cannot be ended before its first action", () => {
  const start = ACTOR.indexOf("async endCraft(projectIndex)");
  const body = ACTOR.slice(start, ACTOR.indexOf("\n  }", start));
  assert.match(body, /!found\.project\.diceSpent/);
  assert.match(body, /LYRIAN\.Warn\.CraftNotStarted/);
  assert.ok(body.indexOf("CraftNotStarted") < body.indexOf("_resolveCraft"));
});

test("a craft under way keeps its settings", () => {
  // The editor reads only the name and the Mod plan once dice are spent.
  assert.match(SHEET, /if \(\(current\.diceSpent \?\? 0\) > 0\) \{\s*return normalizeCraftProject\(\{\s*\.\.\.current,\s*name:[^}]*mods\s*\}\);/);
  // And the fields that would change it are disabled.
  for (const field of [
    "data-project-skill", "data-project-required", "data-project-dice ", "data-project-dice-bonus",
    "data-project-finish-bonus", "data-material-item", "data-material-quantity",
    "data-project-custom-type", "data-project-custom-name"
  ]) {
    const at = TEMPLATE.indexOf(field);
    assert.ok(at > 0, field);
    assert.match(TEMPLATE.slice(at, at + 400), /\{\{#if project\.fieldsLocked\}\}disabled\{\{\/if\}\}/, field);
  }
});

test("the flush before a crafting action respects who may edit projects", () => {
  const start = SHEET.indexOf("static async #onCraftAction(event, target)");
  const body = SHEET.slice(start, SHEET.indexOf("\n  }", start));
  assert.ok(body.indexOf("this._mayEditProjects()") < body.indexOf("_readCraftingProjects()"));
});

test("every new crafting message exists", () => {
  const lang = JSON.parse(read("lang/en.json"));
  for (const key of ["LYRIAN.Warn.CraftNoOutput", "LYRIAN.Warn.CraftNotStarted",
    "LYRIAN.Hint.CraftLocked", "LYRIAN.Hint.CraftOutOfDice"]) {
    assert.equal(typeof lang[key], "string", key);
  }
});

test("a started craft's output can only be swapped when the old one is gone", () => {
  const start = SHEET.indexOf("async _onDropItem(event, item)");
  const body = SHEET.slice(start, SHEET.indexOf("projects[index].outputUuid = item.uuid;", start));
  assert.match(body, /diceSpent \?\? 0\) > 0/);
  assert.match(body, /this\.#resolvesUuid\(projects\[index\]\.outputUuid\)/);
  assert.match(body, /LYRIAN\.Warn\.CraftOutputLocked/);
  assert.equal(typeof JSON.parse(read("lang/en.json"))["LYRIAN.Warn.CraftOutputLocked"], "string");
});
