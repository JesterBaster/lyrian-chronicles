import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

/**
 * Installed Mods that are always on and purely numeric are applied by the
 * system; everything else is repeated on the attack and defence cards. Each
 * automated Mod is pinned here against its real pack entry.
 */
// Just enough Foundry for the data models to load; only plain methods run.
const field = class {};
globalThis.foundry ??= {
  abstract: { TypeDataModel: class {} },
  data: { fields: new Proxy({}, { get: () => field }) },
  utils: {}
};

const {
  MOD_EFFECTS,
  applyArmorMods,
  heavyDiceWithMods,
  modEffectKey,
  modEffectSummary,
  modFullyAutomated,
  modReminders,
  wearerModTotals,
  weaponModProfile
} = await import("../module/rules/mod-effects.mjs");
const { armorValues, equippedArmorContribution } = await import("../module/rules/armor.mjs");
const { LyrianWeapon } = await import("../module/data/item.mjs");
const { LyrianActorBase } = await import("../module/data/actor.mjs");
const { bonusFieldRows } = await import("../module/rules/bonus-fields.mjs");

const PACK = readdirSync("content")
  .filter((file) => /^mods-\d{2}\.json$/.test(file))
  .flatMap((file) => JSON.parse(readFileSync(`content/${file}`, "utf8")));

/** A real pack Mod, installed on `hostId` the way the sheet installs it. */
function installed(name, hostId, id = `mod-${hostId}-${name}`) {
  const entry = PACK.find((mod) => mod.name === name)
    ?? PACK.find((mod) => mod.name.startsWith(`${name} — `))
    ?? PACK.find((mod) => mod.name.startsWith(name));
  assert.ok(entry, `${name} is in the Mods pack`);
  return {
    id,
    type: "gear",
    name: entry.name,
    system: { ...entry.system, totalBurden: 0 },
    flags: { "lyrian-chronicles": { installedMod: { targetItemId: hostId, stableId: entry.system.stableId } } }
  };
}

const armor = (id, category, extra = {}) => ({
  id, type: "armor", name: id,
  system: { category, equipped: true, proficient: true, guardBonus: 0, blockBonus: 0, burden: 1, ...extra }
});
const weapon = (id, extra = {}) => ({
  id, type: "weapon", name: id,
  system: { group: "longsword", hands: "one", equipped: true, proficient: true, burden: 1, ...extra }
});

/* The table ---------------------------------------------------------------- */

test("every pack Mod has a key, and every listed effect names a real Mod", () => {
  const keys = new Set(PACK.map(modEffectKey));
  for (const mod of PACK) {
    assert.match(modEffectKey(mod), /^[a-z0-9][a-z0-9-]*$/, `${mod.name} keys as ${modEffectKey(mod)}`);
  }
  for (const key of Object.keys(MOD_EFFECTS)) {
    assert.ok(keys.has(key), `${key} matches no Mod in the pack`);
  }
});

test("a hand-made copy without a stable id still finds its effect by name", () => {
  assert.equal(modEffectKey({ name: "Rock Plates", system: {} }), "rock-plates");
  assert.equal(modEffectKey({ name: "Flat Pommel — Saboteur Thread Daggers (One-Handed)", system: {} }), "flat-pommel");
});

test("the automated Mods are exactly the always-on numeric ones", () => {
  const automated = PACK.filter((mod) => MOD_EFFECTS[modEffectKey(mod)]).map((mod) => mod.name.split(" — ")[0]);
  assert.equal(new Set(automated).size, Object.keys(MOD_EFFECTS).length);
  // Conditional text stays manual.
  for (const name of ["Snipe", "Sori Curve", "Turbulent Air Layer", "Shadow Buoyancy", "Anti-Terror Field", "Black Gauntlets"]) {
    assert.equal(modFullyAutomated(installed(name, "x")), false, `${name} is not automated`);
  }
});

/* Armour ------------------------------------------------------------------- */

test("Frame Mods shrink the armour's penalties, never past zero", () => {
  const heavy = armorValues({ category: "heavy" });
  const barrier = applyArmorMods(heavy, [installed("Barrier", "a")]);
  assert.deepEqual([barrier.guard, barrier.initiative, barrier.evasion, barrier.blockValue], [0, -1, -2, 12]);

  const light = armorValues({ category: "light" });
  const onLight = applyArmorMods(light, [installed("Barrier", "a")]);
  assert.deepEqual([onLight.initiative, onLight.evasion], [0, 0]);

  const fire = applyArmorMods(armorValues({ category: "medium" }), [installed("Fire Armor", "a")]);
  assert.deepEqual([fire.guard, fire.initiative, fire.evasion], [2, -1, -2]);

  const coating = applyArmorMods(heavy, [installed("Protective Coating", "a")]);
  assert.deepEqual([coating.guard, coating.blockValue], [3, 0]);
});

