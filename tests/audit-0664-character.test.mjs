import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";

/** The 0.6.64 audit: races, classes, proficiencies and character creation. */
const { LYRIAN, LyrianActor, PACKS, action, find, finish, itemData, owns, restore, wizard } = await harness();
test.after(restore);

const { collectActorProficiencies, parseProficiencyGrants } = await import("../module/rules/proficiencies.mjs");
const { evaluateItemRequirements } = await import("../module/rules/requirements.mjs");
const { classPassives, classPassiveRows } = await import("../module/rules/class-passives.mjs");
const { racialTraits, startingClasses } = await import("../module/rules/race-traits.mjs");
const { skillCapViolations } = await import("../module/rules/skill-caps.mjs");

const race = (name, system = {}) => {
  const data = itemData("races", name);
  Object.assign(data.system, system);
  return data;
};
const hero = (...items) => new LyrianActor({ items });
const abilities = (actor) => actor.items.filter((item) => item.type === "ability").map((item) => item.name).sort();

/* ---- Races --------------------------------------------------------------- */

test("a Demon has the base traits and only their own house's ability", async () => {
  const actor = hero(race("Demon", { selectedVariant: "lir" }));
  await actor.syncProgressionFeatures();
  assert.deepEqual(abilities(actor), ["Demonblood Regeneration", "Divine Release", "Predict"]);
});

test("Mixed House adds the house picked, with its ability", async () => {
  const actor = hero(race("Demon", { selectedVariant: "lir" }), itemData("breakthroughs", "Mixed House (Demon)"));
  await owns(actor, "Mixed House (Demon)")[0].update({ "system.choices.house": ["wi"] });
  await actor.syncProgressionFeatures();
  assert.ok(abilities(actor).includes("Presence Concealment"));
  assert.ok(collectActorProficiencies(actor).groups.weapons.some((entry) => entry.name === "Saboteur Thread Daggers"));
  assert.deepEqual(await actor.grantStartingClasses(), ["Saboteur"]);
});

test("every race has the size its own entry prints", () => {
  const letters = { m: "medium", s: "small", l: "large", t: "tiny" };
  for (const entry of PACKS.races) {
    const printed = entry.system.description.replace(/<[^>]+>|&nbsp;/g, " ").match(/size\s*:\s*([a-z]+)/i)?.[1];
    if (!printed) continue;
    assert.equal(racialTraits([entry]).size || "medium", letters[printed[0].toLowerCase()], entry.name);
  }
});

test("size, speed and always-on racial traits reach the sheet", () => {
  const plain = hero(race("Fae")).system;
  const pixie = hero(race("Fae"), race("Pixie")).system;
  assert.equal(pixie.size, "tiny");
  assert.equal(pixie.stats.agility.total, plain.stats.agility.total + 2);
  assert.equal(pixie.stats.toughness.total, plain.stats.toughness.total - 2);
  const centaur = hero(race("Chimera"), race("Centaur")).system;
  assert.equal(centaur.size, "large");
  assert.equal(centaur.burdenLimit, 12);
  const cat = hero(race("Chimera"), race("Catfolk"));
  assert.equal(cat.system.movement.total, 25);
  assert.equal(cat.source.movement.speed, 20, "worked out, not saved");
});

test("a base speed already typed as 25 is not raised again, and a homebrew race's own line wins", async () => {
  const cat = hero(race("Chimera"), race("Catfolk"));
  await cat.update({ "system.movement.speed": 25 });
  assert.equal(cat.system.movement.total, 25);
  assert.equal(hero(race("Chimera"), race("Catfolk", { size: "huge", speed: 40 })).system.size, "huge");
});

test("the races that start with a class name one that exists", () => {
  const known = new Set(PACKS.classes.map((entry) => entry.system.stableId));
  const found = PACKS.races.flatMap((entry) => [undefined, ...(entry.system.variants ?? []).map((variant) => variant.key)]
    .flatMap((selectedVariant) => startingClasses([{ system: entry.system, selectedVariant }])));
  assert.equal(new Set(found.map((entry) => entry.stableId)).size, 7);
  for (const { stableId } of found) assert.ok(known.has(stableId), stableId);
});

