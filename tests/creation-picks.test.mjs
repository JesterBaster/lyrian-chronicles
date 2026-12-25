import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  EQUIPMENT_CATEGORIES,
  breakthroughProfile,
  filterTags,
  passesFilters,
  plainText,
  racePattern,
  racesMentioned,
  requirementText,
  unusedArrayValues
} from "../module/rules/creation-picks.mjs";
import { installFoundryStub, makeActor } from "./fixtures/foundry-stub.mjs";

/**
 * The character creation pick lists: the pure helpers that describe each
 * option, a check of their race matching against the shipped compendium
 * content, and the wizard context fields the step bar, budget strip and
 * grouped pick lists read.
 */

/* -------------------------------------------- */
/*  plainText / requirementText                  */
/* -------------------------------------------- */

test("plainText strips tags, decodes common entities and collapses whitespace", () => {
  assert.equal(plainText("<p>Must be a <strong>Fae</strong>.</p>"), "Must be a Fae .");
  assert.equal(plainText("Tom&nbsp;&amp;&nbsp;Jerry"), "Tom & Jerry");
  assert.equal(plainText("&lt;b&gt; &quot;quoted&quot; &#39;single&#39; &#x27;hex&#x27;"),
    "<b> \"quoted\" 'single' 'hex'");
  assert.equal(plainText("  line one\n\n\tline two  "), "line one line two");
  assert.equal(plainText("&amp;nbsp;"), "&nbsp;", "a double-escaped entity is decoded once");
  assert.equal(plainText("&copy; stays"), "&copy; stays", "unknown entities are left alone");
});

test("plainText treats missing input as empty", () => {
  assert.equal(plainText(), "");
  assert.equal(plainText(null), "");
  assert.equal(plainText(undefined), "");
  assert.equal(plainText(42), "42");
});

test("requirementText reads a dash or nothing as no requirement", () => {
  for (const open of ["-", "", "<p>-</p>", " – ", "—", "<p>&nbsp;</p>", null, undefined]) {
    assert.equal(requirementText(open), "", JSON.stringify(open));
  }
  assert.equal(requirementText("<p>Must be a Raijin Youkai.</p>"), "Must be a Raijin Youkai.");
  assert.equal(requirementText("-5 Spirit Core"), "-5 Spirit Core", "a leading dash in real text is kept");
});

/* -------------------------------------------- */
/*  racePattern / racesMentioned                 */
/* -------------------------------------------- */

test("racePattern matches race names the way the rulebook writes them in prose", () => {
  assert.match("Must be a Lamia.", racePattern("Lamiafolk"));
  assert.match("Must be a Lamiafolk.", racePattern("Lamiafolk"));
  assert.match("Must be a lamia folk", racePattern("Lamiafolk"), "case and spacing are loose");
  assert.match("Must be Phoenix, Sylph or Willowisp race.", racePattern("Willo Wisp"));
  assert.match("Must be a Willo-Wisp", racePattern("Willo Wisp"));
  assert.match("Must be Red Panda", racePattern("Red Pandafolk"));
  assert.match("Must be a Red Pandafolk", racePattern("Red Pandafolk"));
  assert.match("Must be a Wolf-folk", racePattern("Wolf-folk"));
  assert.match("Must be a Horse folk", racePattern("Horse-Folk"));
});

test("racePattern only matches whole words", () => {
  assert.doesNotMatch("Bully", racePattern("Bullfolk"));
  assert.doesNotMatch("Improved Demonic Divine Release", racePattern("Demon"));
  assert.doesNotMatch("Must choose Faerie race", racePattern("Fae"));
  assert.doesNotMatch("Combat Doggy", racePattern("Dogfolk"));
});

test("racePattern has no pattern for an empty name", () => {
  assert.equal(racePattern(""), null);
  assert.equal(racePattern("   "), null);
  assert.equal(racePattern("folk"), null);
  assert.equal(racePattern(), null);
});

test("racePattern escapes regular expression characters in a name", () => {
  for (const name of ["C++", "Race (Variant)", "a.b", "[x]", "$cash^", "Who?*", "back\\slash", "{1,2}|or"]) {
    assert.doesNotThrow(() => racePattern(name), name);
  }
  assert.doesNotMatch("Must be a Race V person", racePattern("Race (Variant)"), "brackets are literal");
  assert.match("Must be an a.b", racePattern("a.b"));
  assert.doesNotMatch("Must be an axb", racePattern("a.b"), "a dot is literal");
  assert.doesNotThrow(() => racesMentioned("Must be C++ or [x]", ["C++", "[x]", "Who?*"]));
});

test("racesMentioned finds every named race", () => {
  const names = ["Phoenix", "Mothfolk", "Lizardfolk", "Sylph", "Willo Wisp", "Human", "Fae"];
  assert.deepEqual(
    racesMentioned("Must be Phoenix, Mothfolk, Lizardfolk, Sylph or Willowisp race.", names),
    ["Phoenix", "Mothfolk", "Lizardfolk", "Sylph", "Willo Wisp"]
  );
  assert.deepEqual(racesMentioned("Must be a Lamia.", ["Lamiafolk", "Human"]), ["Lamiafolk"]);
  assert.deepEqual(racesMentioned("Must be Red Panda", ["Red Pandafolk"]), ["Red Pandafolk"]);
  assert.deepEqual(racesMentioned("Must be a Human.", []), []);
  assert.deepEqual(racesMentioned("", names), []);
  assert.deepEqual(racesMentioned(null, names), []);
});

