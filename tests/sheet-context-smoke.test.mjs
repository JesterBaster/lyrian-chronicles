import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { enriched, installFoundryStub, makeActor, makeItem } from "./fixtures/foundry-stub.mjs";

/**
 * Smoke tests for sheet context preparation.
 *
 * 0.6.51 shipped a character sheet that could not open: `_prepareItems` read an
 * undeclared `actor` and every render threw a ReferenceError. Nothing ran the
 * sheet's context preparation, so nothing caught it. These tests run the whole
 * `_prepareContext` of the actor and item sheets against documents built from
 * the system's real data models and real compendium entries, so a crash
 * anywhere in that path fails the suite. They check that preparation finishes
 * and that the keys the templates read are there, not exact values.
 */

const restore = installFoundryStub({
  settings: {
    autoApplyGuard: true,
    announceExpSpending: true,
    craftingConsumesMaterials: true,
    startingClim: 3000,
    craftingPlayerProjects: false,
    contentSeedVersion: "",
    autoSeedContent: true,
    lastMigration: "",
    enforceOncePerRound: true
  }
});

const { LyrianCharacter, LyrianNPC } = await import("../module/data/actor.mjs");
const ItemModels = await import("../module/data/item.mjs");
const { LyrianActorSheet } = await import("../module/sheets/actor-sheet.mjs");
const { LyrianItemSheet } = await import("../module/sheets/item-sheet.mjs");
const { hybridRaceFlag } = await import("../module/rules/hybrid-race.mjs");

test.after(restore);

/* -------------------------------------------- */
/*  Real compendium content                      */
/* -------------------------------------------- */

function pack(prefix) {
  return readdirSync("content")
    .filter((file) => new RegExp(`^${prefix}-\\d{2}\\.json$`).test(file))
    .sort()
    .flatMap((file) => JSON.parse(readFileSync(`content/${file}`, "utf8")));
}

const PACKS = {
  races: pack("races"),
  classes: pack("classes"),
  abilities: pack("player-abilities"),
  breakthroughs: pack("breakthroughs"),
  mods: pack("mods"),
  consumables: pack("consumables"),
  monsterAbilities: pack("monster-abilities"),
  monsters: pack("monsters"),
  keywords: pack("keywords")
};

function entry(packName, predicate) {
  const found = PACKS[packName].find(predicate);
  assert.ok(found, `the ${packName} pack has the entry this test needs`);
  return structuredClone(found);
}
const named = (packName, name) => entry(packName, (doc) => doc.name === name);

const ITEM_MODELS = {
  keyword: ItemModels.LyrianKeyword,
  weapon: ItemModels.LyrianWeapon,
  armor: ItemModels.LyrianArmor,
  ability: ItemModels.LyrianAbility,
  class: ItemModels.LyrianClass,
  breakthrough: ItemModels.LyrianBreakthrough,
  race: ItemModels.LyrianRace,
  equipment: ItemModels.LyrianEquipment,
  monsterAbility: ItemModels.LyrianMonsterAbility,
  gear: ItemModels.LyrianGear,
  injury: ItemModels.LyrianInjury
};

/** A prepared item from a pack entry (or hand-written data), with flags. */
function item(data, { flags, id } = {}) {
  return makeItem(ITEM_MODELS[data.type], {
    id,
    type: data.type,
    name: data.name,
    img: data.img,
    system: data.system ?? {},
    flags: flags ?? data.flags ?? {}
  });
}

/* -------------------------------------------- */
/*  Actors                                       */
/* -------------------------------------------- */