test("Agile Weave and Berserker Armor remove the penalties they name", () => {
  const agile = applyArmorMods(armorValues({ category: "light" }), [installed("Agile Weave", "a")]);
  assert.deepEqual([agile.guard, agile.blockValue, agile.initiative, agile.evasion], [0, 0, 0, 0]);

  const berserker = applyArmorMods(armorValues({ category: "medium" }), [installed("Berserker Armor", "a")]);
  assert.deepEqual([berserker.evasion, berserker.initiative], [0, -2]);
});

test("non-proficiency still costs its penalty on top of a Frame Mod", () => {
  const values = equippedArmorContribution({ category: "light", proficient: false }, [installed("Agile Weave", "a")]);
  assert.equal(values.evasion, -1);
});

/* Wearer ------------------------------------------------------------------- */

test("an armour Mod applies only while that armour is worn", () => {
  const items = [armor("plate", "heavy"), installed("Rock Plates", "plate")];
  assert.equal(wearerModTotals({ items, activeHostIds: new Set(["plate"]) }).totals.block, 8);
  assert.equal(wearerModTotals({ items, activeHostIds: new Set() }).totals.block, 0);
});

test("resource Mods change max mana and RP", () => {
  const robes = [armor("robe", "clothing"), installed("Mage Robes", "robe")];
  const totals = wearerModTotals({ items: robes, activeHostIds: new Set(["robe"]) }).totals;
  assert.deepEqual([totals.mana, totals.guard, totals.block], [1, -1, -2]);

  const weave = [armor("coat", "medium"), installed("Manaweave", "coat")];
  assert.equal(wearerModTotals({ items: weave, activeHostIds: new Set(["coat"]) }).totals.mana, -3);

  const berserk = [armor("mail", "heavy"), installed("Berserker Armor II", "mail")];
  assert.equal(wearerModTotals({ items: berserk, activeHostIds: new Set(["mail"]) }).totals.rp, -3);
});

test("Quick Channel Layer adds mana; Beacon Armor no longer lowers Guard", () => {
  const layer = [armor("vest", "light"), installed("Quick Channel Layer", "vest")];
  assert.equal(wearerModTotals({ items: layer, activeHostIds: new Set(["vest"]) }).totals.mana, 1);

  // The 0.13.3 Beacon Armor text has no Guard penalty, so nothing is applied.
  const beacon = [armor("plate", "heavy"), installed("Beacon Armor", "plate")];
  assert.equal(modFullyAutomated(beacon[1]), false);
  assert.equal(wearerModTotals({ items: beacon, activeHostIds: new Set(["plate"]) }).totals.guard ?? 0, 0);
});

test("Fog Plates raise Dodge alone; Agile Weave's Evasion does not reach Dodge", () => {
  const fog = wearerModTotals({ items: [armor("a", "light"), installed("Fog Plates", "a")], activeHostIds: new Set(["a"]) }).totals;
  assert.deepEqual([fog.dodge, fog.evasion], [4, 0]);
  const agile = wearerModTotals({ items: [armor("a", "light"), installed("Agile Weave", "a")], activeHostIds: new Set(["a"]) }).totals;
  assert.deepEqual([agile.evasion, agile.dodge], [1, -1]);
});

test("weapon Mods add defences only while held; burden follows the item", () => {
  const items = [weapon("messer"), installed("Lange Messer", "messer")];
  const stowed = wearerModTotals({ items, activeHostIds: new Set() }).totals;
  assert.deepEqual([stowed.guard, stowed.burden], [0, 1]);
  const held = wearerModTotals({ items, activeHostIds: new Set(["messer"]) }).totals;
  assert.deepEqual([held.guard, held.burden], [1, 1]);

  const lugs = wearerModTotals({ items: [weapon("pole"), installed("Winged Lugs", "pole")], activeHostIds: new Set(["pole"]) }).totals;
  assert.deepEqual([lugs.guard, lugs.block, lugs.evasion], [1, 2, -1]);

  const pike = wearerModTotals({ items: [weapon("pike"), installed("Fullpike", "pike")], activeHostIds: new Set() }).totals;
  assert.equal(pike.rp, -1, "\"having this item in your burden\" applies stowed too");
});

test("conditions the system can see are checked", () => {
  const gauntlets = [weapon("g"), installed("Brown Gauntlets", "g")];
  assert.equal(wearerModTotals({ items: gauntlets, activeHostIds: new Set(["g"]) }).totals.block, 4);
  assert.equal(wearerModTotals({ items: gauntlets, activeHostIds: new Set(["g"]), shieldEquipped: true }).totals.block, 0);

  const quillons = [weapon("s"), installed("Extended Quillons", "s")];
  assert.equal(wearerModTotals({ items: quillons, activeHostIds: new Set(["s"]) }).totals.guard, 0);
  assert.equal(wearerModTotals({ items: quillons, activeHostIds: new Set(["s"]), outOfRp: true }).totals.guard, 1);
});