test("racesMentioned keeps only the most specific race", () => {
  assert.deepEqual(racesMentioned("Must be a High Fae.", ["Fae", "High Fae"]), ["High Fae"],
    "a High Fae is not every Fae");
  assert.deepEqual(
    racesMentioned("Must be a High Fae and have Fae Flash II.", ["Fae", "High Fae"]),
    ["High Fae"]
  );
  assert.deepEqual(
    racesMentioned("Must be a Raijin Youkai.", ["Youkai", "Raijin"], { Raijin: "Youkai" }),
    ["Raijin"],
    "a Raijin Youkai is not every Youkai"
  );
  assert.deepEqual(
    racesMentioned("Must be a Raijin Youkai.", ["Youkai", "Raijin"]),
    ["Youkai", "Raijin"],
    "without the family map both names are kept"
  );
  assert.deepEqual(
    racesMentioned("Must be a Youkai.", ["Youkai", "Raijin"], { Raijin: "Youkai" }),
    ["Youkai"]
  );
});

/* -------------------------------------------- */
/*  breakthroughProfile                          */
/* -------------------------------------------- */

const RACE_NAMES = ["Fae", "High Fae", "Sylph", "Youkai", "Raijin", "Chimera", "Lamiafolk", "Human"];
const RACE_FAMILIES = { "High Fae": "Fae", Sylph: "Fae", Raijin: "Youkai", Lamiafolk: "Chimera" };
const bt = (name, system = {}) => ({ id: name, name, system });
const profileFor = (entry, options = {}) =>
  breakthroughProfile(entry, { raceNames: RACE_NAMES, raceFamilies: RACE_FAMILIES, ...options });

test("breakthroughProfile groups racial picks as yours or other, the rest as general", () => {
  const lightning = bt("Become Lightning (Raijin)", { expCost: 200, requirements: "Must be a Raijin Youkai." });
  const general = bt("Fearless", { expCost: 200, requirements: "-" });

  const raijin = profileFor(lightning, { characterRaces: ["Youkai", "Raijin"] });
  assert.equal(raijin.group, "yours");
  assert.equal(raijin.racial, true);
  assert.equal(raijin.forYou, true);
  assert.deepEqual(raijin.races, ["Raijin"]);
  assert.equal(raijin.requirements, "Must be a Raijin Youkai.");

  const fae = profileFor(lightning, { characterRaces: ["Fae", "Sylph"] });
  assert.equal(fae.group, "other");
  assert.equal(fae.racial, true);
  assert.equal(fae.forYou, false);

  assert.equal(profileFor(lightning).group, "other", "no race chosen yet means no yours group");
  assert.equal(profileFor(lightning, { characterRaces: [null, ""] }).group, "other");
  assert.equal(profileFor(lightning, { characterRaces: ["raijin"] }).group, "yours", "race names ignore case");

  const open = profileFor(general, { characterRaces: ["Youkai", "Raijin"] });
  assert.equal(open.group, "general");
  assert.equal(open.racial, false);
  assert.equal(open.forYou, false);
  assert.deepEqual(open.races, []);
  assert.equal(open.requirements, "");
});

test("breakthroughProfile reads the race from the name when the requirement omits it", () => {
  const entry = bt("Blend In II (Lamia)", { requirements: "Must have Blend In." });
  const profile = profileFor(entry, { characterRaces: ["Chimera", "Lamiafolk"] });
  assert.equal(profile.group, "yours");
  assert.deepEqual(profile.races, ["Lamiafolk"]);
});

test("breakthroughProfile gives a primary-race pick to every ancestry of that race", () => {
  const entry = bt("In Sync (Youkai)", { requirements: "Must be a Youkai." });
  assert.equal(profileFor(entry, { characterRaces: ["Youkai", "Raijin"] }).group, "yours");
  assert.equal(profileFor(entry, { characterRaces: ["Fae"] }).group, "other");
});

test("breakthroughProfile flags creation-only and GM-approval picks", () => {
  const arachne = profileFor(bt("Arachne", { requirements: "Can only be taken at Character Creation." }));
  assert.equal(arachne.creationOnly, true);
  assert.equal(arachne.gmApproval, false);

  const gm = profileFor(bt("Angelblooded", { requirements: "Requires GM Approval" }));
  assert.equal(gm.gmApproval, true);
  assert.equal(gm.creationOnly, false);

  const restricted = profileFor(bt("Angelblooded (Human) (Restricted)", { requirements: "Must be a human." }));
  assert.equal(restricted.gmApproval, true, "(Restricted) in the name needs a GM");

  const plain = profileFor(bt("Fearless", { requirements: "-" }));
  assert.equal(plain.creationOnly, false);
  assert.equal(plain.gmApproval, false);
});