/** A built-out player character touching every sheet section. */
function character() {
  const chimera = named("races", "Chimera");
  chimera.system.selectedSkillBonuses = { perception: 2, survival: 1 };
  const bearfolk = named("races", "Bearfolk");
  const abjurer = named("classes", "Abjurer");
  abjurer.system.abilitiesUnlocked = 3;

  const classItem = item(abjurer, { id: "classabjurer0001" });
  const items = [
    item(chimera, { id: "racechimera00001" }),
    item(bearfolk, { id: "racebearfolk0001" }),
    classItem,
    item(named("breakthroughs", "Divine's Chosen"), { id: "breakdivine00001" }),
    // Abilities across every timing bucket, one of them granted by the class.
    item(entry("abilities", (doc) => doc.system.timing === "action" && doc.system.keywords?.length), { id: "abilityaction001" }),
    item(entry("abilities", (doc) => doc.system.timing === "reaction"), { id: "abilityreact0001" }),
    item(entry("abilities", (doc) => doc.system.timing === "encounterStart"), { id: "abilitystart0001" }),
    item(entry("abilities", (doc) => doc.system.timing === "encounterConclusion"), { id: "abilityconcl0001" }),
    item({ type: "ability", name: "Thick Hide", system: { timing: "passive", apCost: 0 } }, {
      id: "abilitypassive01",
      flags: { "lyrian-chronicles": { featureSource: { kind: "race", role: "Trait", requiredLevel: 0, sourceItemId: "racechimera00001" } } }
    }),
    item(entry("abilities", (doc) => doc.system.timing === "action" && !doc.system.keywords?.length), {
      id: "abilitygranted01",
      flags: { "lyrian-chronicles": { featureSource: { kind: "class", role: "Key Ability", requiredLevel: 1, sourceItemId: classItem.id } } }
    }),
    // Two weapons equipped in one hand each, and one carried.
    item({ type: "weapon", name: "Arming Sword", system: { group: "longsword", hands: "one", equipped: true } }, { id: "weaponsword00001" }),
    item({ type: "weapon", name: "Parrying Dagger", system: { group: "lightSword", hands: "one", equipped: true, offHand: true } }, { id: "weapondagger0001" }),
    item({ type: "weapon", name: "Longbow", system: { group: "bow", hands: "two", equipped: false } }, { id: "weaponbow0000001" }),
    item({ type: "armor", name: "Brigandine", system: { category: "medium", equipped: true } }, { id: "armorbrigand0001" }),
    // A real Mod fitted to the armour: Gear carrying the installedMod flag.
    item({ ...named("mods", "Rock Plates"), type: "gear", system: { ...named("mods", "Rock Plates").system, quantity: 1 } }, {
      id: "gearrockplates01",
      flags: { "lyrian-chronicles": { installedMod: { targetItemId: "armorbrigand0001", stableId: named("mods", "Rock Plates").system.stableId } } }
    }),
    // A Mod still in stock, a consumable, plain gear and a crafting material.
    item(entry("mods", (doc) => doc.system.subType === "Mod" && doc.system.craftingPoints > 0), { id: "equipmodstock001" }),
    item(PACKS.consumables[0], { id: "equipconsumable1" }),
    item({ type: "gear", name: "Iron Ingot", system: { quantity: 6, burden: 0, materialType: "metal", combatItem: false } }, { id: "geariron00000001" }),
    item({ type: "gear", name: "Climbing Kit", system: { quantity: 1, burden: 1, isKit: true } }, { id: "gearkit000000001" }),
    item({ type: "injury", name: "Cracked Rib", system: { injuryKey: "crackedRib", rolled: 4 } }, { id: "injuryrib0000001" })
  ];

  return makeActor(LyrianCharacter, {
    type: "character",
    name: "Brannoc",
    items,
    system: {
      biography: "<p>A bearfolk abjurer from the north.</p>",
      exp: { total: 900, spent: 600 },
      stats: { power: { value: 3 }, focus: { value: 4 }, agility: { value: 2 }, toughness: { value: 5 } },
      skills: { athletics: { rank: 2, expertises: [{ name: "Climbing", rank: 1 }] } },
      artisan: { blacksmith: { rank: 1, expertises: [{ name: "Armour", rank: 1 }] } },
      details: { worship: "Kari", race: "Chimera" },
      proficiencies: { weapons: ["Longsword"], armor: ["Medium Armor"], languages: ["Common"] },
      hp: { maxBonus: 2 },
      defences: { guardBonus: 1 },
      crafting: {
        projects: [{
          name: "Reinforced Brigandine",
          skill: "blacksmith",
          requiredPoints: 40,
          craftingDice: 4,
          points: 12,
          diceSpent: 1,
          usedActions: ["careful"],
          materials: [{ itemId: "geariron00000001", quantity: 2 }],
          mods: [{ itemId: "equipmodstock001" }]
        }]
      }
    }
  });
}

