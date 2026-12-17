import assert from "node:assert/strict";
import test from "node:test";

import { Collection, installFoundryStub, makeActor, makeItem } from "./fixtures/foundry-stub.mjs";

/**
 * Smoke tests for the system's applications: the character creation wizard and
 * the two trade windows. Each runs the app's real `_prepareContext` against
 * small fake compendium indexes and prepared actors, so a crash in any of them
 * fails the suite. Values are not pinned; the keys each template reads are.
 */

const restore = installFoundryStub({
  settings: { startingClim: 3000, craftingPlayerProjects: false }
});

const { LYRIAN } = await import("../module/config.mjs");
const { LyrianCharacter, LyrianNPC } = await import("../module/data/actor.mjs");
const { LyrianGear, LyrianWeapon, LyrianArmor } = await import("../module/data/item.mjs");
const { LyrianCharacterCreation, applyCreationInput } = await import("../module/apps/character-creation.mjs");
const { LyrianTradeOffer } = await import("../module/apps/trade-offer.mjs");
const { LyrianTradeReview } = await import("../module/apps/trade-review.mjs");

test.after(restore);

/* -------------------------------------------- */
/*  Character creation                           */
/* -------------------------------------------- */

const indexEntry = (id, name, system) => ({ id, uuid: `Compendium.lyrian-chronicles.x.Item.${id}`, name, img: "icons/svg/item-bag.svg", system });

/** Small fake compendium indexes, shaped like `_packIndex` returns them. */
const FAKE_INDEX = {
  races: [
    indexEntry("race-chimera", "Chimera", {
      raceKind: "primary", primaryRace: "Chimera", ambition: "Become a legend (200 EXP)",
      attributeBonuses: { main: { toughness: 1 }, sub: { awareness: 1 }, chooseMain: 0, chooseSub: 0 },
      skillGrant: { points: 5, allowedSkills: ["perception", "survival", "insight"] },
      variants: [], description: "<p>Chimera.</p>", stableId: "race--chimera"
    }),
    indexEntry("race-human", "Human", {
      raceKind: "primary", primaryRace: "Human",
      attributeBonuses: { main: {}, sub: {}, chooseMain: 1, chooseSub: 1 },
      grantedSkills: "You gain 5 skill points in Athletics, History or Perception.",
      variants: [], stableId: "race--human"
    }),
    indexEntry("race-demon", "Demon", {
      raceKind: "primary", primaryRace: "Demon",
      attributeBonuses: { main: { power: 1 }, sub: { reason: 1 }, chooseMain: 0, chooseSub: 0 },
      skillGrant: { points: 5, allowedSkills: ["magic", "history"] },
      variants: [{ key: "wi", name: "House WI", description: "Saboteurs" }, { key: "lir", name: "House LIR" }],
      stableId: "race--demon"
    }),
    indexEntry("race-fae", "Fae", {
      raceKind: "primary", primaryRace: "Fae",
      attributeBonuses: { main: { focus: 1 }, sub: { presence: 1 }, chooseMain: 0, chooseSub: 0 },
      skillGrant: { points: 5, allowedSkills: ["magic", "insight"] }, stableId: "race--fae"
    }),
    indexEntry("race-bearfolk", "Bearfolk", {
      raceKind: "ancestry", primaryRace: "Chimera",
      attributeBonuses: { main: {}, sub: {}, chooseMain: 0, chooseSub: 0 },
      skillGrant: { points: 2, allowedSkills: ["athletics"] }, stableId: "race--bearfolk"
    }),
    indexEntry("race-pixie", "Pixie", {
      raceKind: "ancestry", primaryRace: "Fae",
      attributeBonuses: {}, stableId: "race--pixie"
    })
  ],
  breakthroughs: [
    indexEntry("bt-faerie", "Faerie-Chimera Hybrid (Race)", {
      expCost: 200, stableId: "breakthrough--faerie-chimera-hybrid-race", description: "<p>Hybrid.</p>"
    }),
    indexEntry("bt-human", "Human-Chimera Hybrid (Race)", {
      expCost: 200, stableId: "breakthrough--human-chimera-hybrid-race", description: "<p>Hybrid.</p>"
    }),
    indexEntry("bt-tough", "Toughness I", { expCost: 100, stableId: "breakthrough--toughness-i", requirements: "" }),
    indexEntry("bt-luck", "Divine Luck I", { expCost: "150", stableId: "breakthrough--divine-luck-i" })
  ],
  classes: [
    indexEntry("class-fighter", "Fighter", { tier: 1, stableId: "class--fighter", description: "<p>Fights.</p>" }),
    indexEntry("class-abjurer", "Abjurer", { tier: 2, stableId: "class--abjurer" }),
    indexEntry("class-odd", "Wanderer", { stableId: "class--wanderer" })
  ],
  weapons: [indexEntry("eq-sword", "Longsword (One-Handed)", { cost: "150 Clim", burden: "1", category: "Weapon" })],
  "armor-shields": [indexEntry("eq-coat", "Medium Armor", { cost: "1,200", burden: "2", category: "Armor" })],
  consumables: [indexEntry("eq-potion", "Healing Potion", { cost: "50", burden: "", quantity: 1 })],
  "gear-kits": [indexEntry("eq-kit", "Climbing Kit", { cost: "", subType: "Kit" })]
};

