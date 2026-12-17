import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  EQUIPMENT_CATEGORIES,
  MAX_EQUIPMENT_QUANTITY,
  breakthroughProfile,
  breakthroughRequirementState,
  equipmentQuantity,
  isStackablePack
} from "../module/rules/creation-picks.mjs";
import { evaluateRequirement } from "../module/rules/requirements.mjs";

/**
 * The creation wizard's breakthrough requirement locks and stackable
 * equipment quantities: the pure helpers, the requirement checker run the way
 * the wizard runs it against the shipped compendium content, and the
 * equipment plan that charges Clim per unit bought.
 */

const ROOT = path.resolve(import.meta.dirname, "..");

// The equipment plan lives in the wizard module, which extends ApplicationV2.
globalThis.foundry = {
  applications: {
    api: {
      ApplicationV2: class {
        get state() { return 0; }
      },
      HandlebarsApplicationMixin: (Base) => class extends Base {
        constructor(options) {
          super();
          this.options = options;
        }
      }
    }
  }
};
globalThis.game = {
  i18n: { localize: (key) => key, format: (key) => key },
  packs: new Map()
};
const { wizardEquipmentPlan } = await import("../module/apps/character-creation.mjs");

const content = (file) => JSON.parse(readFileSync(path.join(ROOT, "content", file), "utf8"));
const BREAKTHROUGHS = content("breakthroughs-01.json");
const CLASSES = [...content("classes-01.json"), ...content("classes-02.json")];
const RACES = content("races-01.json");
const RACE_NAMES = RACES.map((entry) => entry.name);
const RACE_FAMILIES = Object.fromEntries(RACES
  .filter((entry) => entry.system.raceKind === "ancestry")
  .map((entry) => [entry.name, entry.system.primaryRace]));
const CLASS_CATALOG = CLASSES.map((entry) => ({ name: entry.name, tier: Number(entry.system.tier) || 1 }));

function breakthrough(name) {
  const entry = BREAKTHROUGHS.find((candidate) => candidate.name === name);
  assert.ok(entry, `content has the breakthrough "${name}"`);
  return entry;
}

function classTier(name) {
  const entry = CLASSES.find((candidate) => candidate.name === name);
  assert.ok(entry, `content has the class "${name}"`);
  return Math.max(1, Number(entry.system.tier) || 1);
}

/**
 * Check one breakthrough the way _breakthroughRequirementStates and the
 * breakthrough step do: the catalog leaves the breakthrough itself out, the
 * actor owns the other chosen breakthroughs, and it is character creation.
 */
function wizardState(name, { races = [], chosen = [], classes = [] } = {}) {
  const entry = breakthrough(name);
  const result = evaluateRequirement(entry.system.requirements, {
    atCharacterCreation: true,
    catalog: {
      classes: CLASS_CATALOG,
      breakthroughs: BREAKTHROUGHS.filter((other) => other._id !== entry._id).map((other) => other.name),
      races: RACE_NAMES
    },
    actor: {
      classes: classes.map(([className, level]) => ({ name: className, tier: classTier(className), level })),
      breakthroughs: chosen.filter((other) => other !== name).map((other) => breakthrough(other).name),
      races
    }
  });
  const profile = breakthroughProfile(entry, {
    raceNames: RACE_NAMES, raceFamilies: RACE_FAMILIES, characterRaces: races
  });
  return { result, profile, state: breakthroughRequirementState(result, profile, entry.system.requirements) };
}

const SLIMEFOLK = ["Chimera", "Slimefolk"];
const KITSUNE = ["Youkai", "Kitsune"];
const ids = (checks) => checks.map((check) => check.id);
const check = (id, status) => ({ id, labelKey: "x", labelData: {}, status });

/* -------------------------------------------- */
/*  breakthroughRequirementState                 */
/* -------------------------------------------- */

test("breakthroughRequirementState: an empty call is open and needs no GM check", () => {
  assert.deepEqual(breakthroughRequirementState(), {
    locked: false, wrongRace: false, races: [], blockers: [], warnings: [], manual: false
  });
});

test("breakthroughRequirementState: a racial pick for another race is locked and names that race", () => {
  const races = ["Raijin"];
  const state = breakthroughRequirementState({ status: "pass", checks: [] },
    { racial: true, forYou: false, races }, "Must be a Raijin Youkai.");
  assert.equal(state.locked, true);
  assert.equal(state.wrongRace, true);
  assert.deepEqual(state.races, ["Raijin"]);
  assert.notEqual(state.races, races, "the race list is a copy");
  assert.deepEqual(state.blockers, []);
});

