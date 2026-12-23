import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { Collection, installFoundryStub, makeItem } from "./fixtures/foundry-stub.mjs";

/**
 * The player's seven-item bug list: proficiencies reaching the inventory,
 * buying several of anything, the skill fold, the Mirane box, a clearer skill
 * and class step, and breakthroughs that do what they say. The wizard is run
 * for real here, against the shipped compendium content.
 */
const restore = installFoundryStub();
test.after(restore);

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), "utf8");
const content = (...files) => files.flatMap((file) => JSON.parse(read("content", `${file}.json`)));

const setPath = (target, dotted, value) => {
  const keys = dotted.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] ??= {};
  node[keys.at(-1)] = value;
};

const { LyrianCharacter, LyrianNPC } = await import("../module/data/actor.mjs");
const ItemModels = await import("../module/data/item.mjs");
const MODELS = {
  class: ItemModels.LyrianClass, race: ItemModels.LyrianRace, breakthrough: ItemModels.LyrianBreakthrough,
  ability: ItemModels.LyrianAbility, weapon: ItemModels.LyrianWeapon, armor: ItemModels.LyrianArmor,
  gear: ItemModels.LyrianGear
};

/** An Actor that really stores what it is told, so a whole run can be checked. */
class StatefulActor {
  constructor({ type = "character", name = "Hero", items = [] } = {}) {
    Object.assign(this, { id: "hero", _id: "hero", type, name, uuid: "Actor.hero", flags: {}, isOwner: true });
    this.items = new Collection();
    this.source = {};
    this.sheet = { render() {} };
    this.add(items);
    this.prepare();
  }
  getFlag(scope, key) { return this.flags?.[scope]?.[key]; }
  testUserPermission() { return true; }
  getRollData() { return { ...this.system }; }
  prepare() {
    this.system = new (this.type === "character" ? LyrianCharacter : LyrianNPC)(this.source, { parent: this });
    this.source = structuredClone(this.system._source);
    for (const item of this.items) {
      item.system = new MODELS[item.type](item.stored, { parent: item });
      item.system.prepareBaseData();
      item.system.prepareDerivedData();
    }
    this.system.prepareBaseData();
    this.system.prepareDerivedData();
  }
  add(list) {
    return list.map((data) => {
      const item = makeItem(MODELS[data.type], { ...data, flags: data.flags ?? {} });
      item.stored = structuredClone(item._source.system);
      Object.assign(item, { parent: this, actor: this, isOwned: true });
      item.toObject = () => ({ name: item.name, type: item.type, flags: structuredClone(item.flags), system: structuredClone(item.stored) });
      item.update = async (changes) => { this.patch(item, changes); this.prepare(); return item; };
      this.items.set(item.id, item);
      return item;
    });
  }
  patch(item, changes) {
    for (const [key, value] of Object.entries(changes)) {
      if (key.startsWith("system.")) setPath(item.stored, key.slice(7), value);
      else if (key.startsWith("flags.")) setPath(item, key, value);
    }
  }
  async update(changes) {
    for (const [key, value] of Object.entries(changes)) {
      if (key.startsWith("system.")) setPath(this.source, key.slice(7), value);
      else setPath(this, key, value);
    }
    this.prepare();
    return this;
  }
  async createEmbeddedDocuments(_type, list) { const made = this.add(list); this.prepare(); return made; }
  async deleteEmbeddedDocuments(_type, ids) { for (const id of ids) this.items.delete(id); this.prepare(); }
  async updateEmbeddedDocuments(_type, list) {
    for (const { _id, ...changes } of list) this.patch(this.items.get(_id), changes);
    this.prepare();
  }
}
globalThis.Actor = StatefulActor;
const { LyrianActor } = await import("../module/documents/actor.mjs");
const { LyrianCharacterCreation, applyCreationInput } = await import("../module/apps/character-creation.mjs");
const { evaluateItemRequirements } = await import("../module/rules/requirements.mjs");

const PACKS = {
  races: content("races-01"), classes: content("classes-01", "classes-02"),
  breakthroughs: content("breakthroughs-01"), weapons: content("weapons-01"),
  "armor-shields": content("armor-shields-01"), consumables: content("consumables-01"),
  "gear-kits": content("gear-kits-01"), "player-abilities": []
};
const { readdirSync } = await import("node:fs");
PACKS["player-abilities"] = content(...readdirSync(path.join(ROOT, "content"))
  .filter((file) => file.startsWith("player-abilities")).map((file) => file.replace(".json", "")));

