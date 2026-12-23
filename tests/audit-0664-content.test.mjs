import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { convertOfficialEquipment, isOfficialWeapon, requiredProficiency } from "../module/rules/equipment-import.mjs";
import { canonicalProficiency } from "../module/rules/proficiencies.mjs";

/** The 0.6.64 audit: compendium entries against the 0.13.3 item pages. */
const pack = (prefix) => readdirSync("content").filter((file) => file.startsWith(`${prefix}-0`))
  .flatMap((file) => JSON.parse(readFileSync(`content/${file}`, "utf8")));
const by = (entries, name) => entries.find((entry) => entry.name === name);

test("materials carry the rulebook's prices and points", () => {
  const materials = pack("materials");
  assert.equal(by(materials, "Escudo — Blacksmithing").system.cost, "11,550 Clim");
  assert.equal(by(materials, "Glacite — Blacksmithing").system.craftingPoints, 10);
  assert.equal(by(materials, "Glacite — Artificing").system.craftingPoints, 10);
  assert.equal(by(materials, "Spidersilk").system.cost, "500 Clim");
  assert.equal(by(materials, "Crystal Core").system.cost, "3,500 Clim");
  assert.match(by(materials, "Perfect Shell").system.description, /cannot have frame mods/);
  assert.match(by(materials, "Supreme Herb Mix").system.description, /\+4 Crafting Dice.*14x/);
  assert.equal(by(materials, "Name"), undefined);
  assert.equal(new Set(materials.map((entry) => entry._id)).size, materials.length);
});

test("the three gathering bags are in the gear pack", () => {
  const gear = pack("gear-kits");
  for (const name of ["Botany Bag", "Food Bag", "Mining Bag"]) assert.equal(by(gear, name).system.cost, "500 Clim");
});

test("relics and artifice weapons are weapons, and attachments are not", () => {
  const weapons = pack("weapons");
  const artifices = pack("artifices");
  const made = (entries, pattern) => convertOfficialEquipment(entries.find((entry) => pattern.test(entry.name)));
  assert.equal(made(weapons, /^Polaris Pair/).system.group, "lightSword");
  assert.equal(made(weapons, /^Timeworn Katana/).system.group, "katana");
  assert.equal(made(weapons, /^Ghostblade/).type, "weapon");
  const cannon = made(artifices, /^Cannon/);
  assert.deepEqual([cannon.system.group, cannon.system.hands], ["cannon", "two"]);
  assert.equal(requiredProficiency(cannon).name, canonicalProficiency("cannons").name);
  const chainsaw = made(artifices, /^Chainsaw/);
  assert.deepEqual([chainsaw.system.group, chainsaw.system.hands], ["chainsaw", "two"]);
  assert.equal(requiredProficiency(chainsaw).name, canonicalProficiency("artifice chainsaws").name);
  assert.equal(made(artifices, /^Refractor Gun/).system.damageType, "arcane");
  assert.equal(isOfficialWeapon(artifices.find((entry) => /^Silencer/.test(entry.name))), false);
});
