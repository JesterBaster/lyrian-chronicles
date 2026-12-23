import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { skillCapViolations } from "../module/rules/skill-caps.mjs";
import { equippedWeaponSlots, weaponsDisplacedBy } from "../module/rules/weapon-slots.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const ACTOR = read("module/documents/actor.mjs");
const ITEM = read("module/documents/item.mjs");
const SHEET = read("module/sheets/actor-sheet.mjs");
const WIZARD = read("module/apps/character-creation.mjs");
const INVENTORY = read("templates/actor/tab-inventory.hbs");
const CRAFTING = read("templates/actor/tab-crafting.hbs");
const PROGRESSION = read("templates/actor/tab-progression.hbs");
const LANG = JSON.parse(read("lang/en.json"));

const weapon = (id, { hands = "one", offHand = false } = {}) => ({
  id, name: id, type: "weapon",
  system: { hands, offHand, equipped: true, group: "sword", proficient: true, isUnarmed: false }
});

/* ---------- Skill caps ---------- */

test("an expertise the GM left over the cap doesn't block editing the others", () => {
  // Spirit Core 0: cap 15. Climbing at 18 was a GM override.
  const system = {
    exp: { spent: 0 }, spiritCore: 0,
    skills: { athletics: { rank: 5, expertises: [{ name: "Climbing", rank: 18 }] } }
  };
  const add = { system: { skills: { athletics: { expertises: [
    { name: "Climbing", rank: 18 }, { name: "", rank: 0 }
  ] } } } };
  assert.deepEqual(skillCapViolations(system, add), []);
  const rename = { system: { skills: { athletics: { expertises: [{ name: "Scaling", rank: 18 }] } } } };
  assert.deepEqual(skillCapViolations(system, rename), []);
  // Raising it further, or a second one over the cap, is still refused.
  const raise = { system: { skills: { athletics: { expertises: [{ name: "Climbing", rank: 19 }] } } } };
  assert.equal(skillCapViolations(system, raise).length, 1);
  const second = { system: { skills: { athletics: { expertises: [
    { name: "Climbing", rank: 18 }, { name: "Swimming", rank: 18 }
  ] } } } };
  assert.equal(skillCapViolations(system, second).length, 1);
});

/* ---------- Hands ---------- */

test("a weapon marked Off Hand goes to the off hand", () => {
  const slots = equippedWeaponSlots([weapon("dagger", { offHand: true }), weapon("shortsword")]);
  assert.equal(slots.mainHand.id, "shortsword");
  assert.equal(slots.offHand.id, "dagger");
});

test("a Two-Handed weapon can't be held with a shield", () => {
  const slots = equippedWeaponSlots([weapon("greatsword", { hands: "two" })], { shieldEquipped: true });
  assert.equal(slots.mainHand, null);
  assert.deepEqual(slots.conflicts.map((item) => item.id), ["greatsword"]);
  // Equipping a shield puts the Two-Handed weapon away, and the reverse
  // puts the shield away.
  assert.match(SHEET, /other\.system\.hands === "two"/);
  assert.match(SHEET, /item\.system\.hands === "two" && shield/);
  assert.deepEqual(weaponsDisplacedBy(weapon("sword"), [weapon("greatsword", { hands: "two" })]).map((w) => w.id), ["greatsword"]);
});

