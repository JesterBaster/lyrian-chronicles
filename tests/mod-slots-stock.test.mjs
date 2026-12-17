import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  installedModFlag,
  isCompatibleModTarget,
  isCraftingMod,
  modInSlot,
  modSlotsOf,
  modsInstalledOn,
  sharedExclusiveSlot,
  stockModData
} from "../module/rules/mod-installation.mjs";
import { convertOfficialEquipment } from "../module/rules/equipment-import.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const content = (prefix) => fs.readdirSync(path.join(ROOT, "content"))
  .filter((name) => name.startsWith(prefix))
  .flatMap((name) => JSON.parse(fs.readFileSync(path.join(ROOT, "content", name), "utf8")));

const installed = (id, name, targetItemId, slot) => ({
  id,
  name,
  type: "gear",
  flags: { "lyrian-chronicles": { installedMod: { targetItemId, slot } } }
});
const axe = { id: "axe", name: "Axe (One-Handed)", type: "weapon", system: { group: "axe" } };

test("slot text splits into its slots", () => {
  assert.deepEqual(modSlotsOf("A"), ["A"]);
  assert.deepEqual(modSlotsOf("A, Frame"), ["A", "Frame"]);
  assert.deepEqual(modSlotsOf("A/B"), ["A", "B"]);
  assert.deepEqual(modSlotsOf(""), []);
  assert.deepEqual(modSlotsOf(undefined), []);
});

test("A, B and Frame hold one Mod each; C slots never clash", () => {
  assert.equal(sharedExclusiveSlot("A", ["A"]), "A");
  assert.equal(sharedExclusiveSlot("a", ["A"]), "a");
  assert.equal(sharedExclusiveSlot("A", ["B"]), null);
  assert.equal(sharedExclusiveSlot("A, Frame", ["Frame"]), "Frame");
  assert.equal(sharedExclusiveSlot("Frame", ["A, Frame"]), "Frame");
  assert.equal(sharedExclusiveSlot("C", ["C", "C"]), null);
  assert.equal(sharedExclusiveSlot("", ["A"]), null);
});

test("modInSlot finds the Mod already in the slot on that item only", () => {
  const langet = installed("m1", "Reinforced Langet", "axe", "A");
  const other = installed("m2", "Elsewhere", "sword", "B");
  const items = [axe, langet, other];
  const slotA = { system: { modSlot: "A" } };
  const slotB = { system: { modSlot: "B" } };
  assert.deepEqual(modInSlot(slotA, axe, items), { item: langet, slot: "A" });
  assert.equal(modInSlot(slotB, axe, items), null);
  assert.equal(modInSlot(slotA, null, items), null);
});

test("modsInstalledOn lists only that host's Mods", () => {
  const a = installed("m1", "One", "axe", "A");
  const b = installed("m2", "Two", "axe", "B");
  const c = installed("m3", "Three", "sword", "A");
  assert.deepEqual(modsInstalledOn("axe", [axe, a, b, c]), [a, b]);
  assert.deepEqual(modsInstalledOn("nothing", [axe, a]), []);
});

test("every compendium Mod installed on a weapon and returned to stock is a working Mod again", () => {
  const mods = content("mods").filter((entry) => isCraftingMod(entry));
  const weapons = content("weapons").map((entry) => convertOfficialEquipment(entry))
    .map((entry, index) => ({ ...entry, id: `w${index}` }));
  const armor = content("armor-shields").map((entry) => convertOfficialEquipment(entry))
    .map((entry, index) => ({ ...entry, id: `a${index}` }));
  const hosts = [...weapons, ...armor];
  let checked = 0;
  for (const source of mods) {
    const host = hosts.find((candidate) => isCompatibleModTarget(source, candidate));
    if (!host) continue;
    const copy = convertOfficialEquipment(source);
    copy.flags["lyrian-chronicles"].installedMod = installedModFlag(source, host);
    // Without its compendium entry: rebuilt from the install flag.
    const rebuilt = stockModData(copy);
    assert.equal(rebuilt.type, "equipment", source.name);
    assert.ok(isCraftingMod(rebuilt), source.name);
    assert.equal(rebuilt.system.modSlot, source.system.modSlot, source.name);
    assert.equal(rebuilt.system.craftingType, source.system.craftingType, source.name);
    assert.equal(isCompatibleModTarget(rebuilt, host), true, source.name);
    assert.equal(rebuilt.flags["lyrian-chronicles"]?.installedMod, undefined, source.name);
    // With its compendium entry: the entry's own data, cost included.
    const restored = stockModData(copy, source);
    assert.ok(isCraftingMod(restored), source.name);
    assert.equal(restored.system.craftingPoints, source.system.craftingPoints, source.name);
    assert.equal(restored.name, source.name);
    checked += 1;
  }
  assert.ok(checked > 100, `only ${checked} Mods had a compatible host`);
});

test("stockModData keeps a renamed installed Mod's name and reads a Foundry document", () => {
  const copy = {
    name: "My Langet",
    img: "icons/langet.png",
    flags: { "lyrian-chronicles": { installedMod: { slot: "A", craftingType: "Universal Weapon", compatibleTargets: [] } } },
    system: { description: "<p>Text</p>" }
  };
  const doc = { toObject: () => structuredClone(copy), flags: copy.flags };
  const data = stockModData(doc);
  assert.equal(data.name, "My Langet");
  assert.equal(data.img, "icons/langet.png");
  assert.equal(data.system.description, "<p>Text</p>");
  assert.equal(data.system.quantity, 1);
  assert.ok(isCraftingMod(data));
});

test("a Mod keeps its crafting cost through install and return, with or without its entry", () => {
  const source = {
    name: "Homebrew Edge", type: "equipment", uuid: "Actor.x.Item.y",
    system: { category: "Crafting Mods", craftingType: "Universal Weapon", modSlot: "B", craftingPoints: 35 }
  };
  const copy = convertOfficialEquipment(source);
  copy.flags["lyrian-chronicles"].installedMod = installedModFlag(source, axe);
  assert.equal(stockModData(copy).system.craftingPoints, 35);
  // A crafting-fitted Mod stays type equipment and keeps its whole system.
  const fitted = { ...structuredClone(source), flags: { "lyrian-chronicles": { installedMod: { targetItemId: "axe", slot: "B" } } } };
  const back = stockModData(fitted);
  assert.equal(back.system.craftingPoints, 35);
  assert.equal(back.system.modSlot, "B");
  assert.ok(isCraftingMod(back));
});