test("breakthroughProfile compares the cost with the EXP left", () => {
  const entry = (expCost) => bt("Toughness", { expCost });
  assert.equal(profileFor(entry(100), { expLeft: 100 }).affordable, true, "exactly enough");
  assert.equal(profileFor(entry(100), { expLeft: 99 }).affordable, false);
  assert.equal(profileFor(entry("150"), { expLeft: 200 }).cost, 150, "a text cost is a number");
  assert.equal(profileFor(entry(300)).affordable, true, "no budget given means no limit");

  const free = profileFor(entry(0), { expLeft: 0 });
  assert.equal(free.cost, 0);
  assert.equal(free.affordable, true);
  assert.equal(profileFor(entry(0), { expLeft: -50 }).affordable, false, "an overspent budget affords nothing");
  assert.equal(profileFor(entry(undefined), { expLeft: 10 }).cost, 0);
  assert.equal(profileFor(entry("n/a"), { expLeft: 10 }).cost, 0);
});

test("breakthroughProfile copes with an empty entry", () => {
  const profile = breakthroughProfile();
  assert.equal(profile.group, "general");
  assert.equal(profile.cost, 0);
  assert.equal(profile.requirements, "");
  assert.equal(profile.affordable, true);
});

/* -------------------------------------------- */
/*  unusedArrayValues                            */
/* -------------------------------------------- */

test("unusedArrayValues removes each used value once, keeping array order", () => {
  assert.deepEqual(unusedArrayValues([3, 2, 2, 1, 1], [2, 1]), [3, 2, 1]);
  assert.deepEqual(unusedArrayValues([5, 4, 4, 3], [4]), [5, 4, 3]);
  assert.deepEqual(unusedArrayValues([5, 4, 4, 3], [4, 4]), [5, 3]);
  assert.deepEqual(unusedArrayValues([5, 4, 3, 2, 1], []), [5, 4, 3, 2, 1]);
  assert.deepEqual(unusedArrayValues([5, 4, 3, 2, 1], [1, 2, 3, 4, 5]), []);
  assert.deepEqual(unusedArrayValues([5, 4], [9]), [5, 4], "a value not in the array is ignored");
  assert.deepEqual(unusedArrayValues(), []);
});

test("unusedArrayValues does not change its inputs", () => {
  const array = [3, 2, 2, 1];
  const used = [2];
  unusedArrayValues(array, used);
  assert.deepEqual(array, [3, 2, 2, 1]);
  assert.deepEqual(used, [2]);
});

/* -------------------------------------------- */
/*  filterTags / passesFilters                   */
/* -------------------------------------------- */

test("filterTags lists a row's category, group, affordability and selection", () => {
  assert.equal(filterTags({ category: "weapons" }), "cat:weapons affordable");
  assert.equal(filterTags({ group: "yours", affordable: false }), "group:yours");
  assert.equal(filterTags({ affordable: false, selected: true }), "affordable selected",
    "a pick already made stays visible under the affordable filter");
  assert.equal(filterTags(), "affordable");
});

test("passesFilters lets 'all' and empty filters through", () => {
  assert.equal(passesFilters("", {}), true);
  assert.equal(passesFilters("", { show: "all", category: "all" }), true);
  assert.equal(passesFilters("cat:weapons", { show: "", category: null }), true);
  assert.equal(passesFilters(filterTags({ affordable: false }), { show: "all" }), true);
});

test("passesFilters applies every active filter", () => {
  const sword = filterTags({ category: "weapons", affordable: true });
  const pricey = filterTags({ category: "weapons", affordable: false });
  const owned = filterTags({ category: "armor-shields", affordable: false, selected: true });

  assert.equal(passesFilters(sword, { category: "cat:weapons" }), true);
  assert.equal(passesFilters(owned, { category: "cat:weapons" }), false);
  assert.equal(passesFilters(sword, { show: "affordable" }), true);
  assert.equal(passesFilters(pricey, { show: "affordable" }), false);
  assert.equal(passesFilters(owned, { show: "affordable" }), true, "selected but unaffordable still shows");
  assert.equal(passesFilters(owned, { show: "selected" }), true);
  assert.equal(passesFilters(sword, { show: "selected" }), false);
  assert.equal(passesFilters(pricey, { category: "cat:weapons", show: "affordable" }), false);
  assert.equal(passesFilters(sword, { category: "cat:weapons", show: "affordable" }), true);
  assert.equal(passesFilters("cat:weaponsmith", { category: "cat:weapons" }), false, "tags match whole");
});

test("EQUIPMENT_CATEGORIES lists the five equipment packs in order", () => {
  assert.deepEqual(EQUIPMENT_CATEGORIES.map((category) => category.pack),
    ["weapons", "armor-shields", "consumables", "gear-kits", "artifices"]);
  assert.ok(Object.isFrozen(EQUIPMENT_CATEGORIES));
  assert.ok(EQUIPMENT_CATEGORIES.every((category) => category.label.startsWith("LYRIAN.Creation.Category.")));
});

/* -------------------------------------------- */
/*  Shipped compendium content                   */
/* -------------------------------------------- */

const readContent = (file) => JSON.parse(readFileSync(new URL(`../content/${file}`, import.meta.url), "utf8"));
const BREAKTHROUGHS = readContent("breakthroughs-01.json");
const RACES = readContent("races-01.json");
const REAL_RACE_NAMES = RACES.map((race) => race.name);
const REAL_RACE_FAMILIES = Object.fromEntries(RACES
  .filter((race) => race.system.raceKind === "ancestry")
  .map((race) => [race.name, race.system.primaryRace]));

