import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { spiritCoreFromExp } from "../module/rules/progression.mjs";
import { skillCapViolations } from "../module/rules/skill-caps.mjs";
import {
  artificeCSlots,
  cSlotOverflow,
  cSlotsFromMaterials,
  cSlotsUsedOn,
  isArtificeHost,
  modCSlotCost
} from "../module/rules/mod-installation.mjs";
import { matchingCraftExpertise, normalizeCraftProject } from "../module/rules/crafting.mjs";
import { activationCostOf, isConsumable, parseActivationCost } from "../module/rules/consumables.mjs";
import { convertOfficialEquipment } from "../module/rules/equipment-import.mjs";
import { hasActiveInjury, injuredHandDrop, weaponHands } from "../module/rules/injuries.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const content = (prefix) => fs.readdirSync(path.join(ROOT, "content"))
  .filter((name) => name.startsWith(prefix))
  .flatMap((name) => JSON.parse(read(path.join("content", name))));
const ACTOR = read("module/documents/actor.mjs");
const SHEET = read("module/sheets/actor-sheet.mjs");
const WIZARD = read("module/apps/character-creation.mjs");
const MODEL = read("module/data/actor.mjs");
const LANG = JSON.parse(read("lang/en.json"));
const FLAGS = (extra) => ({ "lyrian-chronicles": extra });

/* ---------- 1. Spirit Core ---------- */

test("Spirit Core is the EXP spent, and ambition EXP is not added on top", () => {
  // "Your spirit core value is equal to your total EXP spent. It starts at 0."
  assert.equal(spiritCoreFromExp(0), 0);
  assert.equal(spiritCoreFromExp(1100), 1100);
  // A Human who spends their extra 100 has spent 100 more, not 200.
  assert.equal(spiritCoreFromExp(100), 100);
  assert.match(MODEL, /this\.spiritCore = spiritCoreFromExp\(this\.exp\.spent, this\.exp\.outsideCore\);/);
  assert.doesNotMatch(MODEL, /this\.exp\.spent \+ this\.ambitionExp/);
  // Ambition EXP is still EXP to spend.
  assert.match(MODEL, /this\.exp\.available = this\.exp\.total \+ this\.ambitionExp - this\.exp\.spent;/);
});

test("the character-creation breakthrough budget is kept out of Spirit Core", () => {
  // "This EXP is not added to your spirit core."
  assert.equal(spiritCoreFromExp(1300, 300), 1000);
  assert.equal(spiritCoreFromExp(100, 300), 0);
  assert.match(MODEL, /outsideCore: int\(0, \{ min: 0 \}\)/);
  // The skill cap reads the same Spirit Core.
  const changes = { system: { exp: { spent: 5200, outsideCore: 300 }, skills: { athletics: { rank: 18, expertises: [] } } } };
  assert.ok(skillCapViolations({ exp: { spent: 0 }, skills: {} }, changes).length > 0, "4,900 Spirit Core is under 5,000");
});

test("the wizard records the breakthrough budget and drops what was not spent", () => {
  // "any exp not spent during this time is removed after the character creation process."
  assert.match(WIZARD, /const fromBreakthroughBudget = Math\.min\(pickedFromBudget, breakthroughBudget\);/);
  assert.match(WIZARD, /const expBase = context\.expBudget - context\.classExpLost \+ fromBreakthroughBudget;/);
  assert.match(WIZARD, /"system\.exp\.total": expBase \+ earnedSince,/);
  assert.match(WIZARD, /"system\.exp\.outsideCore": fromBreakthroughBudget/);
  for (const key of ["LYRIAN.UI.ExpOutsideCore", "LYRIAN.Hint.ExpOutsideCore"]) assert.ok(LANG[key], key);
});

/* ---------- 2. Artifice C slots ---------- */

const artifice = (id, slots) => ({
  id, type: "gear", name: "Return Stone",
  flags: FLAGS({ officialEquipment: { category: "Artifice" }, ...(slots === undefined ? {} : { artificeSlots: slots }) })
});
const installed = (host, slot, description = "") => ({
  type: "gear", system: { description },
  flags: FLAGS({ installedMod: { targetItemId: host, slot } })
});

test("an artifice has one C slot unless its parts gave it more", () => {
  assert.equal(isArtificeHost(artifice("a")), true);
  assert.equal(isArtificeHost({ type: "weapon", flags: {} }), false);
  assert.equal(artificeCSlots(artifice("a")), 1);
  assert.equal(artificeCSlots(artifice("a", 3)), 3);
  assert.equal(artificeCSlots(artifice("a", 0)), 0);
});

test("a C mod fills one slot and some Mods fill more", () => {
  assert.equal(modCSlotCost({ system: { modSlot: "C" } }), 1);
  assert.equal(modCSlotCost({ system: { modSlot: "A" } }), 0);
  const reusable = content("mods").find((entry) => entry.name === "Re-usable");
  const reusablePlus = content("mods").find((entry) => entry.name === "Re-usable+");
  assert.equal(modCSlotCost(reusable), 2);
  assert.equal(modCSlotCost(reusablePlus), 3);
});