const asDocument = (entry) => entry && ({
  ...entry, id: entry._id,
  getFlag: (scope, key) => entry.flags?.[scope]?.[key],
  toObject: () => structuredClone(entry)
});
globalThis.game.packs = new Map(Object.entries(PACKS).map(([name, entries]) => [`lyrian-chronicles.${name}`, {
  // Only the fields asked for, as a real compendium index gives.
  getIndex: async ({ fields = [] } = {}) => entries.map((entry) => ({
    _id: entry._id, name: entry.name, img: entry.img,
    system: Object.fromEntries(fields.filter((field) => field.startsWith("system."))
      .map((field) => field.slice(7)).filter((field) => field in entry.system)
      .map((field) => [field, structuredClone(entry.system[field])]))
  })),
  getDocument: async (id) => asDocument(entries.find((entry) => entry._id === id))
}]));
globalThis.fromUuid = async (uuid) => {
  const [, , pack, , id] = uuid.split(".");
  return asDocument(PACKS[pack]?.find((entry) => entry._id === id)) ?? null;
};
globalThis.foundry.utils.setProperty = setPath;

const find = (pack, name) => {
  const entry = PACKS[pack].find((candidate) => candidate.name === name);
  assert.ok(entry, `${pack} has "${name}"`);
  return entry;
};
const itemData = (pack, name) => {
  const { _id, ...data } = structuredClone(find(pack, name));
  return data;
};
const owns = (actor, name) => actor.items.filter((item) => item.name === name);
const action = (app, name, dataset) =>
  LyrianCharacterCreation.DEFAULT_OPTIONS.actions[name].call(app, {}, { dataset });

/** A wizard one click from done: Bearfolk Chimera, one class, all points spent. */
function wizard(actor = new LyrianActor()) {
  const app = new LyrianCharacterCreation(actor);
  app.render = () => app;
  app.close = async () => app;
  const input = (name, value, checked) => applyCreationInput(app.creationState, { name, value, checked });
  input("raceId", find("races", "Chimera")._id);
  input("ancestryId", find("races", "Bearfolk")._id);
  input("classPick", find("classes", "Fighter")._id, true);
  [["power", 5], ["focus", 4], ["agility", 4], ["toughness", 3]]
    .forEach(([key], index) => input(`mainAssign.${key}`, String(globalMain[index])));
  Object.keys(LYRIAN.subStats).forEach((key, index) => input(`subAssign.${key}`, String(LYRIAN.subStatArray[index])));
  app.creationState.skillSpend = { athletics: app.creationState.skillPoints };
  return { app, actor, input, state: app.creationState };
}
const { LYRIAN } = await import("../module/config.mjs");
const globalMain = LYRIAN.mainStatArray;

async function finish(run) {
  const context = await run.app._prepareContext();
  for (const pool of context.raceSkillPools) {
    run.state.raceSkillSpend[pool.race.id] = { [pool.skills[0].key]: pool.points };
  }
  const warnings = [];
  globalThis.ui.notifications.warn = (message) => warnings.push(message);
  await action(run.app, "finish", {});
  assert.deepEqual(warnings, []);
  assert.equal(run.actor.getFlag("lyrian-chronicles", "characterCreation")?.applied, true);
  return run.actor;
}

/* ---- 1. Proficiency ------------------------------------------------------ */

test("adding or losing a proficiency changes the weapons and armour carried", async () => {
  const actor = new LyrianActor({ items: [
    { type: "weapon", name: "Bow", system: { group: "bow", proficient: false } },
    { type: "armor", name: "Plate", system: { category: "heavy", proficient: false } }
  ] });
  const [bow, plate] = [...actor.items];
  assert.equal(bow.system.proficient, false);
  assert.equal(plate.system.proficient, false);
  await actor.update({ "system.proficiencies.weapons": ["Bow"], "system.proficiencies.armor": ["Heavy Armor"] });
  assert.equal(bow.system.proficient, true);
  assert.equal(plate.system.proficient, true);
  assert.equal(bow.stored.proficient, false, "worked out, never saved on the item");
  await actor.update({ "system.proficiencies.weapons": [], "system.proficiencies.armor": [] });
  assert.equal(bow.system.proficient, false);
  assert.equal(plate.system.proficient, false);
});

/* ---- 2. Buying several --------------------------------------------------- */

