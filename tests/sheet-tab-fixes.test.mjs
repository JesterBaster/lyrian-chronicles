import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { injuryChangeList, injuryPenalties } from "../module/rules/injuries.mjs";
import { armorBurdenForCategoryChange } from "../module/rules/armor.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const SHEET = read("module/sheets/actor-sheet.mjs");
const ACTOR = read("module/documents/actor.mjs");
const MODEL = read("module/data/actor.mjs");
const LANG = JSON.parse(read("lang/en.json"));

const injury = (injuryKey, suppressed = false) => ({ type: "injury", system: { injuryKey, suppressed } });

test("injuries take off what the injury table says", () => {
  assert.deepEqual(
    injuryPenalties([injury("head"), injury("leg"), injury("eye"), injury("muscle"), injury("wound")]),
    { ap: -1, rp: -2, speed: -10, evasion: -2, accuracy: -3 }
  );
  // Leg and Foot both slow you.
  assert.equal(injuryPenalties([injury("leg"), injury("foot")]).speed, -15);
});

test("a suppressed injury, an unknown one and other items change nothing", () => {
  assert.deepEqual(
    injuryPenalties([injury("head", true), injury("nonsense"), { type: "weapon", system: {} }, null]),
    { ap: 0, rp: 0, speed: 0, evasion: 0, accuracy: 0 }
  );
  assert.deepEqual(injuryPenalties(undefined), { ap: 0, rp: 0, speed: 0, evasion: 0, accuracy: 0 });
});

test("injuries reach AP, RP, movement, Evasion and accuracy", () => {
  assert.match(MODEL, /const injury = injuryPenalties\(this\.parent\?\.items\);/);
  assert.match(MODEL, /this\.evasion = 7 \+ agility \+ gear\.evasion \+ this\.defences\.evasionBonus \+ injury\.evasion;/);
  assert.match(MODEL, /gear\.speed \+ injury\.speed\)/);
  assert.match(MODEL, /standard: focus \+ this\.defences\.accuracyBonus \+ injury\.accuracy/);
  // Characters and NPCs both lose the AP and RP.
  assert.equal((MODEL.match(/economy\.ap \+ this\.ap\.bonus \+ \(injury\.ap \?\? 0\)/g) ?? []).length, 2);
});

test("each injury row can say what it does", () => {
  assert.deepEqual(injuryChangeList("head"), [{ key: "ap", value: -1 }]);
  assert.deepEqual(injuryChangeList("laceration"), []);
  for (const key of ["ap", "rp", "speed", "evasion", "accuracy"]) {
    assert.equal(typeof LANG[`LYRIAN.Injury.Change.${key}`], "string", key);
  }
});

test("armour burden follows its category unless it was set by hand", () => {
  // Light (1) to Heavy (3).
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 1 }, { category: "heavy" }), 3);
  assert.equal(armorBurdenForCategoryChange({ category: "heavy", burden: 3 }, { category: "clothing" }), 0);
  // A hand-set burden is kept.
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 5 }, { category: "heavy" }), null);
  // The same update sets burden itself.
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 1 }, { category: "heavy", burden: 2 }), null);
  // No category change.
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 1 }, { guardBonus: 1 }), null);
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 1 }, { category: "light" }), null);
  assert.equal(armorBurdenForCategoryChange({ category: "light", burden: 1 }, { category: "nope" }), null);
});