function realProfiles(characterRaces) {
  return new Map(BREAKTHROUGHS.map((entry) => [entry.name, breakthroughProfile(entry, {
    raceNames: REAL_RACE_NAMES, raceFamilies: REAL_RACE_FAMILIES, characterRaces, expLeft: 300
  })]));
}

test("the shipped content has the races and breakthroughs these checks rely on", () => {
  assert.ok(BREAKTHROUGHS.length > 50);
  assert.ok(RACES.length > 20);
  for (const name of ["Youkai", "Raijin", "Salamander", "High Fae", "Fae", "Lamiafolk", "Willo Wisp", "Red Pandafolk"]) {
    assert.ok(REAL_RACE_NAMES.includes(name), name);
  }
  assert.equal(REAL_RACE_FAMILIES.Raijin, "Youkai");
});

test("a Raijin Youkai sees Raijin and Youkai picks as theirs and the rest as other", () => {
  const profiles = realProfiles(["Youkai", "Raijin"]);
  assert.equal(profiles.get("Become Lightning (Raijin)").group, "yours");
  assert.deepEqual(profiles.get("Become Lightning (Raijin)").races, ["Raijin"]);
  assert.equal(profiles.get("In Sync (Youkai)").group, "yours");
  assert.equal(profiles.get("Become Fire (Salamander)").group, "other");
  assert.equal(profiles.get("Become Wind (Sylph)").group, "other");
  assert.equal(profiles.get("Powerful Ki (Oni)").group, "other", "another Youkai ancestry's pick");
  assert.equal(profiles.get("Fearless").group, "general");

  const yours = [...profiles].filter(([, profile]) => profile.group === "yours").map(([name]) => name).sort();
  assert.deepEqual(yours, ["Become Lightning (Raijin)", "In Sync (Youkai)"]);
});

test("shipped racial breakthroughs name the expected races", () => {
  const profiles = realProfiles([]);
  assert.deepEqual(profiles.get("Rapid Flash (High Fae)").races, ["High Fae"]);
  assert.deepEqual(profiles.get("Drag along (Lamia)").races, ["Lamiafolk"]);
  assert.deepEqual(profiles.get("Panda Martial Arts (Red Panda)").races, ["Red Pandafolk"]);
  assert.ok(profiles.get("Racial Flight").races.includes("Willo Wisp"));
  assert.ok(profiles.get("Racial Flight").races.includes("Sylph"));
  assert.deepEqual(profiles.get("Fast Movement (Centaur)").races.sort(), ["Centaur", "Spiderfolk"]);
  assert.equal(profiles.get("Bully").group, "general", "Bully is not a Bullfolk pick");
  assert.equal(profiles.get("Improved Demonic Divine Release (Demon)").group, "other");
});

test("shipped breakthroughs with no race in their requirement or name suffix are general (Slime Summoner)", () => {
  // A racial pick names its race in its requirement, or in a parenthesised
  // suffix, "Blend In II (Slimefolk)". Anything else is open to every race.
  const offenders = BREAKTHROUGHS.filter((entry) => {
    const requirementRaces = racesMentioned(requirementText(entry.system.requirements),
      REAL_RACE_NAMES, REAL_RACE_FAMILIES);
    const suffixRaces = racesMentioned((entry.name.match(/\(([^)]*)\)/g) ?? []).join(" "),
      REAL_RACE_NAMES, REAL_RACE_FAMILIES);
    if (requirementRaces.length || suffixRaces.length) return false;
    return breakthroughProfile(entry, {
      raceNames: REAL_RACE_NAMES, raceFamilies: REAL_RACE_FAMILIES, characterRaces: ["Human"]
    }).group !== "general";
  }).map((entry) => `${entry.name} -> ${breakthroughProfile(entry, {
    raceNames: REAL_RACE_NAMES, raceFamilies: REAL_RACE_FAMILIES
  }).races.join(", ")}`);
  assert.deepEqual(offenders, []);
});

test("shipped breakthroughs carry the right creation-only and GM-approval flags", () => {
  const profiles = realProfiles([]);
  assert.equal(profiles.get("Angelblooded (Human) (Restricted)").gmApproval, true);
  assert.equal(profiles.get("Angelblooded (Human) (Restricted)").cost, 0);
  assert.equal(profiles.get("Arachne (Spiderfolk)").creationOnly, true);
  assert.equal(profiles.get("Celestial Dragon (Ryujin)").creationOnly, true);
  assert.equal(profiles.get("Rich Parents").creationOnly, true);
  assert.equal(profiles.get("Fearless").creationOnly, false);
  assert.equal(profiles.get("Fearless").gmApproval, false);
  const gm = [...profiles].filter(([, profile]) => profile.gmApproval).map(([name]) => name);
  assert.deepEqual(gm, ["Angelblooded (Human) (Restricted)"]);
});

test("a breakthrough that can also be earned after creation is not flagged creation-only", () => {
  // "Must be taken at character creation or after being killed by a vampire's
  // bite" is not creation only: the wizard's "Creation only" tag would tell
  // the player it is now or never.
  const profiles = realProfiles([]);
  assert.equal(profiles.get("Curse of Vampirism").creationOnly, false);
  assert.equal(profiles.get("Touched by Death").creationOnly, false);
});

/* -------------------------------------------- */
/*  Wizard context                               */
/* -------------------------------------------- */

const restore = installFoundryStub({ settings: { startingClim: 3000, craftingPlayerProjects: false } });
test.after(restore);

