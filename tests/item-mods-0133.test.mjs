import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { isCompatibleModTarget } from "../module/rules/mod-installation.mjs";

/**
 * The mods pack is read from the Flo's Madness spreadsheet, but rulebook 0.13.3
 * changed four mods and added two (patch notes: Items). Those six follow the
 * rulebook's item pages and say so in their source, as do the mods whose text,
 * cost or name differed from the official 0.13.3 item pages, and the mods
 * those pages list that the spreadsheet lacked.
 */
const mods = readdirSync(new URL("../content/", import.meta.url))
  .filter((f) => /^mods-\d{2}\.json$/.test(f))
  .flatMap((f) => JSON.parse(readFileSync(new URL(`../content/${f}`, import.meta.url), "utf8")));
const mod = (name) => {
  const found = mods.filter((m) => m.name === name);
  assert.equal(found.length, 1, `${name} should appear once`);
  return found[0];
};
const effect = (name) => mod(name).system.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("Bubble Flow Armor costs more and lets you breathe underwater", () => {
  const { system } = mod("Bubble Flow Armor");
  assert.equal(system.craftingPoints, 80);
  assert.equal(system.polarityUnits, 4000);
  assert.equal(system.polarityType, "Vivinthal");
  assert.match(effect("Bubble Flow Armor"), /hold your breath underwater/);
});

test("Spiked Shield passes on silver and elemental alloys", () => {
  assert.match(effect("Spiked Shield"), /treat your shield as a One-Handed weapon/);
  assert.match(effect("Spiked Shield"), /elemental alloy/);
});

test("Emergency Escape Reel reels you in for 0 RP", () => {
  assert.match(effect("Emergency Escape Reel"), /reel yourself in for 0 RP/);
});

test("the Shepherd's Sling has its two new A mods, and they fit the sling", () => {
  const sling = { type: "weapon", name: "Shepherd's Sling (One-Handed)", system: {}, flags: {} };
  for (const name of ["Heavy Rock", "Rock on Rope"]) {
    const { system } = mod(name);
    assert.equal(system.modSlot, "A");
    assert.equal(system.craftingPoints, 35);
    assert.equal(system.craftingType, "Item-specific");
    assert.ok(isCompatibleModTarget(mod(name), sling), `${name} should install on the sling`);
  }
});

test("rulebook-sourced mods are stamped so worlds pick the change up", () => {
  const changed = mods.filter((m) => m.system.rulebookVersion === "0.13.3");
  const names = changed.map((m) => m.name);
  for (const name of ["Bubble Flow Armor", "Emergency Escape Reel", "Heavy Rock", "Rock on Rope", "Spiked Shield"]) {
    assert.ok(names.includes(name), name);
  }
  assert.equal(changed.length, 71);
  for (const m of changed) {
    const flags = m.flags["lyrian-chronicles"];
    assert.equal(flags.sourceHash, m.system.sourceHash, m.name);
    assert.equal(flags.rulebookVersion, "0.13.3", m.name);
    assert.match(m.system.source, /^The Lyrian Chronicles v0\.13\.3 · /, m.name);
  }
  assert.equal(new Set(mods.map((m) => m._id)).size, mods.length);
});

test("costs and names follow the official 0.13.3 item pages", () => {
  assert.equal(mod("Ionic Field").system.craftingPoints, 25);
  assert.equal(mod("Point Blank").system.craftingPoints, 20);
  const poison = mod("Poison Weapon (Poison Flamellon)");
  assert.equal(poison.system.polarityType, "Poison");
  // Renamed, not replaced: the stable id is kept so installed copies still match.
  assert.match(poison.system.stableId, /poisoned-weapon/);
  assert.ok(!mods.some((m) => m.name === "Poisoned Weapon (Poison Flamellon)"));
  assert.equal(effect("Quick Channel Layer"), "Effect Your maximum mana is increased by 1 while wearing this armor.");
});