test("the portrait and item icon open the image picker for editors only", () => {
  for (const file of ["templates/actor/header.hbs", "templates/item/header.hbs"]) {
    assert.match(read(file), /\{\{#if @root\.editable\}\}data-action="editImage" data-edit="img"\{\{\/if\}\}/, file);
  }
});

test("passives have no Use button", () => {
  assert.match(read("templates/actor/tab-abilities.hbs"),
    /\{\{#unless \(eq this\.system\.timing "passive"\)\}\}<button type="button" data-action="useItem">/);
});

test("a character's Clim can't go below zero", () => {
  assert.match(MODEL, /schema\.clim = int\(LYRIAN\.progression\.startingClim, \{ min: 0 \}\);/);
  assert.match(MODEL, /if \(typeof source\?\.clim === "number" && source\.clim < 0\) source\.clim = 0;/);
});

test("inventory and ability rows can be dragged", () => {
  assert.equal((read("templates/actor/tab-inventory.hbs").match(/data-drag-item/g) ?? []).length, 5);
  assert.match(read("templates/actor/tab-abilities.hbs"), /data-drag-item/);
  assert.match(SHEET, /this\.#bindOnce\("\[data-drag-item\]\[data-item-id\]", "dragstart"/);
  assert.match(SHEET, /JSON\.stringify\(item\.toDragData\(\)\)/);
});

test("installing a Mod from a stack spends one", () => {
  assert.match(SHEET, /if \(quantity > 1\) await mod\.update\(\{ "system\.quantity": quantity - 1 \}\);/);
  assert.match(SHEET, /setProperty\(converted, "system\.quantity", 1\)/);
});

test("the Wield button wields a weapon that is equipped but not held", () => {
  assert.match(SHEET, /const equipping = item\.type === "weapon" \? !held : !item\.system\.equipped;/);
});

test("a dropped breakthrough costs its EXP, and a class unlock goes through spendExp", () => {
  const start = SHEET.indexOf('if (owned.type === "breakthrough") {');
  const body = SHEET.slice(start, SHEET.indexOf('if (owned.type !== "race") return result;', start));
  assert.match(body, /LYRIAN\.Progression\.BreakthroughCost/);
  assert.match(body, /skyboundTrialBlocksSpend/);
  assert.match(body, /this\.document\.spendExp\(exp, owned\.name\)/);
  assert.ok(body.indexOf("confirmItemRequirements") < body.indexOf("spendExp"));
  assert.match(SHEET, /exp > 0 \? await this\.document\.spendExp\(exp, owned\.name\) : true/);
  assert.doesNotMatch(SHEET, /"system\.exp\.spent": this\.document\.system\.exp\.spent \+ exp/);
  for (const key of ["BreakthroughCost", "BreakthroughTitle", "BreakthroughPrompt"]) {
    assert.equal(typeof LANG[`LYRIAN.Progression.${key}`], "string", key);
  }
});

test("a subrace description is rendered as rich text", () => {
  const tab = read("templates/actor/tab-progression.hbs");
  assert.doesNotMatch(tab, /\{\{raceSummary\.ancestry\.system\.description\}\}/);
  assert.match(tab, /\{\{\{enrichedAncestry\}\}\}/);
  assert.match(SHEET, /context\.enrichedAncestry = await/);
});

test("a GM can start Running Monster notes on a new monster", () => {
  const bio = read("templates/actor/tab-biography.hbs");
  assert.match(bio, /\{\{#if editable\}\}\s*<h2 class="lyr-heading">\{\{localize "LYRIAN\.UI\.RunningMonster"\}\}<\/h2>\s*\{\{formInput systemFields\.runningMonster/);
});

test("a refused update redraws the sheet so the refused value doesn't stick", () => {
  assert.match(ACTOR, /#refuseUpdate\(\) \{/);
  assert.equal((ACTOR.match(/return this\.#refuseUpdate\(\);/g) ?? []).length, 3);
});

test("the creation wizard opens once per character", () => {
  const wizard = read("module/apps/character-creation.mjs");
  assert.match(wizard, /app instanceof LyrianCharacterCreation && app\.actor === actor && app\.rendered/);
  assert.match(wizard, /id: `lyrian-character-creation-\$\{actor\.id\}`/);
});

test("an item dropped back onto its own sheet is only sorted", () => {
  const start = SHEET.indexOf("async _onDropItem(event, item)");
  const guard = SHEET.indexOf("if (item.parent === this.document) return super._onDropItem(event, item);", start);
  const main = SHEET.indexOf("const result = await super._onDropItem(event, item);", start);
  assert.ok(guard > start && guard < main, "the same-sheet guard runs before the post-drop handling");
  // A stock Mod dropped onto its host still installs: that branch comes first.
  assert.ok(SHEET.indexOf("return this.#installMod(event, item);", start) < guard);
});