/* ---- Classes ------------------------------------------------------------- */

test("levels 3, 5 and 7 give what the class prints, once picked", async () => {
  const actor = hero(itemData("classes", "Fighter"));
  const [fighter] = [...actor.items];
  assert.deepEqual(classPassiveRows(fighter), []);
  await fighter.update({ "system.abilitiesUnlocked": 8 });
  assert.deepEqual(classPassiveRows(fighter).map((row) => row.level), [3, 5, 7]);
  const before = structuredClone({
    fitness: actor.system.subStats.fitness.total, power: actor.system.stats.power.total,
    athletics: actor.system.skills.athletics.total
  });
  assert.equal(before.power, actor.system.stats.power.value, "nothing until it is picked");
  const row = (level) => classPassiveRows(fighter).find((entry) => entry.level === level);
  const pick = (level, wanted) => row(level).slots[0].options.find((option) => option.value === wanted)?.value ?? "";
  await fighter.update({
    "system.choices.heart": [pick(5, "subStats.fitness")], "system.choices.soul": [pick(7, "stats.power")],
    "system.choices.skills0": ["skills.athletics", "skills.athletics", "skills.bogus"]
  });
  assert.equal(actor.system.subStats.fitness.total, before.fitness + 1);
  assert.equal(actor.system.stats.power.total, before.power + 1);
  assert.equal(actor.system.skills.athletics.total, before.athletics + 3, "two points and +1 Fitness");
  await fighter.update({ "system.abilitiesUnlocked": 4 });
  assert.equal(actor.system.stats.power.total, before.power);
});

test("nearly every class offers its three passives", () => {
  const missing = PACKS.classes.filter((entry) => {
    const keys = classPassives(entry.system).map((passive) => passive.key);
    return !keys.includes("skills0") || !keys.includes("heart") || !keys.includes("soul");
  }).map((entry) => `${entry.name}: ${classPassives(entry.system).map((passive) => passive.key)}`);
  assert.ok(missing.length <= 8, missing.join("\n"));
});

test("skill points from a race count towards the skill cap", () => {
  const human = race("Human");
  human.system.selectedSkillBonuses = { athletics: 5 };
  const actor = hero(human);
  assert.equal(actor.system.skills.athletics.points, 5);
  assert.equal(skillCapViolations(actor.system, { "system.skills.athletics.rank": 10 }).length, 0);
  assert.equal(skillCapViolations(actor.system, { "system.skills.athletics.rank": 11 }).length, 1);
});

/* ---- Proficiencies and requirements --------------------------------------- */

test("class proficiency text is read in full", () => {
  const grant = (name) => {
    const entry = PACKS["player-abilities"].find((candidate) => candidate.name === name &&
      /proficien/i.test(`${candidate.system.benefits} ${candidate.system.description}`));
    return parseProficiencyGrants(entry.system.description || entry.system.benefits);
  };
  assert.deepEqual(grant("Manifestor's Journey").armor.sort(), ["Light Armor", "Shields"]);
  const ranger = grant("Ranger's Journey");
  assert.deepEqual(ranger.armor.sort(), ["Light Armor", "Medium Armor"]);
  assert.equal(ranger.choices.length, 2);
  assert.ok(ranger.choices[0].options.includes("Bow") && !ranger.choices[1].options.includes("Bow"));
  assert.ok(grant("Ninja Style").weapons.includes("Set of Missiles"));
  assert.ok(grant("Maid Training").weapons.includes("Set of Missiles"));
  for (const name of ["Armorsmith Basics", "Craft Weapons", "The Alchemist", "Transmutation Basics"]) {
    assert.equal(grant(name).choices.length, 1, name);
  }
  assert.deepEqual(grant("Recoil Control").choices[0].options, ["Pistol", "Musket", "Crossbow"]);
});

