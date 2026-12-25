import assert from "node:assert/strict";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";

/** What a comparison with the official character builder showed was missing. */
const { LyrianActor, PACKS, LYRIAN, action, evaluateItemRequirements, find, finish, itemData, owns, restore, wizard } = await harness();
test.after(restore);
const { KEY_ABILITIES, classPassives, skillGroups } = await import("../module/rules/class-passives.mjs");
const { collectActorProficiencies, proficienciesNamedIn } = await import("../module/rules/proficiencies.mjs");
const { convertOfficialEquipment } = await import("../module/rules/equipment-import.mjs");
const { masteredElements } = await import("../module/rules/elements.mjs");
const { openChoices } = await import("../module/rules/open-choices.mjs");
const { printedPrice } = await import("../module/rules/creation-picks.mjs");

const plain = (text) => String(text ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const abilities = new Map(PACKS["player-abilities"].map((entry) => [entry.system.stableId, entry]));
/** A class at a level, with the key ability it brings. */
function classItems(name, level = 1, choices = {}) {
  const entry = find("classes", name);
  const data = itemData("classes", name);
  Object.assign(data.system, { abilitiesUnlocked: level, choices });
  const key = structuredClone(abilities.get(entry.system.relationships.key_ability));
  delete key._id;
  key.flags = { "lyrian-chronicles": { featureSource: { kind: "class", sourceName: name, sourceItemId: "x", stableId: key.system.stableId } } };
  return [data, key];
}
const hero = (...items) => new LyrianActor({ items: items.flat() });
const weapon = (name, pack = "weapons") => convertOfficialEquipment(structuredClone(find(pack, name)));
const weaponsOf = (actor) => collectActorProficiencies(actor).groups.weapons.map((entry) => entry.name);
const optionsOf = (passive) => passive.options.map(([value]) => value);

/* ---- Level 1 -------------------------------------------------------------- */

test("the key ability table says what the rulebook says", () => {
  const readable = (list) => list.map((group) => [group.count, ...group.options.map(([value]) => value)]);
  const used = new Set(PACKS.classes.map((entry) => entry.system.relationships.key_ability));
  for (const id of Object.keys(KEY_ABILITIES)) assert.ok(used.has(id), `${id} belongs to a class`);
  for (const id of used) {
    const ability = abilities.get(id);
    if (!ability) continue;
    const text = plain(ability.system.description);
    const rule = KEY_ABILITIES[id] ?? {};
    const benefits = text.split(/Benefit \d+/).filter((part) => /\d+ skill points|points in one of the following/i.test(part));
    assert.deepEqual(readable(skillGroups((rule.skills ?? []).join(". "))), readable(benefits.flatMap((part) => skillGroups(part))), id);
    const elements = [...text.matchAll(/\b(Arcane|Fire|Frost|Wind|Water|Earth|Lightning|Holy|Dark)(?: Elemental)? Mastery|Elemental Mastery: (\w+)/g)]
      .map((match) => (match[1] ?? match[2]).toLowerCase());
    assert.deepEqual(rule.elements ?? [], elements, `${id} elements`);
    assert.equal(rule.hp ?? 0, Number(text.match(/gain \+(\d+) HP/)?.[1] ?? 0), `${id} HP`);
    assert.equal(rule.mana ?? 0, Number(text.match(/\+(\d+) maximum mana/)?.[1] ?? 0), `${id} mana`);
    assert.equal(rule.burden ?? 0, Number(text.match(/burden capacity increases by (\d+)/)?.[1] ?? 0), `${id} burden`);
  }
});

test("a Rogue spends 10 points at level 1, 5 of them only in Roguecraft", () => {
  const [roguecraft, open] = classPassives(find("classes", "Rogue").system).filter((passive) => passive.level === 1);
  assert.deepEqual(optionsOf(roguecraft), ["skills.roguecraft", "expertise"]);
  assert.equal(open.count, 5);
  assert.ok(optionsOf(open).includes("skills.stealth") && !optionsOf(open).includes("skills.magic"));
  const actor = hero(classItems("Rogue", 1, { key0: Array(5).fill("skills.roguecraft"), key1: ["skills.stealth"] }));
  assert.equal(actor.system.skills.roguecraft.points, 5);
  assert.equal(actor.system.skills.stealth.points, 1);
});

test("always-on key abilities count: Fighter's HP, Arcanist's mana, Merchant's burden, Angelblooded's Presence", () => {
  const base = hero().system;
  assert.equal(hero(classItems("Fighter")).system.hp.max, base.hp.max + 5);
  assert.equal(hero(classItems("Arcanist")).system.mana.max, base.mana.max + 2);
  assert.equal(hero(classItems("Merchant")).system.burdenLimit, base.burdenLimit + 1);
  assert.equal(hero(classItems("Angelblooded")).system.subStats.presence.total, base.subStats.presence.total + 1);
  assert.equal(hero(classItems("Gunslinger")).system.initiative.value, base.initiative.value + 1);
  const binoculars = weapon("Binoculars", "artifices");
  assert.equal(hero(binoculars).system.burden, 1);
  assert.equal(hero(binoculars, classItems("Magitechnician ")).system.burden, 0);
});

test("every class's level 3 line can be spent", () => {
  const none = PACKS.classes.filter((entry) => !classPassives(entry.system).some((passive) => passive.level === 3));
  assert.deepEqual(none.map((entry) => entry.name), []);
  const level3 = (name) => classPassives(find("classes", name).system).filter((passive) => passive.level === 3).map(optionsOf);
  assert.deepEqual(level3("Saboteur"), [["skills.stealth", "expertise"]]);
  assert.ok(level3("Hydromancer")[0].includes("skills.magic") && level3("Hydromancer")[0].includes("skills.art"));
  assert.ok(!level3("Hydromancer")[0].includes("skills.stealth"));
  assert.ok(level3("Grandmaster")[0].includes("skills.deception"));
  assert.deepEqual(level3("Forager")[0], ["gathering.foraging"]);
  assert.deepEqual(level3("Culinarian")[0], ["artisan.culinarian", "expertise"]);
});

test("a Transmuter picks one discipline for the points", () => {
  const actor = hero(classItems("Transmuter", 3, { discipline: ["transmuter.alchemist"] }));
  assert.equal(actor.system.artisan.alchemist.transmuter, 5);
  const both = hero(classItems("Transmuter", 8, { discipline: ["transmuter.alchemist"] }),
    classItems("Alkahest", 3, { discipline: ["transmuter.blacksmith"] }));
  assert.equal(both.system.artisan.alchemist.transmuter, 10);
  assert.equal(both.system.artisan.blacksmith.transmuter, 10);
});

/* ---- Proficiencies -------------------------------------------------------- */

test("Gauntlets come with Unarmed and can't be picked", () => {
  assert.ok(weaponsOf(hero(classItems("Martial Artist"))).includes("Gauntlets"));
  assert.ok(!weaponsOf(hero(classItems("Fighter"))).includes("Gauntlets"), "the table's baseline Unarmed doesn't bring them");
  for (const { choices } of collectActorProficiencies(hero(classItems("Adventurer"), classItems("Mime"))).sources) {
    for (const choice of choices) assert.ok(!choice.options.includes("Gauntlets"));
  }
});

test("a Battlemaster fights with any melee weapon, but that opens no class", async () => {
  const names = ["Katana (One-Handed)", "Bow (Two-Handed)"];
  const actor = hero(classItems("Battlemaster", 8), names.map((name) => weapon(name)));
  assert.deepEqual(names.map((name) => owns(actor, name)[0].system.proficient), [true, false]);
  assert.equal((await evaluateItemRequirements(actor, find("classes", "Iai Style"))).status, "fail");
});

test("Armorsmith chooses heavy armour or greatshields at level 5", () => {
  const sources = (level) => collectActorProficiencies(hero(classItems("Armorsmith", level))).sources
    .flatMap((source) => source.choices).filter((choice) => choice.options.includes("Greatshields"));
  assert.equal(sources(4).length, 0);
  assert.deepEqual(sources(5)[0].options, ["Heavy Armor", "Greatshields"]);
});

test("a wand isn't a staff, and the whole group covers both", () => {
  const can = (name) => [weapon("Wand (One-Handed)"), weapon("Staff (Two-Handed)")].map((data) =>
    owns(hero(classItems(name), data), data.name)[0].system.proficient);
  assert.deepEqual(can("Idol"), [true, false]);
  assert.deepEqual(can("Maid"), [false, true]);
  assert.deepEqual(can("Mage"), [true, true]);
  const [choice] = collectActorProficiencies(hero(classItems("Acolyte"))).sources[0].choices;
  assert.ok(choice.options.includes("Wands") && choice.options.includes("Staves") && !choice.options.includes("Channeling Weapons"));
});

test("a tool used as a weapon is that tool, not the group", () => {
  const blacksmith = weaponsOf(hero(classItems("Blacksmith")));
  assert.ok(blacksmith.includes("Smith's Hammer") && !blacksmith.includes("Bludgeoning Weapons"));
  assert.ok(!weaponsOf(hero(classItems("Culinarian"))).includes("Bludgeoning Weapons"));
  const farmer = weaponsOf(hero(classItems("Farmer")));
  assert.ok(farmer.includes("Sickle") && farmer.includes("Scythe") && !farmer.includes("Axe"));
});

test("Weapon Training offers common groups, each once", () => {
  const actor = hero(itemData("breakthroughs", "Weapon Training"), itemData("breakthroughs", "Weapon Training"));
  const rows = () => collectActorProficiencies(actor).sources.map((source) => source.choices[0]);
  assert.ok(!rows()[0].options.includes("Scythe"));
  actor.source.proficiencyChoiceSelections = { [rows()[0].id]: ["Katana"] };
  actor.prepare();
  assert.ok(rows()[0].options.includes("Katana"));
  assert.ok(!rows()[1].options.includes("Katana"));
});

/* ---- Requirements --------------------------------------------------------- */

const status = async (actor, name) => (await evaluateItemRequirements(actor, { ...find("classes", name), type: "class" })).status;

test("mastering the element opens the class, and a breakthrough can teach it", async () => {
  assert.equal(await status(hero(), "Pyromancer"), "fail");
  assert.equal(await status(hero(itemData("races", "Chimera"), itemData("races", "Phoenix")), "Pyromancer"), "pass");
  const affinity = itemData("breakthroughs", "Elemental Affinity");
  affinity.system.choices = { element: ["earth"] };
  assert.equal(await status(hero(affinity), "Granite Warden"), "pass");
  assert.equal(await status(hero(affinity), "Windbringer"), "fail");
  assert.deepEqual(masteredElements(hero(classItems("Mage")).items), ["arcane"]);
});

test("proficiency clauses are read as written", async () => {
  assert.deepEqual(proficienciesNamedIn("shields and medium or heavy armor"), ["Shields", "Medium Armor", "Heavy Armor"]);
  const human = itemData("races", "Human");
  assert.equal(await status(hero(human, classItems("Fighter")), "Shield Paladin"), "pass");
  assert.equal(await status(hero(human, classItems("Rogue")), "Shield Paladin"), "fail");
  const trained = (weapons, armor = []) => {
    const actor = hero(classItems("Mime", 8));
    actor.source.proficiencies = { ...actor.source.proficiencies, weapons, armor };
    actor.prepare();
    return actor;
  };
  assert.equal(await status(trained(["Dueling Weapons"]), "Aurora Blade Style"), "pass");
  assert.equal(await status(trained(["Katana"]), "Seven Sorrows Sword Style"), "pass");
  assert.equal(await status(trained([], ["Light Armor", "Heavy Armor"]), "Aurora Blade Style"), "fail");
  assert.equal(await status(trained([], ["Light Armor", "Heavy Armor"]), "Seven Sorrows Sword Style"), "fail");
  assert.equal(await status(trained(["Thrown Weapons"]), "Peltast"), "pass");
  assert.equal(await status(trained(["Bow"]), "Earthcleaving Style"), "fail");
  assert.equal(await status(trained(["Polearm"]), "Earthcleaving Style"), "pass");
  assert.equal(await status(trained(["Longsword"]), "Chronofighter"), "pass");
  assert.equal(await status(hero(classItems("Fighter", 8)), "Lancer"), "fail");
});

test("skill points and expertise count where a class asks for them", async () => {
  const skilled = (key, skill) => {
    const actor = hero(classItems("Fighter", 8));
    actor.source.skills = { ...actor.source.skills, [key]: { ...actor.source.skills[key], ...skill } };
    actor.prepare();
    return actor;
  };
  assert.equal(await status(hero(classItems("Fighter", 8)), "Tactician"), "fail");
  assert.equal(await status(skilled("history", { rank: 5 }), "Tactician"), "pass");
  assert.equal(await status(hero(), "Bard"), "fail");
  assert.equal(await status(skilled("art", { expertises: [{ name: "Singing", rank: 6 }] }), "Bard"), "pass");
  assert.equal(await status(skilled("art", { expertises: [{ name: "Violin", rank: 6 }] }), "Bard"), "manual");
  assert.equal(await status(skilled("art", { expertises: [{ name: "Flute", rank: 10 }] }), "Mist Veil Elegy"), "pass");
  assert.equal(await status(hero(classItems("Iai Style", 8)), "Sword Saint"), "pass");
});

/* ---- Races ---------------------------------------------------------------- */

test("a Demon takes the weapon or the clan's skill points", () => {
  const demon = (choices) => {
    const data = itemData("races", "Demon");
    data.system.choices = choices;
    return hero(data);
  };
  const picks = (actor) => collectActorProficiencies(actor).sources.flatMap((source) => source.choices).length;
  assert.equal(picks(demon({})), 1);
  const skills = demon({ clanPerk: ["skills"], clanSkill: ["magic", "history"] });
  assert.equal(picks(skills), 0);
  assert.equal(skills.system.skills.magic.points, 5, "five points, all in one skill");
  assert.equal(skills.system.skills.history.points ?? 0, 0);
  assert.ok(collectActorProficiencies(skills).groups.languages.some((entry) => entry.name === "Sorthen"));
  assert.equal(demon({ clanPerk: ["weapon"], clanSkill: ["magic"] }).system.skills.magic.points ?? 0, 0);
});

test("a Ryujin picks an element, and a Celestial Dragon may pick Holy or Dark", async () => {
  const { raceChoiceSlots } = await import("../module/rules/race-choices.mjs");
  const ryujin = itemData("races", "Ryujin");
  const options = (...items) => raceChoiceSlots(ryujin.system, hero(ryujin, ...items).items)[0].options.map(({ value }) => value);
  assert.deepEqual(options(), ["fire", "water", "frost", "wind", "lightning", "earth"]);
  const celestial = PACKS.breakthroughs.find((entry) => entry.system.stableId === "breakthrough--celestial-dragon-ryujin");
  assert.ok(options(itemData("breakthroughs", celestial.name)).includes("holy"));
  ryujin.system.choices = { element: ["water"] };
  assert.deepEqual(hero(ryujin).system.elements, ["water"]);
});

test("free expertise counts, adds to the same one bought, and is never saved", () => {
  const scent = structuredClone(PACKS["player-abilities"].find((entry) => entry.system.stableId === "ability--scent"));
  const actor = hero(scent);
  const { perception } = actor.system.skills;
  assert.deepEqual(perception.free.map(({ name, total }) => [name, total - perception.total]), [["Smell", 5]]);
  assert.deepEqual(actor.source.skills.perception.expertises ?? [], []);
  actor.source.skills.perception.expertises = [{ name: "smell", rank: 4 }];
  actor.prepare();
  const own = actor.system.skills.perception;
  assert.equal(own.expertises[0].total, own.total + 9);
  assert.equal(own.free.length, 0);
});

/* ---- The wizard ----------------------------------------------------------- */

test("a Sheepfolk starts with Aetherie, without its requirement and 100 EXP cheaper", async () => {
  const run = wizard();
  run.input("ancestryId", find("races", "Sheepfolk")._id);
  const id = find("classes", "Aetherie")._id;
  let view = (await run.app._prepareContext()).classGroups.flatMap((group) => group.classes).find((entry) => entry.id === id);
  assert.deepEqual([view.locked, view.unlockCost, view.waived], [false, 100, true]);
  run.input("classPick", id, true);
  const actor = await finish(run);
  assert.equal(owns(actor, "Aetherie")[0].system.expInvested, 100);
  assert.equal(actor.system.exp.spent, 200);
  run.input("ancestryId", find("races", "Bearfolk")._id);
  view = (await run.app._prepareContext()).classGroups.flatMap((group) => group.classes).find((entry) => entry.id === id);
  assert.equal(view.unlockCost, 200);
});

test("an ability already known is refunded, once, also after a second run", async () => {
  const run = wizard();
  run.input("ancestryId", find("races", "Centaur")._id);
  run.input(`classLevel.${find("classes", "Fighter")._id}`, "3");
  const context = await run.app._prepareContext();
  assert.deepEqual([context.classPicks[0].refunds, context.classCost], ["Charge", 200]);
  const actor = await finish(run);
  const [fighter] = owns(actor, "Fighter");
  assert.deepEqual([fighter.system.freeExp, fighter.system.expInvested, actor.system.exp.spent], [100, 200, 200]);
  await finish(Object.assign(wizard(actor), {}));
  assert.equal(owns(actor, "Fighter")[0].system.freeExp, 0, "a Bearfolk doesn't know Charge");
  assert.equal(actor.system.exp.spent, actor.items.filter((item) => item.type === "class")
    .reduce((total, item) => total + item.system.expInvested, 0));
});

function human(run) {
  run.input("raceId", find("races", "Human")._id);
  run.input("raceMainChoice", "power");
  run.input("raceSubChoice", "reason");
  return run;
}

test("a Human's 100 EXP goes to classes or breakthroughs, not both", async () => {
  const run = human(wizard());
  run.state.classPicks = [{ id: find("classes", "Fighter")._id, level: 8 }, { id: find("classes", "Mage")._id, level: 3 }];
  let context = await run.app._prepareContext();
  assert.deepEqual([context.classCost, context.classExpLeft, context.breakthroughExpLeft], [1100, 0, 300]);
  const rich = find("breakthroughs", "Rich Parents");
  run.state.breakthroughIds = [rich._id];
  assert.equal((await run.app._prepareContext()).breakthroughExpLeft, 300 - Number(rich.system.expCost));
  const actor = await finish(run);
  assert.equal(actor.system.exp.available, 0);
  assert.equal(actor.system.spiritCore, 1100);
  run.state.breakthroughIds.push(find("breakthroughs", "Wide Circuits I")._id);
  context = await run.app._prepareContext();
  assert.ok(context.breakthroughExpLeft < 0);
  assert.equal(context.creationReady, false);
});

test("class EXP left over is lost, a Human's 100 is kept, and it asks first", async () => {
  const run = human(wizard());
  const { api } = globalThis.foundry.applications;
  const dialog = api.DialogV2;
  const asked = [];
  let answer = false;
  api.DialogV2 = { confirm: async ({ content }) => { asked.push(content); return answer; } };
  try {
    const context = await run.app._prepareContext();
    assert.equal(context.classExpLost, 900);
    for (const pool of context.raceSkillPools) run.state.raceSkillSpend[pool.race.id] = { [pool.skills[0].key]: pool.points };
    await action(run.app, "finish", {});
    assert.equal([...run.actor.items].length, 0, "saying no changes nothing");
    answer = true;
    await finish(run);
  } finally {
    api.DialogV2 = dialog;
  }
  assert.equal(asked.length, 2);
  assert.equal(run.actor.system.exp.available, 100);
  assert.equal(run.actor.system.exp.total, 100);
});

test("a class never opens itself, nor two classes each other", async () => {
  for (const name of ["Pyromancer", "Hydromancer", "Granite Warden", "Zephyr Warder"]) {
    const actor = hero(classItems(name));
    assert.equal((await evaluateItemRequirements(actor, owns(actor, name).find((item) => item.type === "class"))).status, "fail", name);
  }
  const run = wizard();
  run.state.classPicks = ["Pyromancer", "Flame Sentinel"].map((name) => ({ id: find("classes", name)._id, level: 1 }));
  const met = async () => (await run.app._prepareContext()).classPicks.map((entry) => entry.requirementsMet);
  assert.deepEqual(await met(), [false, false]);
  run.input("raceId", find("races", "Chimera")._id);
  run.input("ancestryId", find("races", "Phoenix")._id);
  assert.deepEqual(await met(), [true, true]);
});

test("mastering Acolyte opens the element classes, and a Ryujin only the ones they can pick", async () => {
  const state = async (run, name) => (await run.app._prepareContext()).classGroups
    .flatMap((group) => group.classes).find((entry) => entry.name === name);
  const run = human(wizard());
  run.state.classPicks = [{ id: find("classes", "Acolyte")._id, level: 7 }];
  assert.equal((await state(run, "Windbringer")).requirementLocked, true);
  run.state.classPicks[0].level = 8;
  const windbringer = await state(run, "Windbringer");
  assert.deepEqual([windbringer.requirementLocked, windbringer.manual], [false, true]);
  const dragon = wizard();
  dragon.input("raceId", find("races", "Youkai")._id);
  dragon.input("ancestryId", find("races", "Ryujin")._id);
  assert.equal((await state(dragon, "Pyromancer")).requirementLocked, false);
  assert.equal((await state(dragon, "Phosphomancer")).requirementLocked, true);
});

test("picks made before this update stay, and one no longer offered is asked for again", () => {
  const cook = hero(classItems("Culinarian", 3, { skills0: Array(5).fill("skills.medicine") }));
  assert.equal(cook.system.skills.medicine.points, 5);
  assert.ok(openChoices(cook).some((entry) => entry.kind === "skills" && entry.level === 3), "Culinary is still to spend");
  const acolyte = hero(classItems("Acolyte"));
  const row = () => collectActorProficiencies(acolyte).sources[0].choices[0];
  acolyte.source.proficiencyChoiceSelections = { [row().id]: ["Channeling Weapons"] };
  acolyte.prepare();
  assert.equal(row().complete, false);
});

test("a rerun charges a class once, whatever happened to it on the sheet", async () => {
  // Unlocked in play with Sheepfolk's discount, then picked in the wizard.
  const run = wizard();
  run.input("ancestryId", find("races", "Sheepfolk")._id);
  const actor = await finish(run);
  const [aetherie] = await actor.createEmbeddedDocuments("Item", [itemData("classes", "Aetherie")]);
  await aetherie.update({ "system.freeExp": 100, "flags.lyrian-chronicles.creationFreeExp": 100 });
  const again = wizard(actor);
  again.input("ancestryId", find("races", "Sheepfolk")._id);
  again.input("classPick", find("classes", "Aetherie")._id, true);
  await finish(again);
  assert.deepEqual([owns(actor, "Aetherie")[0].system.freeExp, owns(actor, "Aetherie")[0].system.expInvested], [100, 100]);
  // Lowered by a GM, which gives no EXP back, then taken again.
  const lowered = wizard();
  const fighter = `classLevel.${find("classes", "Fighter")._id}`;
  lowered.input(fighter, "3");
  const other = await finish(lowered);
  await owns(other, "Fighter")[0].update({ "system.abilitiesUnlocked": 1 });
  const redo = wizard(other);
  redo.input(fighter, "3");
  await finish(redo);
  assert.deepEqual([other.system.exp.total, other.system.exp.spent, other.system.exp.available], [300, 300, 0]);
});

test("a character finished before that rule keeps the EXP it had left", async () => {
  const actor = await finish(wizard());
  delete actor.flags["lyrian-chronicles"].characterCreation.unspentLost;
  actor.flags["lyrian-chronicles"].characterCreation.expBase = 1000;
  actor.source.exp.total = 1050;
  actor.prepare();
  const run = wizard(actor);
  assert.equal((await run.app._prepareContext()).classExpLost, 0);
  await finish(run);
  assert.equal(actor.system.exp.total, 1050);
});

test("the wizard sells a cannon, but nothing without one price", async () => {
  const run = wizard();
  const context = await run.app._prepareContext();
  const entry = (name) => context.equipment.find((item) => item.name === name);
  assert.deepEqual([entry("Cannon (Two-Handed)").cost, entry("Cannon (Two-Handed)").locked], [1000, false]);
  assert.equal(entry("Small Shell").cost, 50);
  for (const name of ["Refractor Gun", "Memory Bubble", "Aerial Staff (Custom Model)"]) assert.equal(entry(name).noPrice, true, name);
  assert.deepEqual(["1,050 Clim", "500c", "500", "Original Weapon + 3000", "-", ""].map(printedPrice), [1050, 500, 500, null, null, null]);
  run.input("classPick", find("classes", "Cannoneer")._id, false);
  await action(run.app, "toggleEquipment", { key: `artifices:${find("artifices", "Cannon (Two-Handed)")._id}`, cost: "1000" });
  const actor = await finish(run);
  assert.equal(owns(actor, "Cannon (Two-Handed)")[0].type, "weapon");
  assert.equal(actor.system.clim, 2000);
});

test("the wizard previews the stats the sheet then shows", async () => {
  const run = wizard();
  const context = await run.app._prepareContext();
  const actor = await finish(run);
  const shown = Object.fromEntries(context.preview.map(({ label, value }) => [label.split(".").at(-1), value]));
  const { hp, mana, rp, evasion, potency, guard, initiative, movement } = actor.system;
  assert.deepEqual(shown, {
    Hp: hp.max, Mana: mana.max, Rp: rp.max, Evasion: evasion, Potency: potency, Guard: guard,
    Initiative: initiative.value, Speed: movement.total
  });
});

test("race picks are made in the wizard and survive a second run", async () => {
  const run = wizard();
  const demon = find("races", "Demon")._id;
  run.input("raceId", demon);
  run.input("raceVariant", "lu");
  run.input(`raceChoice.${demon}.clanPerk.0`, "skills");
  run.input(`raceChoice.${demon}.clanSkill.0`, "magic");
  const context = await run.app._prepareContext();
  assert.equal(context.raceChoices[0].slots.length, 2);
  assert.ok(context.raceTraits[0].traits.some((trait) => trait.name === "Divine Release"));
  const actor = await finish(run);
  assert.equal(actor.system.skills.magic.points >= 5, true);
  const again = wizard(actor);
  again.state.raceChoices = {};
  await again.app._prepareContext();
  assert.equal(again.state.raceChoices[demon].clanSkill[0], "magic");
});

test("what is left to choose is listed", async () => {
  const actor = await finish(wizard());
  assert.deepEqual(openChoices(actor).map(({ name, kind }) => `${kind}: ${name}`),
    ["proficiency: Chimera", "proficiency: Fighter — Fighter's Journey"]);
  assert.ok(openChoices(hero(classItems("Rogue", 5))).some((entry) => entry.kind === "stat" && entry.level === 5));
  assert.ok(LYRIAN.artisanSkills.culinarian && LYRIAN.gatheringSkills.foraging);
});