test("the inventory wield button follows what is held", () => {
  assert.match(SHEET, /context\.weaponHeld = Object\.fromEntries/);
  assert.match(INVENTORY, /\{\{#if \(lookup @root\.weaponHeld item\.id\)\}\}fa-hand-fist/);
});

test("an ability that strikes with the weapon drops it from a broken hand", () => {
  assert.match(ITEM, /return \{ attackRoll, damageRoll, isCrit, message, weapon: weaponContext\.weapon \};/);
  assert.match(ITEM, /if \(weapon\) await actor\._dropFromInjuredHand\?\.\(weapon\);/);
});

/* ---------- Sheet handlers ---------- */

test("opening a folded section removes it from the saved state", () => {
  assert.match(SHEET, /\{ \[`\$\{path\}\.-=\$\{key\}`\]: null \}/);
});

test("one class level change and one delete at a time", () => {
  assert.match(SHEET, /if \(this\.#adjustingClass\.has\(item\.id\)\) return;/);
  assert.match(SHEET, /if \(!confirmed \|\| item\.system\.abilitiesUnlocked !== before\) return;/);
  assert.match(SHEET, /if \(this\.#deleting\.has\(item\.id\)\) return;/);
});

test("hybrid races choose their subrace from the family the alert names", () => {
  assert.match(SHEET, /const family = expectedAncestryFamily\(primary\);/);
  assert.match(SHEET, /entry\.system\?\.primaryRace === family\)/);
});

test("players can't add a blank class or breakthrough", () => {
  assert.match(SHEET, /\["class", "breakthrough"\]\.includes\(type\) && !game\.user\.isGM/);
  assert.match(PROGRESSION, /\{\{#if isGM\}\}<button type="button" data-action="createItem" data-type="class">/);
  assert.match(PROGRESSION, /\{\{#if isGM\}\}<button type="button" data-action="createItem" data-type="breakthrough">/);
});

test("deleting says when EXP isn't refunded or a fitted Mod is destroyed", () => {
  assert.match(SHEET, /LYRIAN\.Progression\.DeleteNoRefund/);
  assert.match(SHEET, /LYRIAN\.Mod\.DeleteInstalled/);
});

test("quantity buttons are queued and expertise buttons read the screen", () => {
  assert.match(SHEET, /await queueDocumentWrite\(this\.document, async \(\) => \{\n\s+if \(!this\.document\.items\.has\(item\.id\)\) return;/);
  assert.match(SHEET, /\[path\]: \[\.\.\.this\.#readExpertises\(group, skill\), \{ name: "", rank: 0 \}\]/);
});

test("a refused proficiency choice puts the field back", () => {
  assert.match(SHEET, /const refuse = \(message\) => \{\n\s+input\.value = previous;/);
});

test("attacks use the sheet's Dodge and the monster warning names the attack", () => {
  assert.match(ACTOR, /dodgeEvasion: \(Number\(this\.system\.dodgeEvasion\) \|\| 0\) \+ \(evasion - \(Number\(this\.system\.evasion\) \|\| 0\)\)/);
  assert.match(ACTOR, /attackType === "heavy" \? "LYRIAN\.Attack\.Heavy" : "LYRIAN\.Attack\.Light"/);
});

/* ---------- Wizard ---------- */

test("a rebuilt character keeps earned EXP and the wizard stops if refused", () => {
  assert.match(WIZARD, /"flags\.lyrian-chronicles\.characterCreation\.expBase": expBase/);
  // The total is no longer written apart from the spent EXP.
  assert.doesNotMatch(WIZARD, /update\["system\.exp\.total"\]/);
  assert.equal((WIZARD.match(/LYRIAN\.Creation\.NotApplied/g) ?? []).length, 2);
});

/* ---------- Crafting ---------- */

test("crafting fixes", () => {
  // Only equipment can be dropped as the output.
  assert.match(SHEET, /\["weapon", "armor", "gear", "equipment"\]\.includes\(item\.type\)/);
  // One craft action at a time.
  assert.match(SHEET, /if \(this\.#crafting\) return;/);
  // A successful Standard Finish whose output was lost can still be ended.
  assert.match(SHEET, /awaitingEnd: status\.finished && status\.succeeds && !project\.completed/);
  assert.match(CRAFTING, /\{\{#if project\.awaitingEnd\}\}/);
  // The custom name doesn't pick the expertise.
  assert.doesNotMatch(ACTOR, /project\.outputName, project\.customName/);
  // Only paid material lines give C slots.
  assert.match(ACTOR, /\.filter\(\(line\) => Number\(line\.quantity\) > 0\)/);
  // A failed craft frees its Mods.
  assert.match(ACTOR, /installedMods: status\.succeeds \? project\.installedMods : \[\]/);
});

test("new keys exist", () => {
  for (const key of [
    "LYRIAN.Creation.NotApplied", "LYRIAN.Warn.BlankProgressionGmOnly",
    "LYRIAN.Progression.DeleteNoRefund", "LYRIAN.Mod.DeleteInstalled", "LYRIAN.Warn.CraftOutputType"
  ]) assert.ok(LANG[key], key);
});

/* ---------- Review fixes ---------- */

test("a newly equipped Off Hand weapon still replaces what it displaces", () => {
  const displaced = weaponsDisplacedBy(weapon("dagger", { offHand: true }), [weapon("greatsword", { hands: "two" })]);
  assert.deepEqual(displaced.map((w) => w.id), ["greatsword"]);
  const pair = weaponsDisplacedBy(weapon("dagger", { offHand: true }), [weapon("a"), weapon("b")]);
  assert.equal(pair.length, 1);
});

test("the wizard doesn't read an unchanged update as refused, and replaces its skill record", () => {
  assert.match(WIZARD, /if \(!\(await actor\.update\(update, \{ diff: false, [^}]+\}\)\)\) \{/);
  assert.match(WIZARD, /"flags\.lyrian-chronicles\.characterCreation\.expBase": expBase\n\s+\}, \{ diff: false \}\);/);
  assert.match(WIZARD, /update\["flags\.lyrian-chronicles\.characterCreation\.skills"\] = Object\.entries\(s\.skillSpend\)/);
});

test("a completed craft frees its Mod stack and takes no new output", () => {
  assert.match(ACTOR, /&& !other\.completed\n\s+&& \(other\.installedMods/);
  assert.match(SHEET, /if \(project\.completed\) return;\n\s+for \(const mod of project\.installedMods/);
  assert.match(SHEET, /if \(projects\[index\]\.completed\) \{\n\s+ui\.notifications\.warn\(game\.i18n\.localize\("LYRIAN\.Warn\.CraftOutputLocked"\)\);/);
});

test("the subrace button prepares a hybrid's subrace like the creator", () => {
  assert.match(SHEET, /prepareHybridAncestryData\(data, \{ type: hybrid\.type, primaryRace, faerieFlashLink \}\)/);
  assert.match(SHEET, /await primary\.setFlag\("lyrian-chronicles", "hybridRace", \{ \.\.\.hybrid, ancestry: source\.name \}\);/);
});