const swordKey = () => `weapons:${find("weapons", PACKS.weapons.find((entry) =>
  /^\D*\d/.test(String(entry.system.cost)) && Number.parseInt(String(entry.system.cost).replace(/\D/g, ""), 10) <= 500).name)._id}`;

test("two swords are two items and both are paid for; a rerun charges only the extra", async () => {
  const run = wizard();
  const key = swordKey();
  run.state.equipmentIds = [key];
  run.state.equipmentQty = { [key]: 2 };
  const context = await run.app._prepareContext();
  const row = context.selectedEquipment[0];
  assert.equal(row.quantity, 2);
  assert.equal(row.canLower, true);
  const actor = await finish(run);
  assert.equal(actor.items.filter((item) => item.type === "weapon").length, 2);
  assert.equal(actor.system.clim, 3000 - row.cost * 2);

  const again = wizard(actor);
  again.state.equipmentIds = [key];
  again.state.equipmentQty = { [key]: 3 };
  await finish(again);
  assert.equal(actor.items.filter((item) => item.type === "weapon").length, 3);
  assert.equal(actor.system.clim, 3000 - row.cost * 3);
});

/* ---- 3. The skill fold --------------------------------------------------- */

test("a folded skill group's box shrinks instead of filling its grid row", () => {
  const rule = read("styles", "lyrian.css").match(/\.lyr-skill-groups\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /align-items:\s*start/);
});

/* ---- 4. Mirane ----------------------------------------------------------- */

test("the Mirane box shows on every step", () => {
  const template = read("templates", "apps", "character-creation.hbs");
  assert.ok(template.indexOf('name="mirane"') > 0);
  assert.ok(template.indexOf('name="mirane"') < template.indexOf('{{#if (eq state.step "race")}}'));
});

test("Mirane gives 1000 Clim and one free kit, once, and takes the Clim back when unticked", async () => {
  const run = wizard();
  run.input("mirane", "on", true);
  const actor = await finish(run);
  assert.equal(actor.system.clim, 4000);
  assert.equal(owns(actor, "Adventurer's Kit").length, 1);
  assert.equal(owns(actor, "Adventurer's Kit")[0].system.quantity, 1);

  const same = wizard(actor);
  assert.equal(same.state.mirane, true, "the box remembers");
  await finish(same);
  assert.equal(actor.system.clim, 4000);
  assert.equal(owns(actor, "Adventurer's Kit")[0].system.quantity, 1);

  const off = wizard(actor);
  off.input("mirane", "on", false);
  await finish(off);
  assert.equal(actor.system.clim, 3000);
});

test("Mirane locks its restricted classes and breakthroughs, and catches one already picked", async () => {
  const run = wizard();
  const touched = find("breakthroughs", "Touched by Death")._id;
  run.state.breakthroughIds = [touched];

  run.input("mirane", "on", true);
  const context = await run.app._prepareContext();
  assert.equal(context.breakthroughs.find((entry) => entry.id === touched).barred, true);
  assert.equal(context.creationChecks.find((check) => check.key === "breakthroughRequirements").complete, false);
  const classes = context.classGroups.flatMap((group) => group.classes);
  for (const name of LYRIAN.mirane.restrictedClasses) {
    assert.equal(classes.find((entry) => entry.name === name)?.barred, true, name);
  }
});

/* ---- 5 and 6. Skills, stats and classes ---------------------------------- */

test("skills are grouped by sub stat and show what is really rolled", async () => {
  const run = wizard();
  run.state.skillSpend = { athletics: 3 };
  const context = await run.app._prepareContext();
  assert.deepEqual(context.skillGroups.map((group) => group.key), Object.keys(LYRIAN.subStats));
  assert.equal(context.skillGroups.flatMap((group) => group.skills).length, Object.keys(LYRIAN.skills).length);
  const fitness = context.skillGroups.find((group) => group.key === "fitness");
  const athletics = fitness.skills.find((skill) => skill.key === "athletics");
  assert.equal(athletics.total, fitness.base + 3 + athletics.racial);
  const lang = JSON.parse(read("lang", "en.json"));
  for (const skill of context.skills) assert.ok(lang[skill.hint], skill.hint);
  for (const stat of [...context.mainStats, ...context.subStats]) assert.ok(lang[stat.hint], stat.hint);
  await action(run.app, "clearSkills", {});
  assert.deepEqual(run.state.skillSpend, {});
});