test("breakthroughRequirementState: a racial pick for your race, or a general one, is not a race lock", () => {
  const mine = breakthroughRequirementState({ status: "pass", checks: [] },
    { racial: true, forYou: true, races: ["Raijin"] });
  assert.equal(mine.locked, false);
  assert.equal(mine.wrongRace, false);
  assert.deepEqual(mine.races, []);
  const general = breakthroughRequirementState({ status: "pass", checks: [] },
    { racial: false, forYou: false, races: [] });
  assert.equal(general.locked, false);
});

test("breakthroughRequirementState: a failed class or breakthrough check locks a failed result", () => {
  for (const id of ["class:named:cavalier", "breakthrough:wide circuits ii", "class:any-mastered"]) {
    const failing = check(id, "fail");
    const state = breakthroughRequirementState({ status: "fail", checks: [failing] }, {}, "Cavalier mastered.");
    assert.equal(state.locked, true, id);
    assert.deepEqual(state.blockers, [failing], id);
    assert.deepEqual(state.warnings, [], id);
    assert.equal(state.manual, false, id);
  }
});

test("breakthroughRequirementState: a failed hard check only locks when the whole result failed", () => {
  // A cross-domain "or" comes back manual with a failed side: the GM decides.
  const failing = check("class:named:knight", "fail");
  const state = breakthroughRequirementState({ status: "manual", checks: [failing] }, {}, "Knight mastered or a Fae.");
  assert.equal(state.locked, false);
  assert.deepEqual(state.blockers, []);
  assert.deepEqual(state.warnings, [failing]);
  assert.equal(state.manual, true);
});

test("breakthroughRequirementState: a race: check is ignored; race comes from the profile", () => {
  const state = breakthroughRequirementState(
    { status: "fail", checks: [check("race:raijin|youkai", "fail")] },
    { racial: true, forYou: true, races: ["Raijin"] },
    "Must be a Raijin Youkai."
  );
  assert.equal(state.locked, false);
  assert.deepEqual(state.blockers, []);
  assert.deepEqual(state.warnings, []);
  assert.equal(state.manual, false);
});

test("breakthroughRequirementState: a proficiency requirement is a GM check, not a lock", () => {
  for (const text of ["You must be proficient with shields.", "<p>Requires <em>proficiency</em> with Katana</p>"]) {
    for (const status of ["pass", "manual"]) {
      const state = breakthroughRequirementState({ status, checks: [] }, {}, text);
      assert.equal(state.locked, false, `${status}: ${text}`);
      assert.equal(state.manual, true, `${status}: ${text}`);
    }
  }
  const failed = breakthroughRequirementState(
    { status: "fail", checks: [check("proficiency:shields", "fail")] }, {}, "You must be proficient with shields."
  );
  assert.equal(failed.locked, false, "a failed proficiency check warns rather than locks");
  assert.deepEqual(ids(failed.warnings), ["proficiency:shields"]);
});

test("breakthroughRequirementState: an ability-or-breakthrough route is not locked but needs the GM", () => {
  const failing = check("breakthrough:racial flight", "fail");
  const state = breakthroughRequirementState({ status: "fail", checks: [failing] }, {},
    "Must have Flight racial ability or Racial Flight breakthrough");
  assert.equal(state.locked, false);
  assert.deepEqual(state.blockers, []);
  assert.deepEqual(state.warnings, [failing]);
  assert.equal(state.manual, true);
});

test("breakthroughRequirementState: a failed spirit core check warns; a failed class beside it still locks", () => {
  const core = check("spirit-core:3000", "fail");
  const alone = breakthroughRequirementState({ status: "fail", checks: [core] }, {}, "3000+ Spirit Core");
  assert.equal(alone.locked, false);
  assert.deepEqual(alone.warnings, [core]);
  assert.equal(alone.manual, true);

  const cls = check("class:named:summoner", "fail");
  const both = breakthroughRequirementState({ status: "fail", checks: [cls, core] }, {}, "Summoner maxed. 3000+ Spirit Core");
  assert.equal(both.locked, true);
  assert.deepEqual(both.blockers, [cls]);
  assert.deepEqual(both.warnings, [core]);
});

test("breakthroughRequirementState: passing checks are neither blockers nor warnings", () => {
  const state = breakthroughRequirementState(
    { status: "pass", checks: [check("class:named:cavalier", "pass"), check("spirit-core:10", "pass")] }, {}, "x"
  );
  assert.deepEqual(state, { locked: false, wrongRace: false, races: [], blockers: [], warnings: [], manual: false });
});