const { LyrianCharacter } = await import("../module/data/actor.mjs");
const { LyrianCharacterCreation, CREATION_STEPS, applyCreationInput } =
  await import("../module/apps/character-creation.mjs");

const indexEntry = (id, name, system) =>
  ({ id, uuid: `Compendium.lyrian-chronicles.x.Item.${id}`, name, img: "icons/svg/item-bag.svg", system });

const race = (id, name, raceKind, primaryRace) => indexEntry(id, name, {
  raceKind, primaryRace,
  attributeBonuses: { main: {}, sub: {}, chooseMain: 0, chooseSub: 0 },
  stableId: `race--${id}`
});

const PICK_INDEX = {
  races: [
    race("youkai", "Youkai", "primary", "Youkai"),
    race("raijin", "Raijin", "ancestry", "Youkai"),
    race("fae", "Fae", "primary", "Fae"),
    race("salamander", "Salamander", "ancestry", "Fae")
  ],
  breakthroughs: [
    indexEntry("bt-lightning", "Become Lightning (Raijin)", { expCost: 200, requirements: "Must be a Raijin Youkai." }),
    indexEntry("bt-fire", "Become Fire (Salamander)", { expCost: 200, requirements: "Must be a Salamander." }),
    indexEntry("bt-fearless", "Fearless", { expCost: 200, requirements: "-" }),
    indexEntry("bt-universal", "Universal Training", { expCost: 700, requirements: "-" }),
    indexEntry("bt-hybrid", "Faerie-Chimera Hybrid (Race)", {
      expCost: 200, stableId: "breakthrough--faerie-chimera-hybrid-race",
      requirements: "Must be chosen at character creation."
    })
  ],
  classes: [
    indexEntry("class-fighter", "Fighter", { tier: 1, stableId: "class--fighter", requirements: "-" }),
    indexEntry("class-abjurer", "Abjurer", { tier: 2, stableId: "class--abjurer", requirements: "<p>Fighter mastered</p>" })
  ],
  weapons: [indexEntry("eq-sword", "Longsword", { cost: "150 Clim", burden: "1", category: "Weapon" })],
  "armor-shields": [indexEntry("eq-plate", "Plate", { cost: "999,999", burden: "3", category: "Armor" })],
  consumables: [indexEntry("eq-potion", "Healing Potion", { cost: "50", burden: "" })]
  // No gear kits: an empty category is left out.
};

function pickWizard(index = PICK_INDEX) {
  const app = new LyrianCharacterCreation(makeActor(LyrianCharacter, { type: "character", name: "Picker" }));
  app._packIndex = async (pack) => structuredClone(index[pack] ?? []);
  return app;
}

test("the wizard's step bar has six steps with exactly the current one active", async () => {
  const app = pickWizard();
  assert.deepEqual([...CREATION_STEPS], ["race", "classes", "breakthroughs", "stats", "equipment", "review"]);
  for (const step of CREATION_STEPS) {
    app.creationState.step = step;
    const context = await app._prepareContext();
    assert.deepEqual(context.steps.map((entry) => entry.id), [...CREATION_STEPS]);
    assert.deepEqual(context.steps.filter((entry) => entry.active).map((entry) => entry.id), [step]);
    for (const entry of context.steps) {
      assert.equal(entry.label, `LYRIAN.Creation.Step.${entry.id}`);
      assert.equal(typeof entry.complete, "boolean");
      assert.equal(entry.over, false);
      assert.equal(entry.count, 0);
    }
    const index = CREATION_STEPS.indexOf(step);
    assert.equal(context.previousStep, CREATION_STEPS[index - 1] ?? null);
    assert.equal(context.nextStep, CREATION_STEPS[index + 1] ?? null);
  }
});

test("the wizard has no previous step on race and no next step on review", async () => {
  const app = pickWizard();
  app.creationState.step = "race";
  let context = await app._prepareContext();
  assert.equal(context.previousStep, null);
  assert.equal(context.nextStep, "classes");
  app.creationState.step = "review";
  context = await app._prepareContext();
  assert.equal(context.previousStep, "equipment");
  assert.equal(context.nextStep, null);
});

test("the wizard's budget strip starts with nothing overspent", async () => {
  const app = pickWizard();
  const context = await app._prepareContext();
  assert.deepEqual(context.budgets.map((budget) => budget.key), ["class", "breakthrough", "skills", "clim"]);
  assert.deepEqual(context.budgets.map((budget) => budget.step), ["classes", "breakthroughs", "stats", "equipment"]);
  for (const budget of context.budgets) {
    assert.equal(budget.over, false, budget.key);
    assert.equal(budget.left, budget.total, `${budget.key} is untouched`);
    assert.ok(Number.isFinite(budget.total) && budget.total > 0, budget.key);
    assert.equal(budget.focus, false, "nothing to spend on the race step");
  }
  app.creationState.step = "equipment";
  const equipment = await app._prepareContext();
  assert.deepEqual(equipment.budgets.filter((budget) => budget.focus).map((budget) => budget.key), ["clim"]);
});