test("requirements the checker used to miss", async () => {
  const check = async (races, pack, name, extra = []) => (await evaluateItemRequirements(
    hero(...races.map((entry) => race(entry)), ...extra), itemData(pack, name))).status;
  const mastered = (name) => { const data = itemData("classes", name); data.system.abilitiesUnlocked = 8; return data; };
  assert.equal(await check(["Fae", "Sylph"], "classes", "Gun Paladin", [mastered("Ranger")]), "fail");
  assert.equal(await check(["Human"], "classes", "Gun Paladin", [mastered("Ranger")]), "pass");
  assert.equal(await check(["Fae", "Sylph"], "classes", "Acolyte"), "fail");
  assert.notEqual(await check(["Human"], "classes", "Acolyte"), "fail");
  assert.equal(await check(["Human"], "classes", "Executor",
    [itemData("classes", "Acolyte"), itemData("breakthroughs", "Early Ascension")]), "pass");
});

/* ---- Character creation -------------------------------------------------- */

test("each class costs an Interlude Point, and a fourth is refused", async () => {
  const run = wizard();
  for (const name of ["Mage", "Rogue"]) await action(run.app, "toggleClass", { id: find("classes", name)._id });
  const context = await run.app._prepareContext();
  assert.equal(context.interludeLeft, 0);
  assert.equal(context.classGroups[0].classes.find((entry) => entry.name === "Ranger").noInterlude, true);
  const actor = await finish(run);
  assert.equal(actor.system.interlude.points, 0);
});

test("a house's class comes free and costs only its further levels", async () => {
  const demon = (level) => {
    const run = wizard();
    run.input("raceId", find("races", "Demon")._id);
    run.input("raceVariant", "un");
    if (level) {
      run.input("classPick", find("classes", "Maid")._id, true);
      run.input(`classLevel.${find("classes", "Maid")._id}`, String(level));
    }
    return run;
  };
  const plain = await finish(demon(0));
  assert.equal(owns(plain, "Maid").length, 1);
  assert.equal(owns(plain, "Maid")[0].system.expInvested, 0);
  assert.equal(plain.system.exp.spent, 100, "Fighter only");
  assert.equal(plain.system.interlude.points, 2);

  const further = await finish(demon(3));
  assert.equal(owns(further, "Maid").length, 1);
  assert.equal(owns(further, "Maid")[0].system.expInvested, 200);
  assert.equal(further.system.exp.spent, 300);
  assert.equal(further.system.interlude.points, 2);
});

test("reopening the wizard starts from the last choices and changes nothing by itself", async () => {
  const actor = await finish(wizard());
  await actor.update({
    "system.interlude.points": 0, "system.exp.total": actor.system.exp.total + 500,
    "system.exp.spent": actor.system.exp.spent + 300, "system.skills.athletics.rank": 14,
    "system.stats.power.value": actor.system.stats.power.value + 1
  });
  await owns(actor, "Fighter")[0].update({ "system.abilitiesUnlocked": 3 });
  await actor.update({ "system.exp.spent": actor.system.exp.spent + 200 });
  const before = structuredClone(actor.source);
  const { LyrianCharacterCreation } = await import("../module/apps/character-creation.mjs");
  const app = new LyrianCharacterCreation(actor);
  app.render = () => app;
  app.close = async () => app;
  await finish({ app, actor, state: app.creationState, keepRaceSkills: true });
  assert.equal(owns(actor, "Fighter")[0].system.abilitiesUnlocked, 3);
  for (const path of [["exp", "total"], ["exp", "spent"], ["interlude", "points"], ["clim"], ["stats", "power", "value"], ["skills", "athletics", "rank"]]) {
    const read = (source) => path.reduce((node, key) => node[key], source);
    assert.equal(read(actor.source), read(before), path.join("."));
  }
});