/* -------------------------------------------- */
/*  isStackablePack / equipmentQuantity          */
/* -------------------------------------------- */

test("isStackablePack: consumables and gear kits stack; weapons and armour do not", () => {
  assert.equal(isStackablePack("consumables"), true);
  assert.equal(isStackablePack("gear-kits"), true);
  assert.equal(isStackablePack("weapons"), false);
  assert.equal(isStackablePack("armor-shields"), false);
  assert.equal(isStackablePack(""), false);
  assert.equal(isStackablePack(), false);
  assert.deepEqual(EQUIPMENT_CATEGORIES.filter(({ pack }) => isStackablePack(pack)).map(({ pack }) => pack),
    ["consumables", "gear-kits"]);
});

test("equipmentQuantity: a whole number clamped from 1 to MAX_EQUIPMENT_QUANTITY", () => {
  assert.equal(MAX_EQUIPMENT_QUANTITY, 99);
  const key = "consumables:abc";
  const qty = (value) => equipmentQuantity({ [key]: value }, key, true);
  assert.equal(qty(3), 3);
  assert.equal(qty("4"), 4);
  assert.equal(qty(2.7), 2, "fractions are truncated");
  assert.equal(qty(0), 1);
  assert.equal(qty(-5), 1);
  assert.equal(qty(Number.NaN), 1);
  assert.equal(qty("lots"), 1);
  assert.equal(qty(99), 99);
  assert.equal(qty(500), MAX_EQUIPMENT_QUANTITY);
  assert.equal(qty(Infinity), 1, "a non-finite count falls back to 1, not the cap");
});

test("equipmentQuantity: a missing row or missing table counts as one", () => {
  assert.equal(equipmentQuantity({}, "consumables:abc", true), 1);
  assert.equal(equipmentQuantity(undefined, "consumables:abc", true), 1);
  assert.equal(equipmentQuantity(null, "consumables:abc", true), 1);
  assert.equal(equipmentQuantity(), 1);
});

test("equipmentQuantity: a row that does not stack is always bought once", () => {
  const key = "weapons:sword";
  assert.equal(equipmentQuantity({ [key]: 5 }, key, false), 1);
  assert.equal(equipmentQuantity({ [key]: 500 }, key, isStackablePack("weapons")), 1);
  assert.equal(equipmentQuantity({ [key]: 5 }, key, isStackablePack("gear-kits")), 5);
});

/* -------------------------------------------- */
/*  End to end on the shipped content            */
/* -------------------------------------------- */

test("wizard: Blend In II is locked for a Slimefolk until Blend In is chosen", () => {
  const without = wizardState("Blend In II (Slimefolk)", { races: SLIMEFOLK });
  assert.equal(without.profile.forYou, true);
  assert.equal(without.result.status, "fail");
  assert.equal(without.state.locked, true);
  assert.equal(without.state.wrongRace, false);
  assert.ok(ids(without.state.blockers).every((id) => id.startsWith("breakthrough:")));
  assert.equal(without.state.blockers.length, 1);

  const withBlendIn = wizardState("Blend In II (Slimefolk)", { races: SLIMEFOLK, chosen: ["Blend In (Slimefolk)"] });
  assert.equal(withBlendIn.result.status, "pass");
  assert.equal(withBlendIn.state.locked, false);
  assert.equal(withBlendIn.state.manual, false);
});

test("wizard: Blend In II stays locked for a Kitsune as another race's pick", () => {
  const { state } = wizardState("Blend In II (Slimefolk)", { races: KITSUNE, chosen: ["Blend In (Slimefolk)"] });
  assert.equal(state.locked, true);
  assert.equal(state.wrongRace, true);
  assert.deepEqual(state.races, ["Slimefolk"]);
});

test("wizard: Slime Summoner needs only Animal Summoner mastered, not Summoner too", () => {
  const mastered = wizardState("Slime Summoner", { classes: [["Animal Summoner", 8]] });
  assert.equal(mastered.profile.racial, false, "Slime Summoner is not a Slimefolk pick");
  assert.deepEqual(ids(mastered.result.checks), ["class:named:animal summoner"]);
  assert.equal(mastered.result.status, "pass");
  assert.equal(mastered.state.locked, false);

  const unmastered = wizardState("Slime Summoner", { classes: [["Animal Summoner", 7]] });
  assert.equal(unmastered.state.locked, true);

  const wrongClass = wizardState("Slime Summoner", { classes: [["Summoner", 8]] });
  assert.equal(wrongClass.state.locked, true, "mastering plain Summoner does not count");
});