function wizard(index = FAKE_INDEX) {
  const actor = makeActor(LyrianCharacter, { type: "character", name: "New Hero" });
  const app = new LyrianCharacterCreation(actor);
  app._packIndex = async (packName) => structuredClone(index[packName] ?? []);
  return app;
}

const STEPS = ["race", "classes", "breakthroughs", "stats", "equipment", "review"];

function assertCreationContext(context, step) {
  assert.equal(typeof context.isStep, "function");
  assert.equal(context.isStep(step), true);
  assert.equal(context.mainStats.length, Object.keys(LYRIAN.mainStats).length);
  assert.equal(context.subStats.length, Object.keys(LYRIAN.subStats).length);
  assert.ok(Array.isArray(context.races) && context.races.length > 0);
  assert.ok(Array.isArray(context.hybridChoices) && context.hybridChoices.length > 0);
  assert.ok(Array.isArray(context.classGroups) && context.classGroups.length > 0);
  assert.ok(Array.isArray(context.classPicks));
  assert.ok(Array.isArray(context.breakthroughs));
  assert.ok(Array.isArray(context.equipment));
  assert.ok(Array.isArray(context.skills) && context.skills.length > 0);
  assert.ok(Array.isArray(context.raceSkillPools));
  assert.ok(Array.isArray(context.creationChecks) && context.creationChecks.length > 0);
  assert.equal(typeof context.creationReady, "boolean");
  assert.ok(Number.isFinite(context.equipmentClimLeft));
  assert.ok(Number.isFinite(context.breakthroughExpLeft));
}

for (const step of STEPS) {
  test(`character creation prepares the empty ${step} step without throwing`, async () => {
    const app = wizard();
    app.creationState.step = step;
    const context = await app._prepareContext();
    assertCreationContext(context, step);
    assert.equal(context.selectedRace, null);
    assert.deepEqual(context.classPicks, []);
    assert.equal(context.creationReady, false);
  });
}

test("character creation prepares every step while a standard character is filled in", async () => {
  const app = wizard();
  const s = app.creationState;
  const input = (name, value, dataset) => assert.ok(applyCreationInput(s, { name, value, dataset }), name);

  // Race: a primary race with an ancestry and racial skill points.
  input("raceId", "race-chimera");
  input("ancestryId", "race-bearfolk");
  s.raceSkillSpend = { "race-chimera": { perception: 3, survival: 2 }, "race-bearfolk": { athletics: 2 } };
  s.step = "race";
  let context = await app._prepareContext();
  assertCreationContext(context, "race");
  assert.equal(context.selectedRace?.id, "race-chimera");
  assert.equal(context.selectedAncestry?.id, "race-bearfolk");
  assert.equal(context.ancestries.length, 1);
  assert.equal(context.raceSkillPools.length, 2);
  assert.equal(context.raceComplete, true);

  // Classes: a tier-2 class at level 3.
  input("classId", "class-abjurer");
  input("classLevel", "3");
  s.step = "classes";
  context = await app._prepareContext();
  assertCreationContext(context, "classes");
  assert.equal(context.classPicks[0]?.id, "class-abjurer");
  assert.equal(context.classPicks[0].level, 3);
  assert.ok(context.classCost > 0);
  assert.ok(context.classPicks[0].levels.some((level) => level.affordable));

  // Breakthroughs: hybrid race breakthroughs are offered on the race step only.
  s.breakthroughIds = ["bt-tough"];
  s.step = "breakthroughs";
  context = await app._prepareContext();
  assertCreationContext(context, "breakthroughs");
  assert.ok(!context.breakthroughs.some((entry) => entry.id === "bt-faerie"));
  assert.equal(context.selectedBreakthroughs.length, 1);

  // Stats: the full arrays assigned, and every skill point spent.
  Object.keys(LYRIAN.mainStats).forEach((key, i) => input(`mainAssign.${key}`, String(LYRIAN.mainStatArray[i])));
  Object.keys(LYRIAN.subStats).forEach((key, i) => input(`subAssign.${key}`, String(LYRIAN.subStatArray[i])));
  s.skillSpend = { athletics: s.skillPoints };
  s.step = "stats";
  context = await app._prepareContext();
  assertCreationContext(context, "stats");
  assert.equal(context.statsComplete, true);
  assert.equal(context.skillPointsLeft, 0);
  assert.ok(context.mainStats.every((stat) => Array.isArray(stat.options)));

  // Equipment: entries from every equipment pack, costs read from text.
  s.equipmentIds = ["weapons:eq-sword", "consumables:eq-potion"];
  s.step = "equipment";
  context = await app._prepareContext();
  assertCreationContext(context, "equipment");
  assert.equal(context.equipment.length, 4);
  assert.equal(context.selectedEquipment.length, 2);
  assert.ok(context.equipmentSpent > 0);

  // Review: everything complete.
  s.step = "review";
  context = await app._prepareContext();
  assertCreationContext(context, "review");
  assert.ok(context.creationChecks.every((check) => typeof check.complete === "boolean"));
  assert.equal(context.creationReady, true, JSON.stringify(context.creationChecks));
});