test("every stat value can always be picked: a taken one swaps", () => {
  const state = { mainAssign: {}, subAssign: {} };
  const [first, second] = LYRIAN.subStatArray;
  applyCreationInput(state, { name: "subAssign.fitness", value: String(first) });
  applyCreationInput(state, { name: "subAssign.reason", value: String(second) });
  applyCreationInput(state, { name: "subAssign.reason", value: String(first) });
  assert.deepEqual(state.subAssign, { fitness: second, reason: first });
});

test("a class lists its abilities by level and is added and removed with its button", async () => {
  const run = wizard();
  const mage = find("classes", "Mage");
  let context = await run.app._prepareContext();
  const row = context.classGroups.flatMap((group) => group.classes).find((entry) => entry.id === mage._id);
  assert.deepEqual(row.abilities.map((ability) => ability.level), [1, 2, 4, 6, 8]);
  await action(run.app, "toggleClass", { id: mage._id });
  assert.ok(run.state.classPicks.some((pick) => pick.id === mage._id));
  await action(run.app, "toggleClass", { id: mage._id });
  assert.ok(!run.state.classPicks.some((pick) => pick.id === mage._id));
  assert.ok(context.classRoles.includes("Striker"));
});

/* ---- 7. Breakthroughs ---------------------------------------------------- */

const withBreakthroughs = (...names) => new LyrianActor({
  items: names.map((name) => itemData("breakthroughs", name))
});

test("every effect in the table belongs to a shipped breakthrough", async () => {
  const { BREAKTHROUGH_EFFECTS, ELEMENTAL_MASTERIES } = await import("../module/rules/breakthrough-effects.mjs");
  const shipped = new Set(PACKS.breakthroughs.map((entry) => entry.system.stableId));
  for (const id of [...Object.keys(BREAKTHROUGH_EFFECTS), LYRIAN.richParents.stableId, LYRIAN.slowStarter.stableId]) {
    assert.ok(shipped.has(id), id);
  }
  for (const [key, { documentId }] of Object.entries(ELEMENTAL_MASTERIES)) {
    const ability = PACKS["player-abilities"].find((entry) => entry._id === documentId);
    assert.equal(ability?.system.stableId, `ability--elemental-mastery-${key}`);
  }
});

test("fixed bonuses apply while the breakthrough is owned", async () => {
  const plain = new LyrianActor();
  const actor = withBreakthroughs("Wide Circuits I", "Wide Circuits IV", "Wide Circuits IV", "On the draw",
    "Organized Inventory", "Organized Inventory II", "Fast Movement (Centaur)");
  assert.equal(actor.system.mana.max, plain.system.mana.max + 3);
  assert.equal(actor.system.initiative.value, plain.system.initiative.value + 1);
  assert.equal(actor.system.burdenLimit, 12);
  assert.equal(actor.system.movement.total, plain.system.movement.total + 5);
  await actor.deleteEmbeddedDocuments("Item", [...actor.items].map((item) => item.id));
  assert.equal(actor.system.mana.max, plain.system.mana.max);
  assert.equal(actor.system.burdenLimit, 10);
});

test("trainings add the stat and skills picked, per copy, and nothing before the pick", async () => {
  const actor = withBreakthroughs("Primary Stat Training", "Primary Stat Training", "Universal Training");
  const base = actor.system.stats.power.total;
  const [one, two, universal] = [...actor.items];
  await one.update({ "system.choices.mainStat": ["power"] });
  await two.update({ "system.choices.mainStat": ["power"] });
  assert.equal(actor.system.stats.power.total, base + 2);
  const athletics = actor.system.skills.athletics.total;
  const magic = actor.system.skills.magic.total;
  await universal.update({
    "system.choices.subStat": ["reason"], "system.choices.skill": ["athletics", "athletics", "magic", "", "constructor"]
  });
  assert.equal(actor.system.skills.athletics.total, athletics + 2);
  assert.equal(actor.system.skills.magic.total, magic + 2, "one point and +1 Reason");
});

test("size breakthroughs change size and do not overwrite the saved one", () => {
  const actor = withBreakthroughs("Large Specimen (Nio, Bullfolk, Bearfolk or Male Oni)");
  assert.equal(actor.system.size, "large");
  assert.equal(actor.source.size, "medium");
});