test("a class taken off on a rerun goes, and its EXP with it", async () => {
  const actor = await finish(wizard());
  const run = wizard(actor);
  run.input("classPick", find("classes", "Fighter")._id, false);
  run.input("classPick", find("classes", "Mage")._id, true);
  await finish(run);
  assert.equal(owns(actor, "Fighter").length, 0);
  assert.equal(owns(actor, "Mage").length, 1);
  // Only Mage is paid for, and what the starting 1000 has left is lost.
  assert.equal(actor.system.exp.spent, 100);
  assert.equal(actor.system.exp.available, 0);
  assert.equal(actor.system.interlude.points, 2);
});

test("a character from an older version is read back off the sheet", async () => {
  const actor = await finish(wizard());
  delete actor.flags["lyrian-chronicles"].characterCreation.picks;
  delete actor.flags["lyrian-chronicles"].characterCreation.interludeSpent;
  await actor.update({ "system.interlude.points": 1 });
  const { LyrianCharacterCreation } = await import("../module/apps/character-creation.mjs");
  const app = new LyrianCharacterCreation(actor);
  const context = await app._prepareContext();
  assert.equal(context.creationReady, true, JSON.stringify(context.creationChecks));
  app.render = () => app;
  app.close = async () => app;
  await finish({ app, actor, state: app.creationState, keepRaceSkills: true });
  assert.equal(actor.system.interlude.points, 1);
  assert.equal(owns(actor, "Fighter").length, 1);
});

/** Reopen the wizard on a finished character, as the Create button does. */
async function reopen(actor) {
  const { LyrianCharacterCreation } = await import("../module/apps/character-creation.mjs");
  const app = new LyrianCharacterCreation(actor);
  app.render = () => app;
  app.close = async () => app;
  await app._prepareContext();
  return { app, actor, state: app.creationState, keepRaceSkills: true };
}
const old = (actor) => {
  const flag = actor.flags["lyrian-chronicles"].characterCreation;
  delete flag.picks;
  delete flag.interludeSpent;
  for (const item of actor.items) {
    if (item.type === "class") item.flags["lyrian-chronicles"] = {};
  }
  return actor;
};

test("levels gained in a race's free class survive a rerun", async () => {
  const run = wizard();
  run.input("raceId", find("races", "Demon")._id);
  run.input("raceVariant", "un");
  const actor = await finish(run);
  await owns(actor, "Maid")[0].update({ "system.abilitiesUnlocked": 5, "system.choices.heart": ["subStats.presence"] });
  await actor.update({ "system.exp.spent": actor.system.exp.spent + 400, "system.exp.total": actor.system.exp.total + 400 });
  const available = actor.system.exp.available;
  await finish(await reopen(actor));
  assert.equal(owns(actor, "Maid").length, 1);
  assert.equal(owns(actor, "Maid")[0].system.abilitiesUnlocked, 5);
  assert.deepEqual(owns(actor, "Maid")[0].system.choices.heart, ["subStats.presence"]);
  assert.equal(actor.system.exp.spent, 500);
  assert.equal(actor.system.exp.available, available);
});

test("a class can be swapped or lowered on a character from an older version", async () => {
  const swapped = old(await finish(wizard()));
  const swap = await reopen(swapped);
  await action(swap.app, "toggleClass", { id: find("classes", "Fighter")._id });
  await action(swap.app, "toggleClass", { id: find("classes", "Mage")._id });
  await finish(swap);
  assert.deepEqual(swapped.items.filter((item) => item.type === "class").map((item) => item.name), ["Mage"]);
  assert.equal(swapped.system.exp.spent, 100);

  const first = wizard();
  first.input(`classLevel.${find("classes", "Fighter")._id}`, "5");
  const lowered = old(await finish(first));
  const lower = await reopen(lowered);
  lower.state.classPicks[0].level = 2;
  await finish(lower);
  assert.equal(owns(lowered, "Fighter")[0].system.abilitiesUnlocked, 2);
  assert.equal(lowered.system.exp.spent, 200);
});