/** A real monster from the pack, with its embedded abilities. */
function monster() {
  const source = entry("monsters", (doc) => (doc.items ?? []).length >= 2);
  return makeActor(LyrianNPC, {
    type: "monster",
    name: source.name,
    system: source.system,
    items: source.items.map((data) => item(data))
  });
}

/** A hand-built NPC merchant running on an official stat block, with gear. */
function npc() {
  const official = entry("monsters", (doc) => doc.system.official?.enabled);
  return makeActor(LyrianNPC, {
    type: "npc",
    name: "Harbourmaster Ilse",
    system: {
      ...official.system,
      rank: "heroic",
      clim: 250,
      tactics: "<p>Calls the watch.</p>",
      runningMonster: ""
    },
    items: [
      item({ type: "weapon", name: "Cutlass", system: { group: "longsword", equipped: true } }),
      item({ type: "armor", name: "Buckler", system: { category: "shield", equipped: true } }),
      item(PACKS.monsterAbilities[0]),
      item({ type: "ability", name: "Rally", system: { timing: "encounterStart", apCost: 0 } })
    ]
  });
}

function actorSheet(actor) {
  return new LyrianActorSheet({ document: actor });
}

/* -------------------------------------------- */
/*  Actor sheet                                  */
/* -------------------------------------------- */

test("the actors under test are realistic: built and prepared by the real data models", () => {
  const pc = character();
  assert.ok(pc.system.spiritCore > 0, "spirit core derives from spent EXP");
  assert.ok(pc.system.skills.athletics.bestExpertise, "skill totals and expertises are derived");
  assert.ok(pc.system.equipment.weapons.length > 0, "the equipped weapons are held");
  assert.ok(pc.system.equipment.modEffects.length > 0, "the installed Rock Plates apply");
  assert.ok(pc.system.proficiencies.weapons instanceof Set, "SetFields initialize to Sets");
  const beast = monster();
  assert.ok(beast.items.size >= 2);
  assert.equal(typeof beast.system.guard, "number");
});