test("a Mod whose host was deleted applies nothing", () => {
  const items = [installed("Rock Plates", "gone")];
  assert.equal(wearerModTotals({ items, activeHostIds: new Set(["gone"]) }).totals.block, 0);
});

/* Attacks ------------------------------------------------------------------ */

test("damage dice Mods", () => {
  const mass = weaponModProfile([installed("Unreasonable Mass", "w")], { attackType: "heavy" });
  assert.equal(heavyDiceWithMods("5d6", mass), "6d6");
  assert.equal(mass.accuracy, -1);
  assert.equal(weaponModProfile([installed("Unreasonable Mass", "w")], { attackType: "light" }).accuracy, -1,
    "-1 accuracy on all attacks");

  const punches = weaponModProfile([installed("Heavy punches", "w")], { attackType: "heavy" });
  assert.equal(heavyDiceWithMods("4d6", punches), "5d6");

  const pommel = [installed("Flat Pommel", "w")];
  assert.equal(heavyDiceWithMods("4d6", weaponModProfile(pommel, { attackType: "heavy", otherHandFree: true })), "5d6");
  assert.equal(heavyDiceWithMods("4d6", weaponModProfile(pommel, { attackType: "heavy", otherHandFree: false })), "4d6");
  assert.equal(heavyDiceWithMods("4d6", weaponModProfile(pommel, { attackType: "heavy", otherHandFree: true, ranged: true })), "4d6");
});

test("accuracy Mods respect attack type and basic-only wording", () => {
  const hollow = [installed("Hollow Point Boat Tail Rounds", "w")];
  assert.equal(weaponModProfile(hollow, { attackType: "heavy" }).accuracy, 1);
  assert.equal(weaponModProfile(hollow, { attackType: "precise" }).accuracy, 1);
  assert.equal(weaponModProfile(hollow, { attackType: "light" }).accuracy, 0);
  assert.equal(weaponModProfile(hollow, { attackType: "heavy", basic: false }).accuracy, 0);

  assert.equal(weaponModProfile([installed("Double Action", "w")], { attackType: "light" }).accuracy, -3);
  assert.equal(weaponModProfile([installed("Optimized Explosion", "w")], { attackType: "light" }).accuracy, 1);
});

/** A prepared weapon model whose actor holds it with these Mods installed. */
function preparedWeapon(data, mods, { held = ["w"], shield = null } = {}) {
  const system = Object.assign(Object.create(LyrianWeapon.prototype), {
    accuracyBonus: 0, damageBonus: 0, critThreshold: 20, rangeOverride: 0, proficient: true, ...data
  });
  system.prepareDerivedData();
  system.parent = {
    id: "w",
    actor: { items: mods, system: { equipment: { weapons: held.map((id) => ({ id })), shield } } }
  };
  return system;
}

test("a weapon's attacks pick up its Mods", () => {
  const blade = preparedWeapon({ group: "heavyBlade", hands: "two" }, [installed("Unreasonable Mass", "w")]);
  assert.deepEqual(blade.getDamageFormula("heavy", 2), { formula: "6d6", flat: 4 });
  assert.equal(blade.getAccuracyBonus("light"), -1);

  const katana = preparedWeapon({ group: "katana", hands: "one", accuracyBonus: 0, damageBonus: 0 }, [installed("Beneri Special", "w")]);
  assert.equal(katana.getAccuracyBonus("light"), 1);
  assert.equal(katana.getDamageFormula("light", 0).flat, 1);
  const material = preparedWeapon({ group: "katana", hands: "one", accuracyBonus: 2, damageBonus: 2 }, [installed("Beneri Special", "w")]);
  assert.equal(material.getAccuracyBonus("light"), 2, "doesn't stack with a material bonus");

  const dagger = preparedWeapon({ group: "small", hands: "one" }, [installed("Flat Pommel", "w")]);
  assert.equal(dagger.getDamageFormula("heavy", 0).formula, "5d6");
  const dual = preparedWeapon({ group: "small", hands: "one" }, [installed("Flat Pommel", "w")], { held: ["w", "other"] });
  assert.equal(dual.getDamageFormula("heavy", 0).formula, "4d6", "the other hand is not free");

  const plain = preparedWeapon({ group: "longsword", hands: "one" }, []);
  assert.deepEqual(plain.getDamageFormula("heavy", 1), { formula: "4d6", flat: 2 });
});

/* The actor ---------------------------------------------------------------- */