test("wizard: Deep Connection is locked until Cavalier is mastered", () => {
  const none = wizardState("Deep Connection");
  assert.equal(none.state.locked, true);
  assert.deepEqual(ids(none.state.blockers), ["class:named:cavalier"]);
  assert.equal(wizardState("Deep Connection", { classes: [["Cavalier", 7]] }).state.locked, true);
  assert.equal(wizardState("Deep Connection", { classes: [["Cavalier", 8]] }).state.locked, false);
});

test("wizard: Wide Circuits III needs Wide Circuits II, not itself", () => {
  const base = wizardState("Wide Circuits III", { chosen: ["Wide Circuits III"] });
  assert.deepEqual(ids(base.result.checks), ["breakthrough:wide circuits ii"]);
  assert.equal(base.state.locked, true, "being chosen itself does not meet the requirement");

  const firstOnly = wizardState("Wide Circuits III", { chosen: ["Wide Circuits III", "Wide Circuits I"] });
  assert.equal(firstOnly.state.locked, true, "the first tier is not the second");

  const second = wizardState("Wide Circuits III", { chosen: ["Wide Circuits III", "Wide Circuits II"] });
  assert.equal(second.result.status, "pass");
  assert.equal(second.state.locked, false);
});

test("wizard: Become Lightning (Raijin) is another race's pick for a Kitsune Youkai", () => {
  const kitsune = wizardState("Become Lightning (Raijin)", { races: KITSUNE });
  // The checker's own race check passes on "Youkai"; the profile knows better.
  assert.equal(kitsune.result.status, "pass");
  assert.deepEqual(kitsune.profile.races, ["Raijin"]);
  assert.equal(kitsune.state.locked, true);
  assert.equal(kitsune.state.wrongRace, true);
  assert.deepEqual(kitsune.state.races, ["Raijin"]);

  const raijin = wizardState("Become Lightning (Raijin)", { races: ["Youkai", "Raijin"] });
  assert.equal(raijin.state.locked, false);
  assert.equal(raijin.state.wrongRace, false);
});

test("wizard: Greatshield Training is a GM check, not a lock", () => {
  const { result, state } = wizardState("Greatshield Training");
  assert.equal(result.status, "manual");
  assert.equal(state.locked, false);
  assert.equal(state.manual, true);
});

test("wizard: Skilled Flier's ability route is a GM check, not a lock", () => {
  const { result, state } = wizardState("Skilled Flier");
  assert.equal(result.status, "fail");
  assert.equal(state.locked, false);
  assert.equal(state.manual, true);
  assert.deepEqual(ids(state.warnings), ["breakthrough:racial flight"]);
});

test("wizard: Expert Summoner locks on its classes, but its spirit core is the GM's to check", () => {
  const none = wizardState("Expert Summoner");
  assert.equal(none.state.locked, true);
  assert.deepEqual(ids(none.state.blockers), ["class:named:animal summoner|mogul|necromancer|summoner"]);
  assert.deepEqual(ids(none.state.warnings), ["spirit-core:3000"]);

  const summoner = wizardState("Expert Summoner", { classes: [["Summoner", 8]] });
  assert.equal(summoner.result.status, "fail", "spirit core is still short at creation");
  assert.equal(summoner.state.locked, false);
  assert.equal(summoner.state.manual, true);
  assert.deepEqual(ids(summoner.state.warnings), ["spirit-core:3000"]);
});

test("wizard: every shipped breakthrough can be unlocked by the right race, classes and picks", () => {
  const everyClass = CLASSES.map((entry) => [entry.name, 8]);
  for (const entry of BREAKTHROUGHS) {
    const { races } = breakthroughProfile(entry, { raceNames: RACE_NAMES, raceFamilies: RACE_FAMILIES });
    const characterRaces = [...new Set(races.flatMap((race) => [race, RACE_FAMILIES[race]]).filter(Boolean))];
    const { state } = wizardState(entry.name, {
      races: characterRaces,
      classes: everyClass,
      chosen: BREAKTHROUGHS.map((other) => other.name)
    });
    assert.equal(state.locked, false, `${entry.name}: ${entry.system.requirements}`);
  }
});

/* -------------------------------------------- */
/*  wizardEquipmentPlan quantities               */
/* -------------------------------------------- */

const owned = (sourceItemId) => ({
  flags: { "lyrian-chronicles": { officialEquipment: { sourceItemId } } }
});
const POTION = { id: "potion", system: { cost: "100 Clim" } };
const KIT = { id: "kit", system: { cost: "250 Clim" } };
const SWORD = { id: "sword", system: { cost: "1,000 Clim" } };