test("a character sheet prepares its full context without throwing", async () => {
  const actor = character();
  const sheet = actorSheet(actor);
  enriched.length = 0;
  const context = await sheet._prepareContext({ parts: Object.keys(LyrianActorSheet.PARTS) });

  assert.equal(context.actor, actor);
  assert.equal(context.isCharacter, true);
  assert.equal(context.isNPC, false);
  assert.ok(context.systemFields?.stats, "the template reads schema fields");
  assert.equal(typeof context.enrichedBiography, "string");
  assert.ok(enriched.some(({ options }) => options?.relativeTo === actor), "biography is enriched against the actor");

  // _prepareStats
  assert.equal(context.mainStats.length, 4);
  assert.ok(context.mainStats.every((stat) => Number.isFinite(stat.total)));
  assert.ok(context.subStatList.length > 0);

  // _prepareItems
  for (const bucket of ["weapons", "armor", "activeAbilities", "passives", "classes", "breakthroughs",
    "races", "gear", "equipment", "injuries", "installedMods", "modStock"]) {
    assert.ok(Array.isArray(context.items[bucket]), `items.${bucket} is a list`);
  }
  assert.equal(context.items.installedMods.length, 1, "the fitted Mod is listed as installed, not as gear");
  assert.equal(context.items.modStock.length, 1);
  assert.equal(context.items.injuries.length, 1);
  assert.equal(context.weaponRows.length, 3);
  assert.ok(context.weaponRows.every((row) => Array.isArray(row.damageTypeChoices)));
  assert.ok(context.anyWeaponHeld);
  assert.ok(context.modEffects.length > 0);
  assert.ok(context.bonusFields.length > 0);
  assert.ok(context.universalDamageTypeChoices.length > 0);
  assert.equal(context.classGroups.length, 1);
  assert.ok(context.classGroups[0].features.length > 0, "the class shows the ability it granted");
  assert.ok(context.racialTraits.length > 0);
  assert.ok(context.raceSummary?.primary);
  assert.equal(context.raceRows.length, 2);
  assert.ok(Number.isFinite(context.expInClasses));
  assert.ok(Number.isFinite(context.expInBreakthroughs));
  assert.ok(context.skybound && "held" in context.skybound);
  assert.ok(Array.isArray(context.equipmentConflicts));

  // _prepareSkills
  assert.ok(context.skillGroups.length > 0);
  assert.ok(context.skillGroups.every((group) => group.skills.length > 0));
  assert.ok(context.artisanList.length > 0);
  assert.ok(context.gatheringList.length > 0);
  assert.ok(context.skillCapLabel !== undefined);

  // _prepareCrafting
  assert.equal(context.craftingProjects.length, 1);
  assert.ok(context.craftingProjects[0].status);
  assert.ok(context.craftingProjects[0].actions.length > 0);
  assert.equal(context.craftingProjects[0].pendingMods.length, 1, "the planned stock Mod can be fitted");
  assert.ok(context.craftingMaterialOptions.some((option) => option.name === "Iron Ingot"));
  assert.ok(!context.craftingMaterialOptions.some((option) => option.id === "gearrockplates01"),
    "an installed Mod is never offered as raw material");
  assert.ok(context.craftingModOptions.length > 0);
  assert.ok(context.craftingOutputTypes.length > 0);
  assert.equal(typeof context.canEditProjects, "boolean");
  assert.ok(context.taskDifficulties.length > 0);

  // _prepareProficiencies
  assert.ok(context.proficiency?.groups);
  assert.ok(context.proficiency.automatic);
  assert.ok(Array.isArray(context.proficiency.sources));

  // _prepareWorship
  assert.ok(context.divines.length > 0);
  assert.equal(context.worship.entered, "Kari");
  assert.equal(context.worship.hasDivinesChosen, true);
});

test("a character sheet with no items or projects still prepares", async () => {
  const actor = makeActor(LyrianCharacter, { type: "character", name: "Blank" });
  const context = await actorSheet(actor)._prepareContext({});
  assert.equal(context.weaponRows.length, 0);
  assert.equal(context.raceSummary, null);
  assert.equal(context.craftingProjects.length, 0);
  assert.equal(context.classGroups.length, 0);
});

test("a hybrid character with an orphaned Mod and a missing ancestry still prepares", async () => {
  const human = named("races", "Human");
  const actor = makeActor(LyrianCharacter, {
    type: "character",
    name: "Hybrid",
    items: [
      item(human, {
        id: "racehuman0000001",
        flags: { "lyrian-chronicles": { hybridRace: hybridRaceFlag("humanChimera", "Human", "") } }
      }),
      item(named("breakthroughs", "Human-Chimera Hybrid (Race)")),
      // Its host weapon has been deleted.
      item({ ...named("mods", "Rock Plates"), type: "gear", system: { quantity: 1 } }, {
        flags: { "lyrian-chronicles": { installedMod: { targetItemId: "deletedhost00001", stableId: "x" } } }
      })
    ],
    system: { details: { worship: "Somebody Unknown" } }
  });
  const context = await actorSheet(actor)._prepareContext({});
  assert.equal(context.raceSummary.displayName, "Human-Chimera Hybrid");
  assert.ok(context.ancestryRequirement?.missing, "the hybrid still needs its Chimera ancestry");
  assert.equal(context.items.installedMods.length, 0);
  assert.equal(context.items.gear.length, 1, "an orphaned Mod falls back to the gear list");
  assert.equal(context.worship.active, false);
});