test("Kit Expert takes 2 off one kit and never more than it weighs", () => {
  const kit = (burden, quantity = 1) => ({ type: "gear", name: "Kit", system: { isKit: true, burden, quantity } });
  const burden = (...items) => new LyrianActor({ items: [...items, itemData("breakthroughs", "Kit Expert")] }).system.burden;
  assert.equal(burden(kit(3), kit(3)), 4);
  assert.equal(burden(kit(1, 2)), 1);
  assert.equal(burden(), 0);
});

test("a breakthrough teaches its ability and removing it takes the ability away", async () => {
  const actor = withBreakthroughs("Racial Flight", "Elemental Affinity");
  const affinity = owns(actor, "Elemental Affinity")[0];
  await affinity.update({ "system.choices.element": ["wind"] });
  await actor.syncProgressionFeatures();
  await actor.syncProgressionFeatures();
  assert.deepEqual(actor.items.filter((item) => item.type === "ability").map((item) => item.name).sort(),
    ["Elemental Mastery: Wind", "Flight"]);
  await actor.deleteEmbeddedDocuments("Item", [owns(actor, "Racial Flight")[0].id]);
  await actor.syncProgressionFeatures();
  assert.equal(owns(actor, "Flight").length, 0);
});

test("a change made during a sync pass is not missed", async () => {
  const actor = withBreakthroughs("Racial Flight");
  const first = actor.syncProgressionFeatures();
  actor.items.delete(owns(actor, "Racial Flight")[0].id);
  await Promise.all([first, actor.syncProgressionFeatures()]);
  assert.equal(owns(actor, "Flight").length, 0);
});

test("armour training makes the armour proficient and opens the next training", async () => {
  const actor = withBreakthroughs("Light Armor Training", "Medium Armor Training");
  actor.add([{ type: "armor", name: "Leather", system: { category: "light", proficient: false } }]);
  actor.prepare();
  assert.equal(owns(actor, "Leather")[0].system.proficient, true);
  const heavy = itemData("breakthroughs", "Heavy Armor Training");
  assert.equal((await evaluateItemRequirements(actor, heavy)).status, "pass");
  assert.equal((await evaluateItemRequirements(new LyrianActor(), heavy)).status, "fail");
});

test("weapon trainings each get their own pick", async () => {
  const { collectActorProficiencies } = await import("../module/rules/proficiencies.mjs");
  const actor = withBreakthroughs("Weapon Training", "Weapon Training", "Speciality Weapon Training", "Language Training");
  const choices = collectActorProficiencies(actor).sources.flatMap((source) => source.choices);
  assert.equal(new Set(choices.map((choice) => choice.id)).size, 4);
  assert.ok(!choices[0].options.includes("Whip"));
  assert.ok(choices.find((choice) => /special/.test(choice.id)).options.includes("Whip"));
  await actor.update({ [`system.proficiencyChoiceSelections`]: { [choices[0].id]: ["Bow"] } });
  assert.ok(collectActorProficiencies(actor).groups.weapons.some((entry) => entry.name === "Bow"));
});

test("sheet requirement checks follow the rulebook's wording", async () => {
  const check = async (races, pack, name, breakthroughs = []) => {
    const actor = new LyrianActor({ items: [
      ...races.map((race) => itemData("races", race)), ...breakthroughs.map((entry) => itemData("breakthroughs", entry))
    ] });
    return (await evaluateItemRequirements(actor, itemData(pack, name))).status;
  };
  assert.equal(await check(["Fae", "Willo Wisp"], "breakthroughs", "Racial Flight"), "pass");
  assert.equal(await check(["Youkai", "Raijin"], "breakthroughs", "Become Lightning (Raijin)"), "pass");
  assert.equal(await check(["Youkai", "Kitsune"], "breakthroughs", "Become Lightning (Raijin)"), "fail");
  assert.equal(await check(["Fae", "Pixie"], "breakthroughs", "Become Wind (Sylph)"), "fail");
  assert.notEqual(await check(["Fae", "Pixie"], "breakthroughs", "Rapid Flash (High Fae)"), "pass");
  assert.equal(await check(["Chimera", "Spiderfolk"], "breakthroughs", "Fast Movement (Centaur)"), "fail");
  assert.equal(await check(["Chimera", "Spiderfolk"], "breakthroughs", "Fast Movement (Centaur)", ["Arachne (Spiderfolk)"]), "pass");
  assert.equal(await check(["Chimera", "Centaur"], "breakthroughs", "Fast Movement (Centaur)"), "pass");
  for (const race of ["Bullfolk", "Bearfolk"]) {
    assert.equal(await check(["Chimera", race], "breakthroughs", "Large Specimen (Nio, Bullfolk, Bearfolk or Male Oni)"), "pass", race);
  }
  for (const race of ["Phoenix", "Mothfolk", "Lizardfolk", "Sylph"]) {
    assert.equal(await check([race], "breakthroughs", "Racial Flight"), "pass", race);
  }
  assert.equal(await check([], "breakthroughs", "Touched by Death"), "manual");
  assert.equal(await check([], "breakthroughs", "Rich Parents"), "fail");
  const ascended = PACKS.classes.find((entry) => /^any class mastered\.?$/i.test(String(entry.system.requirements).replace(/<[^>]+>/g, "").trim()));
  assert.ok(ascended);
  assert.equal(await check([], "classes", ascended.name), "fail");
  assert.equal(await check([], "classes", ascended.name, ["Early Ascension"]), "pass");
});