test("the wizard marks a budget and its step over when overspent", async () => {
  const app = pickWizard();
  app.creationState.equipmentIds = ["armor-shields:eq-plate"];
  app.creationState.breakthroughIds = ["bt-universal", "bt-fearless", "bt-fire", "bt-lightning"];
  const context = await app._prepareContext();
  const budget = (key) => context.budgets.find((entry) => entry.key === key);
  const step = (id) => context.steps.find((entry) => entry.id === id);
  assert.equal(budget("clim").over, true);
  assert.equal(budget("breakthrough").over, true);
  assert.equal(budget("class").over, false);
  assert.equal(step("equipment").over, true);
  assert.equal(step("equipment").count, 1);
  assert.equal(step("breakthroughs").over, true);
  assert.equal(step("breakthroughs").count, 4);
  assert.equal(step("breakthroughs").complete, false);
});

test("the wizard's creation checks each point at a step", async () => {
  const app = pickWizard();
  const context = await app._prepareContext();
  assert.ok(context.creationChecks.length > 0);
  for (const check of context.creationChecks) {
    assert.ok(CREATION_STEPS.includes(check.step), `${check.key} -> ${check.step}`);
    assert.equal(typeof check.complete, "boolean");
  }
  assert.equal(context.creationChecks.find((check) => check.key === "skills")?.step, "stats");
});

test("the wizard groups breakthroughs by race once a race is chosen", async () => {
  const app = pickWizard();
  let context = await app._prepareContext();
  assert.ok(Array.isArray(context.breakthroughGroups));
  assert.deepEqual(context.breakthroughGroups.map((group) => group.key), ["general", "other"],
    "with no race yet there is no yours group");
  assert.equal(context.breakthroughGroups.find((group) => group.key === "other").label,
    "LYRIAN.Creation.BreakthroughGroup.racial");
  assert.ok(!context.breakthroughs.some((entry) => entry.id === "bt-hybrid"), "hybrid picks stay on the race step");

  applyCreationInput(app.creationState, { name: "raceId", value: "youkai" });
  applyCreationInput(app.creationState, { name: "ancestryId", value: "raijin" });
  app.creationState.step = "breakthroughs";
  context = await app._prepareContext();
  const groups = Object.fromEntries(context.breakthroughGroups.map((group) => [group.key, group]));
  assert.deepEqual(Object.keys(groups), ["yours", "general", "other"]);
  assert.deepEqual(groups.yours.entries.map((entry) => entry.id), ["bt-lightning"]);
  assert.deepEqual(groups.other.entries.map((entry) => entry.id), ["bt-fire"]);
  assert.deepEqual(groups.general.entries.map((entry) => entry.id).sort(), ["bt-fearless", "bt-universal"]);
  assert.equal(groups.yours.open, true);
  assert.equal(groups.general.open, true);
  assert.equal(groups.other.open, false, "other races' picks are folded away");
  assert.equal(groups.other.label, "LYRIAN.Creation.BreakthroughGroup.other");

  const universal = groups.general.entries.find((entry) => entry.id === "bt-universal");
  assert.equal(universal.affordable, false);
  assert.equal(universal.locked, true);
  assert.equal(universal.tags, "group:general");
  assert.equal(groups.yours.entries[0].tags, "group:yours affordable");

  app.creationState.breakthroughIds = ["bt-fire"];
  context = await app._prepareContext();
  const other = context.breakthroughGroups.find((group) => group.key === "other");
  assert.equal(other.open, true, "a group holding a pick opens");
  assert.equal(other.entries[0].selected, true);
  assert.equal(other.entries[0].locked, false);
});

test("the wizard splits equipment into its pack categories", async () => {
  const app = pickWizard();
  app.creationState.equipmentIds = ["weapons:eq-sword"];
  const context = await app._prepareContext();
  assert.ok(Array.isArray(context.equipmentCategories));
  assert.deepEqual(context.equipmentCategories.map((category) => category.pack),
    ["weapons", "armor-shields", "consumables"], "an empty pack is left out");
  for (const category of context.equipmentCategories) {
    assert.equal(category.count, category.entries.length);
    assert.ok(category.entries.every((entry) => entry.packName === category.pack));
    assert.ok(category.entries.every((entry) => entry.tags.includes(`cat:${category.pack}`)));
  }
  assert.equal(context.equipment.length, 3);
  const sword = context.equipment.find((entry) => entry.id === "eq-sword");
  assert.equal(sword.key, "weapons:eq-sword");
  assert.equal(sword.cost, 150);
  assert.equal(sword.selected, true);
  const plate = context.equipment.find((entry) => entry.id === "eq-plate");
  assert.equal(plate.cost, 999999);
  assert.equal(plate.locked, true);
  assert.equal(passesFilters(plate.tags, { show: "affordable" }), false);
  assert.equal(passesFilters(sword.tags, { category: "cat:weapons", show: "affordable" }), true);
});

test("the wizard has no class picks until a class is chosen", async () => {
  const app = pickWizard();
  let context = await app._prepareContext();
  assert.deepEqual(context.classPicks, []);

  applyCreationInput(app.creationState, { name: "classId", value: "class-abjurer" });
  context = await app._prepareContext();
  assert.equal(context.classPicks[0]?.id, "class-abjurer");
  assert.equal(context.classPicks[0].selected, true);
  assert.equal(context.classPicks[0].tier, 2);
  assert.equal(context.classPicks[0].requirements, "Fighter mastered");
  const tier2 = context.classGroups.find((group) => group.tier === 2);
  assert.equal(tier2.open, true, "the tier holding the pick opens");
  assert.equal(context.classGroups.find((group) => group.tier === 1).classes[0].requirements, "");
});