test("an older character with a raised stat reopens ready and keeps the raise", async () => {
  const actor = old(await finish(wizard()));
  await actor.update({ "system.subStats.fitness.value": actor.source.subStats.fitness.value + 1 });
  const before = structuredClone([actor.source.stats, actor.source.subStats]);
  const run = await reopen(actor);
  assert.equal((await run.app._prepareContext()).creationReady, true);
  await finish(run);
  assert.deepEqual([actor.source.stats, actor.source.subStats], before);
});

test("an Active Effect is not saved into the stats by a rerun", async () => {
  const actor = await finish(wizard());
  const prepare = actor.prepare.bind(actor);
  actor.prepare = () => { prepare(); actor.system.stats.power.value += 1; actor.system.skills.athletics.rank += 1; };
  actor.prepare();
  const before = structuredClone([actor.source.stats.power.value, actor.source.skills.athletics.rank]);
  await finish(await reopen(actor));
  await finish(await reopen(actor));
  assert.deepEqual([actor.source.stats.power.value, actor.source.skills.athletics.rank], before);
});

test("an expertise stops at the cap, and unchanged ranks are not written again", async () => {
  const run = wizard();
  run.state.skillSpend = {};
  run.state.expertises = [{ skill: "athletics", name: "Climbing", points: 6 }];
  for (let click = 0; click < 4; click += 1) await action(run.app, "adjustExpertise", { index: "0", delta: "1" });
  assert.equal(run.state.expertises[0].points, 7);

  const actor = await finish(wizard());
  const written = [];
  const update = actor.update.bind(actor);
  actor.update = (changes, options) => { written.push(...Object.keys(changes)); return update(changes, options); };
  await finish(await reopen(actor));
  assert.ok(!written.some((key) => /^system\.skills\..+\.rank$/.test(key)), written.join());
});

test("too many points in one skill are refused before anything is written", async () => {
  const actor = await finish(wizard());
  actor.add([itemData("breakthroughs", "Skill Training"), itemData("classes", "Mage")]);
  actor.prepare();
  await owns(actor, "Mage")[0].update({ "system.abilitiesUnlocked": 3, "system.choices.skills0": Array(5).fill("skills.magic") });
  const run = await reopen(actor);
  run.state.skillSpend = { magic: 11 };
  run.state.skillPoints = 11;
  const items = actor.items.size;
  let warned = 0;
  globalThis.ui.notifications.warn = () => { warned += 1; };
  const user = globalThis.game.user;
  globalThis.game.user = { ...user, isGM: false };
  await action(run.app, "finish", {});
  globalThis.game.user = user;
  assert.equal(warned, 1);
  assert.equal(actor.items.size, items);
});

test("a hand-added racial ability is not doubled by reruns", async () => {
  const actor = new LyrianActor({ items: [itemData("player-abilities", "Fight or Flight")] });
  await finish(wizard(actor));
  for (let pass = 0; pass < 3; pass += 1) {
    await finish(await reopen(actor));
    assert.equal(owns(actor, "Fight or Flight").length, 1, `run ${pass + 1}`);
  }
});

test("a double click applies once", async () => {
  const run = wizard();
  for (const pool of (await run.app._prepareContext()).raceSkillPools) {
    run.state.raceSkillSpend[pool.race.id] = { [pool.skills[0].key]: pool.points };
  }
  await Promise.all([action(run.app, "finish", {}), action(run.app, "finish", {})]);
  assert.equal(owns(run.actor, "Fighter").length, 1);
  assert.equal(run.actor.system.exp.spent, 100);
});