test("character creation prepares the race step for a race with choices and variants", async () => {
  const app = wizard();
  applyCreationInput(app.creationState, { name: "raceId", value: "race-demon" });
  let context = await app._prepareContext();
  assert.equal(context.raceVariants.length, 2);
  assert.equal(context.raceComplete, false, "a variant must be chosen");
  applyCreationInput(app.creationState, { name: "raceVariant", value: "wi" });
  context = await app._prepareContext();
  assert.equal(context.raceComplete, true);

  applyCreationInput(app.creationState, { name: "raceId", value: "race-human" });
  context = await app._prepareContext();
  assert.equal(context.raceNeedsMainChoice, true);
  assert.equal(context.raceNeedsSubChoice, true);
  assert.ok(context.raceSkillPools.length > 0, "a grant written as text is parsed");
});

for (const [type, primary, ancestry] of [
  ["faerieChimera", "race-fae", "race-bearfolk"],
  ["humanChimera", null, "race-bearfolk"]
]) {
  test(`character creation prepares every step for a ${type} hybrid`, async () => {
    const app = wizard();
    const s = app.creationState;
    applyCreationInput(s, { name: "raceMode", value: "hybrid" });
    let context = await app._prepareContext();
    assert.equal(context.hybridMode, true);
    const choice = context.hybridChoices.find((entry) => entry.key === type);
    assert.ok(choice?.breakthroughId, "the hybrid's breakthrough is found in the index");

    applyCreationInput(s, {
      name: "hybridType",
      value: type,
      dataset: { breakthroughId: choice.breakthroughId, fixedPrimaryId: choice.fixedPrimaryId ?? "" }
    });
    if (primary) applyCreationInput(s, { name: "hybridPrimaryRaceId", value: primary });
    context = await app._prepareContext();
    assert.ok(context.selectedRace, "a primary race is chosen");
    assert.ok(context.ancestries.length > 0, "Chimera ancestries are offered");
    applyCreationInput(s, { name: "ancestryId", value: ancestry });

    for (const step of STEPS) {
      s.step = step;
      context = await app._prepareContext();
      assertCreationContext(context, step);
      assert.ok(context.selectedHybridBreakthrough);
      assert.ok(context.breakthroughExpSpent >= 200, "the hybrid costs breakthrough EXP");
    }
  });
}

test("character creation prepares with every compendium missing", async () => {
  const app = wizard({});
  for (const step of STEPS) {
    app.creationState.step = step;
    const context = await app._prepareContext();
    assert.equal(context.races.length, 0);
    assert.equal(context.classGroups.length, 0);
    assert.equal(context.equipment.length, 0);
    assert.equal(context.creationReady, false);
  }
});

test("the wizard's own pack index reads a compendium index", async () => {
  const app = new LyrianCharacterCreation(makeActor(LyrianCharacter, { type: "character" }));
  const entries = FAKE_INDEX.classes.map(({ id, ...rest }) => ({ _id: id, ...rest }));
  game.packs.set("lyrian-chronicles.classes", {
    getIndex: async () => new Collection(entries.map((entry) => [entry._id, entry]))
  });
  try {
    const index = await app._packIndex("classes");
    assert.equal(index.length, 3);
    assert.ok(index.every((entry) => entry.id && entry.name && entry.system));
    assert.deepEqual(await app._packIndex("races"), [], "a missing pack is an empty list");
    const context = await app._prepareContext();
    assert.equal(context.classes.length, 3);
  } finally {
    game.packs.delete("lyrian-chronicles.classes");
  }
});