test("an artifice refuses a Mod it has no C slots left for", () => {
  const items = [artifice("a"), installed("a", "C")];
  assert.equal(cSlotsUsedOn("a", items), 1);
  assert.deepEqual(cSlotOverflow({ system: { modSlot: "C" } }, { used: 1, capacity: 1 }),
    { needed: 1, used: 1, capacity: 1 });
  assert.equal(cSlotOverflow({ system: { modSlot: "C" } }, { used: 1, capacity: 2 }), null);
  assert.equal(cSlotOverflow({ system: { modSlot: "A" } }, { used: 5, capacity: 1 }), null);
  assert.match(SHEET, /if \(isArtificeHost\(target\)\) \{\s*const full = cSlotOverflow\(mod,/);
  assert.match(ACTOR, /capacity: project\.artificeSlots \|\| artificeCSlots\(target\)/);
});

test("a craft's artifice parts set its C slots (Iron 1 … Escudo 5)", () => {
  const parts = content("materials").filter((entry) => / Artifice Parts$/.test(entry.name));
  const byName = Object.fromEntries(parts.map((entry) => [entry.name, cSlotsFromMaterials([entry])]));
  assert.equal(byName["Iron Artifice Parts"], 1);
  assert.equal(byName["Tamahagane Artifice Parts"], 2);
  assert.equal(byName["Mithril Artifice Parts"], 3);
  assert.equal(byName["Orichalcum Artifice Parts"], 4);
  assert.equal(byName["Escudo Artifice Parts"], 5);
  assert.equal(cSlotsFromMaterials(parts), 5);
  assert.equal(cSlotsFromMaterials([{ system: { description: "Pine" } }]), 0);
  assert.equal(normalizeCraftProject({ artificeSlots: "3" }).artificeSlots, 3);
  assert.match(MODEL, /artificeSlots: int\(0, \{ min: 0 \}\)/);
  assert.match(ACTOR, /setProperty\(outputData, "flags\.lyrian-chronicles\.artificeSlots", project\.artificeSlots\)/);
});

/* ---------- 3. Crafting ---------- */

test("only the expertise for what is being made applies to a craft", () => {
  const expertises = [
    { name: "Axes", total: 20 }, { name: "Longsword", total: 15 },
    { name: "Bows", total: 12 }, { name: "Light Armor", total: 9 }
  ];
  // The rulebook's own example: Blacksmithing 5 and Longsword 10 crafting a longsword.
  assert.equal(matchingCraftExpertise(expertises, ["Longsword (One-Handed/Two-Handed)"])?.name, "Longsword");
  assert.equal(matchingCraftExpertise(expertises, ["Bow (Two-Handed)"])?.name, "Bows");
  assert.equal(matchingCraftExpertise(expertises, ["Armor (Light)"])?.name, "Light Armor");
  // The higher Axes expertise does nothing for a crossbow.
  assert.equal(matchingCraftExpertise(expertises, ["Crossbow (Two-Handed)"]), null);
  assert.equal(matchingCraftExpertise(expertises, []), null);
  assert.doesNotMatch(ACTOR, /useBest: true/);
  assert.match(ACTOR, /matchingCraftExpertise\(skill\?\.expertises, await this\._craftOutputWords\(project\)\)/);
});

test("a player who can't set up projects is told so when dropping an output", () => {
  assert.match(SHEET, /if \(!this\._mayEditProjects\(\)\) \{\s*ui\.notifications\.warn\(game\.i18n\.localize\("LYRIAN\.Warn\.CraftProjectsGmOnly"\)\);/);
  assert.ok(LANG["LYRIAN.Warn.CraftProjectsGmOnly"]);
});

/* ---------- 4. Consumables ---------- */

test("consumables read their listed activation cost", () => {
  assert.deepEqual(parseActivationCost("1 AP"), { ap: 1, mana: 0 });
  assert.deepEqual(parseActivationCost("0 AP, 2 Mana"), { ap: 0, mana: 2 });
  assert.deepEqual(parseActivationCost("1 AP, 3 Mana"), { ap: 1, mana: 3 });
  assert.deepEqual(parseActivationCost("1"), { ap: 1, mana: 0 });
  assert.deepEqual(parseActivationCost("-"), { ap: 0, mana: 0 });
});

test("a dropped potion is a consumable that keeps its cost", () => {
  const potion = content("consumables").find((entry) => entry.system.subType === "Potion");
  const owned = convertOfficialEquipment(potion);
  assert.equal(owned.type, "gear");
  assert.equal(isConsumable(owned), true);
  assert.equal(activationCostOf(owned), potion.system.activationCost);
  const kit = content("gear-kits").find((entry) => entry.system.subType === "Kit");
  assert.equal(isConsumable(convertOfficialEquipment(kit)), false);
});

test("Use pays the cost, posts the item and uses one up; gear has quantity buttons", () => {
  const start = ACTOR.indexOf("async _useConsumable(itemId)");
  const body = ACTOR.slice(start, ACTOR.indexOf("\n  }\n", start));
  assert.match(body, /this\.spendResources\(\{ ap: cost\.ap, mana: cost\.mana \}\)/);
  assert.ok(body.indexOf("spendResources") < body.indexOf("postToChat"));
  assert.match(body, /"system\.quantity": left/);
  const inventory = read("templates/actor/tab-inventory.hbs");
  assert.match(inventory, /data-action="useConsumable"/);
  assert.match(inventory, /data-action="adjustQuantity" data-delta="-1"/);
  assert.match(inventory, /data-action="adjustQuantity" data-delta="1"/);
  assert.match(SHEET, /useConsumable: LyrianActorSheet\.#onUseConsumable/);
  assert.match(SHEET, /adjustQuantity: LyrianActorSheet\.#onAdjustQuantity/);
});

/* ---------- 5. Injuries ---------- */

const injury = (injuryKey, suppressed = false) => ({ type: "injury", system: { injuryKey, suppressed } });

test("a broken hand drops the weapon held in it", () => {
  const sword = { id: "s", system: { hands: "one" } };
  const dagger = { id: "d", system: { hands: "one" } };
  const greatsword = { id: "g", system: { hands: "two" } };
  const dual = { mainHand: sword, offHand: dagger };
  assert.deepEqual(weaponHands(sword, dual), { main: true, off: false });
  assert.deepEqual(weaponHands(greatsword, { mainHand: greatsword }), { main: true, off: true });
  assert.equal(injuredHandDrop(sword, dual, [injury("mainHand")]), "mainHand");
  assert.equal(injuredHandDrop(dagger, dual, [injury("mainHand")]), "");
  assert.equal(injuredHandDrop(dagger, dual, [injury("offHand")]), "offHand");
  assert.equal(injuredHandDrop(greatsword, { mainHand: greatsword }, [injury("offHand")]), "offHand");
  assert.equal(injuredHandDrop(sword, dual, [injury("mainHand", true)]), "");
  assert.match(read("module/documents/item.mjs"), /if \(action\.value\) await actor\._dropFromInjuredHand\?\.\(this\);/);
  assert.match(ACTOR, /if \(action\.value && weapon\) await this\._dropFromInjuredHand\(weapon\);/);
});

test("Wound adds 1 damage and Laceration bites when the last AP is spent", () => {
  assert.equal(hasActiveInjury([injury("wound")], "wound"), true);
  assert.equal(hasActiveInjury([injury("wound", true)], "wound"), false);
  assert.match(ACTOR, /const wounded = final > 0 && hasActiveInjury\(this\.items, "wound"\);\s*if \(wounded\) final \+= 1;/);
  assert.match(ACTOR, /hasActiveInjury\(this\.items, "laceration"\)\) \{\s*await this\._lacerationDamage\(\);/);
  assert.match(ACTOR, /await this\.applyDamage\(roll\.total, \{ trueDamage: true \}\);/);
});

test("every injury effect has a reminder or a number on its row", () => {
  for (const key of ["mainHand", "offHand", "spiritCircuit", "wound", "eye", "laceration"]) {
    assert.ok(LANG[`LYRIAN.Injury.Note.${key}`], key);
  }
  for (const key of ["LYRIAN.Injury.LacerationTriggered", "LYRIAN.Injury.Dropped.mainHand", "LYRIAN.Injury.Dropped.offHand"]) {
    assert.ok(LANG[key], key);
  }
});

test("plural expertise names match their item however the plural is formed", () => {
  const axes = [{ name: "Axes", total: 5 }];
  assert.equal(matchingCraftExpertise(axes, ["Axe (One-Handed)"])?.name, "Axes");
  assert.equal(matchingCraftExpertise([{ name: "Pickaxes", total: 5 }], ["Pickaxe (Two-Handed)"])?.name, "Pickaxes");
  assert.equal(matchingCraftExpertise([{ name: "Staves", total: 5 }], ["Staff"])?.name, "Staves");
  assert.equal(matchingCraftExpertise([{ name: "Glass", total: 5 }], ["Bow"]), null);
});

test("the wizard counts only its own breakthrough picks as the creation budget", () => {
  assert.match(WIZARD, /const pickedFromBudget = \[\s+\.\.\.breakthroughDocs\.flatMap[^;]+hybridBreakthroughDoc/);
  assert.match(WIZARD, /const fromBreakthroughBudget = Math\.min\(pickedFromBudget, breakthroughBudget\);/);
});

test("changing the creation budget alone is checked against the caps", async () => {
  const { skyboundTrialViolation } = await import("../module/rules/skybound-trial.mjs");
  const held = { exp: { spent: 10200, outsideCore: 300 }, spiritCore: 9900, skyboundTrial: false };
  assert.ok(skyboundTrialViolation(held, { "system.exp.outsideCore": 0 }), "lowering it lifts Spirit Core past 9999");
  assert.equal(skyboundTrialViolation(held, { "system.exp.outsideCore": 300 }), null);
  const capped = { exp: { spent: 5100, outsideCore: 0 }, spiritCore: 5100, skills: { athletics: { rank: 18, expertises: [] } } };
  assert.ok(skillCapViolations(capped, { system: { exp: { outsideCore: 300 } } }).length > 0,
    "raising it lowers the cap, which needs the GM's say-so");
});