test("relics without a price can't be picked", async () => {
  const run = wizard();
  const context = await run.app._prepareContext();
  const unpriced = context.equipment.filter((entry) => entry.noPrice);
  assert.deepEqual(unpriced.map((entry) => entry.name).sort(),
    ["Adjustable Lens Refractor Gun", "Aerial Staff (Custom Model)", "Armorsmithing Materials", "Ghostblade",
      "Memory Bubble", "Polaris Pair", "Refractor Gun", "Timeworn Katana"]);
  assert.ok(unpriced.every((entry) => entry.locked));
  globalThis.ui.notifications.warn = () => {};
  await action(run.app, "toggleEquipment", { key: unpriced[0].key, cost: "0" });
  assert.deepEqual(run.state.equipmentIds, []);
});

test("a skill point put in an expertise is two ranks of it, and a rerun replaces it", async () => {
  const run = wizard();
  run.state.skillSpend = { athletics: 8 };
  run.input("newExpertise.skill", "athletics");
  run.input("newExpertise.name", "Climbing");
  await action(run.app, "addExpertise", {});
  await action(run.app, "adjustExpertise", { index: "0", delta: "1" });
  await action(run.app, "adjustExpertise", { index: "0", delta: "1" });
  assert.equal((await run.app._prepareContext()).skillPointsLeft, 0);
  const actor = await finish(run);
  const list = () => actor.system.skills.athletics.expertises.map(({ name, rank }) => ({ name, rank }));
  assert.deepEqual(list(), [{ name: "Climbing", rank: 4 }]);
  const again = wizard(actor);
  again.state.expertises = [];
  again.state.skillSpend = { athletics: 10 };
  await finish(again);
  assert.deepEqual(list(), []);
});

test("a Spiderfolk needs Arachne for Fast Movement, and a hybrid is not only a human", async () => {
  const run = wizard();
  run.input("raceId", find("races", "Chimera")._id);
  run.input("ancestryId", find("races", "Spiderfolk")._id);
  const row = async (name) => (await run.app._prepareContext()).breakthroughs.find((entry) => entry.name === name);
  assert.equal((await row("Fast Movement (Centaur)")).locked, true);
  run.state.breakthroughIds = [find("breakthroughs", "Arachne (Spiderfolk)")._id];
  assert.equal((await row("Fast Movement (Centaur)")).locked, false);
  run.input("ancestryId", find("races", "Centaur")._id);
  run.state.breakthroughIds = [];
  assert.equal((await row("Fast Movement (Centaur)")).locked, false);
});

test("training gives EXP for an Interlude Point instead of spending it", async () => {
  const actor = hero();
  await actor.update({ "system.interlude.points": 1 });
  const total = actor.system.exp.total;
  globalThis.ChatMessage = { create: async () => {}, getSpeaker: () => ({}) };
  assert.equal(await actor.train(), true);
  assert.equal(actor.system.exp.total, total + LYRIAN.progression.trainExp);
  assert.equal(actor.system.interlude.points, 0);
  globalThis.ui.notifications.warn = () => {};
  assert.equal(await actor.train(), false);
});

test("an ability added by hand outlives a class level that also taught it, and a typed race stays", async () => {
  const fighter = itemData("classes", "Fighter");
  fighter.system.abilitiesUnlocked = 2;
  const link = fighter.system.relationships._links.find((entry) =>
    entry.stableId === fighter.system.relationships.abilities[0]);
  const actor = hero(itemData("player-abilities", link.name), fighter);
  await actor.update({ "system.details.race": "Homebrew Elf" });
  await actor.syncProgressionFeatures();
  assert.equal(owns(actor, link.name).length, 1);
  await owns(actor, "Fighter")[0].update({ "system.abilitiesUnlocked": 1 });
  await actor.syncProgressionFeatures();
  assert.equal(owns(actor, link.name).length, 1);
  assert.equal(actor.system.details.race, "Homebrew Elf");
});

test("the class level box on the item sheet is the GM's once a character owns the class", () => {
  const body = readFileSync("templates/item/body.hbs", "utf8");
  assert.match(body, /name="system\.abilitiesUnlocked"[^>]*\{\{#if item\.actor\}\}\{\{#unless isGM\}\}disabled/);
});