/* -------------------------------------------- */
/*  Trade                                        */
/* -------------------------------------------- */

function trader(Model, type, name, extraItems = []) {
  const sword = makeItem(LyrianWeapon, { type: "weapon", name: `${name}'s Sword`, system: { group: "longsword", equipped: true } });
  const mod = makeItem(LyrianGear, {
    type: "gear", name: "Lange Messer", system: { quantity: 1 },
    flags: { "lyrian-chronicles": { installedMod: { targetItemId: sword.id, stableId: "mods--lange-messer" } } }
  });
  return makeActor(Model, {
    type,
    name,
    system: { clim: 400 },
    items: [
      sword,
      mod,
      makeItem(LyrianGear, { type: "gear", name: "Arrows", system: { quantity: 20 } }),
      makeItem(LyrianArmor, { type: "armor", name: "Leather", system: { category: "light" } }),
      ...extraItems
    ]
  });
}

function withActors(actors, fn) {
  return async () => {
    for (const actor of actors) game.actors.set(actor.id, actor);
    try {
      await fn();
    } finally {
      for (const actor of actors) game.actors.delete(actor.id);
    }
  };
}

const hero = trader(LyrianCharacter, "character", "Brannoc");
const merchant = trader(LyrianNPC, "npc", "Harbourmaster");
const beast = trader(LyrianNPC, "monster", "Wyvern");

test("the trade offer prepares with no partner chosen", withActors([hero, merchant, beast], async () => {
  const app = new LyrianTradeOffer({ actor: hero });
  const context = await app._prepareContext();
  assert.equal(context.actor, hero);
  assert.equal(context.target, null);
  assert.equal(context.canSeeTarget, false);
  assert.ok(context.partners.length >= 2, "other actors are offered as partners");
  assert.ok(!context.partners.some((partner) => partner.uuid === hero.uuid), "not yourself");
  assert.ok(context.giveRows.length > 0);
  assert.ok(!context.giveRows.some((row) => row.name === "Lange Messer"), "an installed Mod travels with its host");
  assert.deepEqual(context.takeRows, []);
  assert.equal(context.ready, false);
  assert.equal(typeof context.purse, "number");
}));

test("the trade offer prepares with a partner and both halves chosen", withActors([hero, merchant], async () => {
  const app = new LyrianTradeOffer({ actor: hero });
  app.targetUuid = merchant.uuid;
  const arrows = hero.items.find((entry) => entry.name === "Arrows");
  app.give.set(arrows.id, 5);
  app.takeClim = 30;
  const context = await app._prepareContext();
  assert.equal(context.target, merchant);
  assert.equal(context.canSeeTarget, true);
  assert.ok(context.takeRows.length > 0);
  assert.equal(context.giveRows.find((row) => row.id === arrows.id).chosen, 5);
  assert.ok(context.partners.find((partner) => partner.uuid === merchant.uuid).selected);
  assert.equal(context.targetPurse, 400);
  assert.equal(context.ready, true);
}));

test("the trade review prepares an offer from the receiver's seat", withActors([hero, merchant], async () => {
  const arrows = hero.items.find((entry) => entry.name === "Arrows");
  const leather = merchant.items.find((entry) => entry.name === "Leather");
  const app = new LyrianTradeReview({
    offer: {
      id: "offer-1",
      fromUuid: hero.uuid,
      toUuid: merchant.uuid,
      give: { items: [{ itemId: arrows.id, quantity: 5 }], clim: 10 },
      take: { items: [{ itemId: leather.id, quantity: 1 }, { itemId: "gone", quantity: 1 }], clim: 0 },
      note: "Fair?"
    },
    initiatorUserId: "user-player"
  });
  const context = await app._prepareContext();
  assert.equal(context.from, hero);
  assert.equal(context.to, merchant);
  assert.equal(context.incoming.items.length, 1);
  assert.equal(context.incoming.any, true);
  assert.equal(context.outgoing.items.length, 2);
  assert.equal(context.outgoing.items.find((line) => line.missing)?.name, "LYRIAN.Trade.MissingItem");
  assert.equal(context.canAnswer, true, "the GM answers for an NPC");
}));

test("the trade review prepares when both actors have since been deleted", async () => {
  const app = new LyrianTradeReview({
    offer: { fromUuid: "Actor.gone1", toUuid: "Actor.gone2", give: { items: [{ itemId: "x", quantity: 1 }] } }
  });
  const context = await app._prepareContext();
  assert.equal(context.from, null);
  assert.equal(context.to, null);
  assert.equal(context.incoming.items[0].missing, true);
  assert.equal(context.outgoing.any, false);
  assert.equal(typeof context.canAnswer, "boolean");
});