test("wizardEquipmentPlan: a stacked row costs its price times its quantity", () => {
  const plan = wizardEquipmentPlan({
    equipmentDocs: [POTION, KIT, SWORD],
    quantities: { potion: 5, kit: 2, sword: 1 },
    startingClim: 5000
  });
  assert.equal(plan.newCost, 100 * 5 + 250 * 2 + 1000);
  assert.equal(plan.clim, 5000 - 2000);
  assert.equal(plan.rerun, false);
});

test("wizardEquipmentPlan: a doc with no quantity, or none passed at all, counts once", () => {
  const partial = wizardEquipmentPlan({
    equipmentDocs: [POTION, KIT],
    quantities: { potion: 3 },
    startingClim: 5000
  });
  assert.equal(partial.newCost, 300 + 250);

  const none = wizardEquipmentPlan({ equipmentDocs: [POTION, KIT], startingClim: 5000 });
  assert.equal(none.newCost, 350);

  const invalid = wizardEquipmentPlan({
    equipmentDocs: [POTION], quantities: { potion: 0 }, startingClim: 5000
  });
  assert.equal(invalid.newCost, 100, "zero counts as one, like the wizard's own clamp");
});

test("wizardEquipmentPlan: an already-owned doc is not charged again, whatever its quantity", () => {
  const plan = wizardEquipmentPlan({
    actorItems: [owned("potion")],
    equipmentDocs: [POTION, KIT],
    quantities: { potion: 10, kit: 3 },
    currentClim: 1200,
    startingClim: 5000
  });
  assert.deepEqual(plan.selectedAlreadyOwned.map((doc) => doc.id), ["potion"]);
  assert.deepEqual(plan.newDocs.map((doc) => doc.id), ["kit"]);
  assert.equal(plan.newCost, 750);
  assert.equal(plan.rerun, true);
  assert.equal(plan.clim, 1200 - 750, "a rerun spends from the Clim the actor has now");
});

test("wizardEquipmentPlan: quantities built with equipmentQuantity follow the wizard's keys", () => {
  // The wizard keys its state by "pack:id" and the plan by doc id.
  const equipmentIds = ["consumables:potion", "weapons:sword"];
  const docs = [POTION, SWORD];
  const equipmentQty = { "consumables:potion": 500, "weapons:sword": 4 };
  const quantities = Object.fromEntries(equipmentIds.map((key, index) => [
    docs[index].id,
    equipmentQuantity(equipmentQty, key, isStackablePack(key.slice(0, key.indexOf(":"))))
  ]));
  assert.deepEqual(quantities, { potion: MAX_EQUIPMENT_QUANTITY, sword: 1 });
  const plan = wizardEquipmentPlan({ equipmentDocs: docs, quantities, startingClim: 20000 });
  assert.equal(plan.newCost, 100 * 99 + 1000);
  assert.equal(plan.clim, 20000 - 10900);
});

test("wizardEquipmentPlan: Clim never goes below zero", () => {
  const plan = wizardEquipmentPlan({
    equipmentDocs: [POTION], quantities: { potion: 99 }, startingClim: 500
  });
  assert.equal(plan.newCost, 9900);
  assert.equal(plan.clim, 0);
});

test("wizardEquipmentPlan: asking for more of an owned potion tops it up and charges only the extra", () => {
  const potion = { ...owned("potion"), type: "gear", system: { quantity: 1 } };
  const plan = wizardEquipmentPlan({
    actorItems: [potion],
    equipmentDocs: [{ id: "potion", system: { cost: "200 Clim" } }],
    quantities: { potion: 3 },
    currentClim: 1000,
    previouslyApplied: true
  });
  assert.equal(plan.newDocs.length, 0);
  assert.equal(plan.raised.length, 1);
  assert.equal(plan.raised[0].item, potion);
  assert.equal(plan.raised[0].quantity, 3);
  assert.equal(plan.raisedCost, 400);
  assert.equal(plan.clim, 600);
});

test("wizardEquipmentPlan: asking for the same or fewer of an owned potion changes nothing", () => {
  const potion = { ...owned("potion"), type: "gear", system: { quantity: 4 } };
  const plan = wizardEquipmentPlan({
    actorItems: [potion],
    equipmentDocs: [{ id: "potion", system: { cost: "200 Clim" } }],
    quantities: { potion: 2 },
    currentClim: 1000,
    previouslyApplied: true
  });
  assert.deepEqual(plan.raised, []);
  assert.equal(plan.clim, 1000);
});