test("the wizard offers only the unused stat array values", async () => {
  const app = pickWizard();
  let context = await app._prepareContext();
  assert.equal(context.unusedMain, "5, 4, 4, 3");
  assert.equal(context.unusedSub, "5, 4, 3, 2, 1");
  applyCreationInput(app.creationState, { name: "mainAssign.power", value: "4" });
  applyCreationInput(app.creationState, { name: "subAssign.awareness", value: "1" });
  context = await app._prepareContext();
  assert.equal(context.unusedMain, "5, 4, 3");
  assert.equal(context.unusedSub, "5, 4, 3, 2");
});

test("the wizard's pick context survives every compendium missing", async () => {
  const app = pickWizard({});
  for (const step of CREATION_STEPS) {
    app.creationState.step = step;
    const context = await app._prepareContext();
    assert.deepEqual(context.breakthroughGroups, []);
    assert.deepEqual(context.equipmentCategories, []);
    assert.deepEqual(context.classPicks, []);
    assert.equal(context.steps.length, 6);
    assert.equal(context.budgets.length, 4);
  }
});

/* -------------------------------------------- */
/*  Several classes and class prerequisites      */
/* -------------------------------------------- */

const { classRequirementState } = await import("../module/rules/creation-picks.mjs");

const check = (id, status) => ({ id, status, labelKey: `k:${id}`, labelData: {} });

test("a failed class prerequisite locks; a failed breakthrough one only warns", () => {
  const classFail = classRequirementState({
    status: "fail", checks: [check("class:named:fighter", "fail")]
  });
  assert.equal(classFail.locked, true);
  assert.equal(classFail.blockers.length, 1);
  assert.equal(classFail.unlocked, false);

  const breakthroughFail = classRequirementState({
    status: "fail", checks: [check("breakthrough:curse of vampirism", "fail")]
  });
  assert.equal(breakthroughFail.locked, false, "breakthroughs are picked on a later step");
  assert.equal(breakthroughFail.warnings.length, 1);

  const met = classRequirementState({ status: "pass", checks: [check("class:any-mastered", "pass")] });
  assert.equal(met.locked, false);
  assert.equal(met.unlocked, true);

  // A race-or-class alternative comes back manual; it must never lock.
  const manual = classRequirementState({
    status: "manual", checks: [check("class:named:evil eye", "fail"), check("race:oni", "pass")]
  });
  assert.equal(manual.locked, false);
  assert.equal(manual.manual, true);

  assert.deepEqual(classRequirementState(), {
    locked: false, blockers: [], warnings: [], manual: false, unlocked: false
  });
});

const classView = (context, id) => context.classGroups.flatMap((group) => group.classes)
  .find((entry) => entry.id === id);

test("a tier 2 class stays locked until the class it needs is mastered", async () => {
  const app = pickWizard();
  const s = app.creationState;
  let context = await app._prepareContext();
  let abjurer = classView(context, "class-abjurer");
  assert.equal(abjurer.locked, true);
  assert.equal(abjurer.requirementLocked, true);
  assert.ok(abjurer.blockers.length > 0);
  assert.equal(passesFilters(abjurer.tags, { show: "affordable" }), false, "hidden from Can take now");

  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  applyCreationInput(s, { name: "classLevel.class-fighter", value: "7" });
  context = await app._prepareContext();
  assert.equal(classView(context, "class-abjurer").locked, true, "level 7 is not mastered");

  applyCreationInput(s, { name: "classLevel.class-fighter", value: "8" });
  context = await app._prepareContext();
  abjurer = classView(context, "class-abjurer");
  assert.equal(abjurer.locked, false);
  assert.equal(abjurer.unlocked, true);
  assert.equal(context.classGroups.find((group) => group.tier === 2).open, true,
    "the tier opens once something in it is unlocked");
});

test("several classes can be bought while the class EXP lasts", async () => {
  const app = pickWizard();
  const s = app.creationState;
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  applyCreationInput(s, { name: "classLevel.class-fighter", value: "8" });
  applyCreationInput(s, { name: "classPick", value: "class-abjurer", checked: true });
  assert.deepEqual(s.classPicks, [
    { id: "class-fighter", level: 8 },
    { id: "class-abjurer", level: 1 }
  ]);
  const context = await app._prepareContext();
  // Fighter: 100 to unlock + 7 levels at 100. Abjurer: tier 2, 200 to unlock.
  assert.equal(context.classCost, 1000);
  assert.equal(context.classExpLeft, 0);
  assert.deepEqual(context.classPicks.map((entry) => entry.id), ["class-fighter", "class-abjurer"]);
  const abjurer = context.classPicks[1];
  assert.equal(abjurer.levels[0].affordable, true);
  assert.equal(abjurer.levels[1].affordable, false, "level 2 would overspend");
  assert.equal(context.classPicks[0].levels.at(-1).mastered, true);
  assert.equal(context.creationChecks.find((entry) => entry.key === "classRequirements").complete, true);
  assert.equal(context.steps.find((step) => step.id === "classes").complete, true);
});