test("a player (not GM) prepares the crafting tab from the world setting", async () => {
  const actor = character();
  game.user.isGM = false;
  try {
    const context = await actorSheet(actor)._prepareContext({});
    assert.equal(context.isGM, false);
    assert.equal(context.canEditProjects, false);
  } finally {
    game.user.isGM = true;
  }
});

for (const [label, build] of [["monster", monster], ["NPC", npc]]) {
  test(`a ${label} sheet prepares its full context without throwing`, async () => {
    const actor = build();
    const sheet = actorSheet(actor);
    const context = await sheet._prepareContext({ parts: Object.keys(LyrianActorSheet.PARTS) });

    assert.equal(context.isCharacter, false);
    assert.equal(context.isNPC, true);
    assert.equal(typeof context.enrichedBiography, "string");
    assert.equal(typeof context.enrichedTactics, "string");
    assert.equal(typeof context.enrichedRunningMonster, "string");
    assert.equal(context.mainStats.length, 4);
    assert.ok(context.items && Array.isArray(context.items.weapons));
    assert.ok(Array.isArray(context.weaponRows));
    assert.equal(context.showUniversalAttacks, false);
    // Character-only sections are not prepared for NPCs.
    assert.equal(context.skillGroups, undefined);
    assert.equal(context.craftingProjects, undefined);
    assert.equal(context.proficiency, undefined);

    const abilityCount = ["activeAbilities", "passives"]
      .reduce((total, bucket) => total + context.items[bucket].length, 0);
    assert.ok(abilityCount > 0, "the monster's abilities are listed");

    // The NPC-only tabs are removed from the render parts and tab strip.
    const parts = sheet._configureRenderParts({});
    assert.ok(!("skills" in parts) && !("crafting" in parts) && "main" in parts);
    const tabs = sheet._prepareTabs("primary");
    assert.ok(!("skills" in tabs) && "main" in tabs);
  });
}

for (const [type, build] of [["character", character], ["monster", monster], ["npc", npc]]) {
  test(`a header-only repaint of a ${type} sheet prepares without throwing`, async () => {
    const actor = build();
    enriched.length = 0;
    const context = await actorSheet(actor)._prepareContext({ parts: ["header"] });
    assert.equal(context.actor, actor);
    assert.ok(context.systemFields);
    // The header repaint skips the expensive sections and the enricher.
    assert.equal(context.items, undefined);
    assert.equal(context.enrichedBiography, undefined);
    assert.equal(enriched.length, 0);
    if (type === "character") {
      assert.ok(context.worship, "the header shows the worship benefit");
      assert.ok(context.divines.length > 0);
    } else {
      assert.equal(context.worship, undefined);
    }
  });
}

test("the sheet's part context selects the tab for each part", async () => {
  const sheet = actorSheet(character());
  const tabs = sheet._prepareTabs("primary");
  const context = await sheet._preparePartContext("skills", { tabs });
  assert.equal(context.tab, tabs.skills);
});

/* -------------------------------------------- */
/*  Item sheet                                   */
/* -------------------------------------------- */

/** One representative of every item type system.json declares. */
const ITEM_SAMPLES = {
  keyword: () => PACKS.keywords[0],
  weapon: () => ({ type: "weapon", name: "Greatsword", system: { group: "longsword", hands: "two", description: "<p>Heavy.</p>" } }),
  armor: () => ({ type: "armor", name: "Plate", system: { category: "heavy" } }),
  ability: () => entry("abilities", (doc) => (doc.system.keywords ?? []).some((key) => /^[A-Z]/.test(key))),
  class: () => named("classes", "Abjurer"),
  breakthrough: () => named("breakthroughs", "Divine's Chosen"),
  race: () => named("races", "Demon"),
  equipment: () => entry("mods", (doc) => doc.system.modSlot && doc.system.craftingPoints > 0),
  monsterAbility: () => entry("monsterAbilities", (doc) => doc.system.kind === "active-action"),
  gear: () => ({ type: "gear", name: "Rope", system: { quantity: 2, burden: 1 } }),
  injury: () => ({ type: "injury", name: "Broken Arm", system: { injuryKey: "brokenArm", rolled: 7 } })
};