test("Rich Parents and Slow Starter pay out in the wizard, once", async () => {
  const run = wizard();
  run.state.breakthroughIds = [find("breakthroughs", "Rich Parents")._id];
  const actor = await finish(run);
  assert.equal(actor.system.clim, 6000);
  const again = wizard(actor);
  again.state.breakthroughIds = [find("breakthroughs", "Slow Starter")._id];
  assert.equal((await again.app._prepareContext()).expBudget, LYRIAN.progression.startingClassExp - 200);
  await finish(again);
  assert.equal(actor.system.clim, 3000);
  assert.equal(owns(actor, "Rich Parents").length, 0, "a dropped creation pick goes");
  assert.equal(owns(actor, "Slow Starter").length, 1);
});

test("a repeatable breakthrough can be taken twice in the wizard and survives a rerun", async () => {
  const run = wizard();
  const id = find("breakthroughs", "Skill Training")._id;
  run.state.breakthroughIds = [id];
  await action(run.app, "adjustBreakthrough", { id, delta: "1" });
  assert.equal((await run.app._prepareContext()).breakthroughExpLeft, LYRIAN.progression.startingBreakthroughExp - 50);
  const actor = await finish(run);
  assert.equal(owns(actor, "Skill Training").length, 2);
  assert.equal(actor.system.exp.outsideCore, 50);
  await owns(actor, "Skill Training")[0].update({ "system.choices.skill": ["athletics"] });
  const again = wizard(actor);
  again.state.breakthroughIds = [id];
  await finish(again);
  assert.equal(owns(actor, "Skill Training").length, 1);
  assert.deepEqual(owns(actor, "Skill Training")[0].system.choices.skill, ["athletics"]);
  assert.equal(actor.system.exp.outsideCore, 25);
});

test("reopening the wizard keeps the breakthroughs, their choices and the Clim", async () => {
  const run = wizard();
  run.state.breakthroughIds = [find("breakthroughs", "Rich Parents")._id];
  const actor = await finish(run);
  const again = wizard(actor);
  await finish(again);
  assert.equal(owns(actor, "Rich Parents").length, 1);
  assert.equal(actor.system.clim, 6000);
});

test("an older character's unmarked copy is counted once, run after run", async () => {
  const id = find("breakthroughs", "Skill Training")._id;
  const actor = withBreakthroughs("Skill Training");
  for (let pass = 0; pass < 3; pass += 1) {
    const run = wizard(actor);
    run.state.breakthroughIds = [id];
    run.state.breakthroughQty = { [id]: 2 };
    await finish(run);
    assert.equal(owns(actor, "Skill Training").length, 2, `run ${pass + 1}`);
  }
});

test("an ability added by hand outlives a refused breakthrough", async () => {
  const actor = withBreakthroughs("Racial Flight");
  actor.add([itemData("player-abilities", "Flight")]);
  await actor.syncProgressionFeatures();
  assert.equal(owns(actor, "Flight").length, 1);
  await actor.deleteEmbeddedDocuments("Item", [owns(actor, "Racial Flight")[0].id]);
  await actor.syncProgressionFeatures();
  assert.equal(owns(actor, "Flight").length, 1);
});

test("toggling Mirane on an empty purse makes no money", async () => {
  const run = wizard();
  run.input("mirane", "on", true);
  const actor = await finish(run);
  await actor.update({ "system.clim": 0 });
  for (const ticked of [false, true, false, true]) {
    const next = wizard(actor);
    next.input("mirane", "on", ticked);
    await finish(next);
    assert.equal(actor.system.clim, 0);
  }
});