test("lowering a prerequisite flags the class that needed it instead of dropping it", async () => {
  const app = pickWizard();
  const s = app.creationState;
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  applyCreationInput(s, { name: "classLevel.class-fighter", value: "8" });
  applyCreationInput(s, { name: "classPick", value: "class-abjurer", checked: true });
  applyCreationInput(s, { name: "classLevel.class-fighter", value: "5" });
  const context = await app._prepareContext();
  const abjurer = classView(context, "class-abjurer");
  assert.equal(abjurer.selected, true);
  assert.equal(abjurer.locked, false, "still un-tickable");
  assert.equal(abjurer.requirementsMet, false);
  assert.equal(context.creationChecks.find((entry) => entry.key === "classRequirements").complete, false);
  assert.equal(context.steps.find((step) => step.id === "classes").complete, false);
});

test("unticking a class removes it, and a level for an unpicked class is ignored", () => {
  const app = pickWizard();
  const s = app.creationState;
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  assert.equal(s.classPicks.length, 1, "ticking twice does not duplicate");
  assert.equal(applyCreationInput(s, { name: "classLevel.class-abjurer", value: "4" }), false);
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: false });
  assert.deepEqual(s.classPicks, []);
});

test("class requirements are re-checked only when classes, breakthroughs or race change", async () => {
  const app = pickWizard();
  const s = app.creationState;
  const original = app._classRequirementStates.bind(app);
  let passes = 0;
  const seen = new Set();
  app._classRequirementStates = (...args) => {
    const states = original(...args);
    if (!seen.has(states)) { seen.add(states); passes += 1; }
    return states;
  };
  await app._prepareContext();
  s.skillSpend = { athletics: 1 };
  await app._prepareContext();
  assert.equal(passes, 1, "a skill change reuses the last check");
  applyCreationInput(s, { name: "classPick", value: "class-fighter", checked: true });
  await app._prepareContext();
  assert.equal(passes, 2);
});

test("a class with a route the checker cannot see is never locked", () => {
  const failedClass = { status: "fail", checks: [check("class:any-mastered", "fail")] };
  for (const text of [
    "<p>Idol mastered. Alternatively, have at least 5 skill points in Art (Singing).</p>"
  ]) {
    const state = classRequirementState(failedClass, text);
    assert.equal(state.locked, false, text);
    assert.equal(state.manual, true, text);
  }
  // The other route stands in for Idol or Bard, not for "any class mastered".
  assert.equal(classRequirementState(failedClass,
    "Idol or Bard mastered or 10 points in Art (Flute) expertise and any class mastered.").locked, true);
  assert.equal(classRequirementState(failedClass, "Fighter mastered.").locked, true);
  assert.equal(classRequirementState(failedClass, "Mage or Sorcerer mastered.").locked, true,
    "an or between classes is still a class prerequisite");
});

test("clauses the checker skips are left to the GM even when the rest passes", () => {
  const passed = { status: "pass", checks: [check("class:any-mastered", "pass")] };
  for (const text of [
    "Any class mastered. Proficiency in throwing weapons.",
    "Any class mastered. Must have at least 1 mystic eye slot open.",
    "Any class mastered, 5 skill points in the history skill."
  ]) {
    const state = classRequirementState(passed, text);
    assert.equal(state.manual, true, text);
    assert.equal(state.unlocked, true, text);
  }
  assert.equal(classRequirementState(passed, "Any class mastered.").manual, false);
});

test("shipped classes: an element opens its classes, Battlemaster waits for Fighter", async () => {
  const { evaluateRequirement } = await import("../module/rules/requirements.mjs");
  const read = (file) => JSON.parse(readFileSync(new URL(`../content/${file}`, import.meta.url), "utf8"));
  const classes = [...read("classes-01.json"), ...read("classes-02.json")];
  const catalog = { classes: classes.map((entry) => ({ name: entry.name, tier: entry.system.tier })) };
  const state = (name, picks = [], elements = []) => {
    const entry = classes.find((candidate) => candidate.name.trim() === name);
    assert.ok(entry, name);
    return classRequirementState(
      evaluateRequirement(entry.system.requirements, { atCharacterCreation: true, catalog, actor: { classes: picks, elements } }),
      entry.system.requirements
    );
  };
  for (const [name, element] of Object.entries({
    Pyromancer: "fire", Windbringer: "wind", "Shadow Thief": "dark", Electromancer: "lightning", Phosphomancer: "holy",
    Cryomancer: "frost", Geomancer: "earth", Hydromancer: "water"
  })) {
    assert.equal(state(name).locked, true, name);
    assert.equal(state(name, [], [element]).locked, false, name);
  }
  assert.equal(state("Bard").locked, false);
  assert.equal(state("Battlemaster").locked, true);
  const fighter = [{ name: "Fighter", tier: 1, level: 8 }];
  assert.equal(state("Battlemaster", fighter).locked, false);
  assert.equal(state("Battlemaster", fighter).unlocked, true);
  assert.equal(state("Lancer", fighter).manual, true, "polearm proficiency is the GM's call");
});

test("a pick whose class left the compendium is dropped, not stuck", async () => {
  const app = pickWizard();
  app.creationState.classPicks = [{ id: "class-gone", level: 3 }, { id: "class-fighter", level: 2 }];
  const context = await app._prepareContext();
  assert.deepEqual(app.creationState.classPicks, [{ id: "class-fighter", level: 2 }]);
  assert.equal(context.classPicks.length, 1);
});