test("the item sheet smoke covers every item type in system.json", () => {
  const declared = Object.keys(JSON.parse(readFileSync("system.json", "utf8")).documentTypes.Item);
  assert.deepEqual(Object.keys(ITEM_SAMPLES).sort(), [...declared].sort());
  assert.deepEqual(Object.keys(ITEM_MODELS).sort(), [...declared].sort());
});

for (const [type, sample] of Object.entries(ITEM_SAMPLES)) {
  for (const owned of [false, true]) {
    test(`an ${owned ? "owned" : "unowned"} ${type} item sheet prepares without throwing`, async () => {
      const doc = item(sample());
      if (owned) makeActor(LyrianCharacter, { type: "character", name: "Owner", items: [doc] });
      const context = await new LyrianItemSheet({ document: doc })._prepareContext({});

      assert.equal(context.item, doc);
      assert.equal(context.type, type);
      assert.ok(context.systemFields, "the template reads schema fields");
      assert.ok(Array.isArray(context.summaryChips));
      assert.equal(typeof context.hasSourceLink, "boolean");
      assert.equal(typeof context.enrichedDescription, "string");
      assert.equal(typeof context.enrichedGuide, "string");
      assert.equal(typeof context.enrichedRequirements, "string");
      assert.equal(typeof context.enrichedRelationships, "string");

      if (type === "ability" || type === "monsterAbility") {
        assert.ok(context.keywordChoices.length > 0);
        assert.ok(context.keywordChoices.every((choice) => typeof choice.label === "string"));
        assert.equal(typeof context.enrichedBenefits, "string");
      }
      if (type === "race") {
        assert.ok(context.raceSkillGrant);
        assert.ok(context.raceSkillChoices.length > 0);
      }
      if (["keyword", "breakthrough", "ability", "class", "race", "equipment", "monsterAbility"].includes(type)) {
        assert.ok(context.summaryChips.length > 0, `${type} items show summary chips`);
      }
    });
  }
}

test("an ability's imported keywords are offered alongside the automated ones", async () => {
  const doc = item(ITEM_SAMPLES.ability());
  const context = await new LyrianItemSheet({ document: doc })._prepareContext({});
  for (const key of doc.system.keywords) {
    const choice = context.keywordChoices.find((entry) => entry.key === key);
    assert.ok(choice, `${key} is offered`);
    assert.equal(choice.active, true);
  }
});

test("item sheets prepare for the less common shapes of each type", async () => {
  const samples = [
    named("races", "Bearfolk"), // an ancestry with no skill grant of its own
    PACKS.consumables[0], // official equipment that is not a Mod
    entry("monsterAbilities", (doc) => doc.system.kind === "passive"),
    { type: "breakthrough", name: "Hand-made", system: { expCost: 50, repeatable: true, requirements: "Level 3 & a <b>vow</b>" } },
    { type: "ability", name: "Bare", system: {} },
    { type: "weapon", name: "Unknown Group", system: { group: "unarmed", sourceUrl: "https://example.invalid/x" } }
  ];
  for (const data of samples) {
    const doc = item(data);
    const context = await new LyrianItemSheet({ document: doc })._prepareContext({});
    assert.equal(context.type, data.type, data.name);
    assert.equal(typeof context.enrichedDescription, "string", data.name);
  }
});

test("a class with relationship links enriches them", async () => {
  const doc = item(named("classes", "Abjurer"));
  const context = await new LyrianItemSheet({ document: doc })._prepareContext({});
  assert.match(context.enrichedRelationships, /@UUID\[Compendium\./);
});