test("worn armour Mods reach the actor's equipment totals", () => {
  const items = [armor("plate", "heavy"), installed("Barrier", "plate"), installed("Rock Plates", "plate", "rock")];
  const system = { rp: { value: 2, temp: 0 }, parent: { items } };
  const gear = LyrianActorBase.prototype._prepareEquipment.call(system);
  assert.equal(gear.guard, 0, "Barrier: no passive guard bonus");
  assert.equal(gear.blockValue, 12 + 8);
  assert.equal(gear.initiative, -1);
  assert.equal(gear.evasion, -2);
  assert.equal(gear.modEffects.length, 2);

  items[0].system.equipped = false;
  const off = LyrianActorBase.prototype._prepareEquipment.call(system);
  assert.deepEqual([off.blockValue, off.modEffects.length], [0, 0]);
});

/* Display ------------------------------------------------------------------ */

test("the sheet summarises what each automated Mod applies", () => {
  assert.equal(modEffectSummary(installed("Rock Plates", "a")), "+8 LYRIAN.Defence.Block");
  assert.equal(modEffectSummary(installed("Snipe", "a")), "");
  assert.match(modEffectSummary(installed("Unreasonable Mass", "a")), /LYRIAN\.ModEffect\.ExtraHeavyDice/);
});

test("bonus inputs read stored values, so an Active Effect is not written back", () => {
  const rows = bonusFieldRows({ hp: { maxBonus: 5 }, defences: { blockBonus: 2 } });
  const byName = Object.fromEntries(rows.map((row) => [row.name, row.value]));
  assert.equal(byName["system.hp.maxBonus"], 5);
  assert.equal(byName["system.defences.blockBonus"], 2);
  assert.equal(byName["system.mana.maxBonus"], 0);
  for (const name of ["system.ap.bonus", "system.rp.bonus", "system.defences.guardBonus",
    "system.defences.evasionBonus", "system.defences.accuracyBonus"]) {
    assert.ok(name in byName, `${name} has an input`);
  }
});

/* Reminders ---------------------------------------------------------------- */

test("attack cards repeat the attacking weapon's manual Mods only", () => {
  const items = [
    weapon("rifle"), installed("Snipe — Sniper Rifle", "rifle"), installed("Hollow Point Boat Tail Rounds", "rifle"),
    weapon("katana"), installed("Sori Curve", "katana")
  ];
  const notes = modReminders(items, { context: "attack", weapon: items[0] });
  assert.deepEqual(notes.map((note) => note.name), ["Snipe"]);
  assert.match(notes[0].text, /\+1d4 bonus to your accuracy/);
});

test("defence reminders cover worn armour's combat text and defensive weapon Mods", () => {
  const items = [
    armor("coat", "light"), installed("Turbulent Air Layer", "coat"), installed("Bubble Flow Armor", "coat"),
    installed("Rock Plates", "coat", "rock"),
    weapon("dagger"), installed("Parrying Dagger", "dagger")
  ];
  const notes = modReminders(items, {
    context: "defence",
    activeArmorIds: new Set(["coat"]),
    heldWeaponIds: new Set(["dagger"])
  });
  assert.deepEqual(notes.map((note) => note.name).sort(), ["Parrying Dagger", "Turbulent Air Layer"]);
});

/* Wiring ------------------------------------------------------------------- */

test("every attack path uses the Mod-aware weapon helpers", () => {
  const itemDocument = readFileSync("module/documents/item.mjs", "utf8");
  assert.match(itemDocument, /getAccuracyBonus\?\.\(attackType\)/);
  assert.match(itemDocument, /getDamageFormula\(sys\.attackType, power, \{ basic: false \}\)/);
  assert.match(itemDocument, /modNotes: actor\.modReminders/);
  const abilityAttack = readFileSync("module/rules/ability-attack.mjs", "utf8");
  assert.match(abilityAttack, /getAccuracyBonus\(attackType, \{ basic: false \}\)/);
  const actorDocument = readFileSync("module/documents/actor.mjs", "utf8");
  // Defences start from the sheet's Dodge, which already holds the Mods' dodge.
  assert.match(actorDocument, /dodgeEvasion: \(Number\(this\.system\.dodgeEvasion\) \|\| 0\) \+ \(evasion - \(Number\(this\.system\.evasion\) \|\| 0\)\)/);
  const actorData = readFileSync("module/data/actor.mjs", "utf8");
  assert.match(actorData, /this\.dodgeEvasion = this\.evasion \+ LYRIAN\.dodgeBonus \+ gear\.dodge;/);
  const card = readFileSync("templates/chat/attack-card.hbs", "utf8");
  assert.match(card, /modNotes/);
  assert.match(card, /t\.modNotes/);
});
