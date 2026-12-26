import { HeldRender } from "../rules/held-render.mjs";
import { skillCapViolations } from "../rules/skill-caps.mjs";
import { PASSIVE_LEVELS, classLevelText, classPassiveBonuses, classPassiveRows } from "../rules/class-passives.mjs";
import { classWaiver, raceAbilityIds, racialTraits, startingClasses } from "../rules/race-traits.mjs";
import { raceChoiceSkills, raceChoiceSlots } from "../rules/race-choices.mjs";
import { masteredElements } from "../rules/elements.mjs";
import { openChoices } from "../rules/open-choices.mjs";
import { LYRIAN } from "../config.mjs";
import {
  classFeatureGrants, normalizeClassLevel, raceAmbitionExp, raceSkillGrant, repeatedBreakthroughCost, selectedRaceBonuses,
  wizardStartingClim
} from "../rules/progression.mjs";
import { ELEMENTAL_MASTERIES, breakthroughBonuses } from "../rules/breakthrough-effects.mjs";
import { convertOfficialEquipment } from "../rules/equipment-import.mjs";
import { captureScroll, measureAnchor, restoreAnchor, restoreScroll } from "../rules/scroll-state.mjs";
import { matchesSearch } from "../rules/search-filter.mjs";
import {
  EQUIPMENT_CATEGORIES,
  MAX_EQUIPMENT_QUANTITY,
  breakthroughProfile,
  breakthroughRequirementState,
  classRequirementState,
  equipmentQuantity,
  filterTags,
  isMiraneRestrictedBreakthrough,
  isMiraneRestrictedClass,
  passesFilters,
  printedPrice,
  requirementText,
  skillsNamedBy,
  unusedArrayValues
} from "../rules/creation-picks.mjs";
import { evaluateRequirement } from "../rules/requirements.mjs";
import {
  HYBRID_TYPES,
  hybridAncestryFamily,
  hybridRaceFlag,
  hybridRule,
  isHybridBreakthrough,
  prepareHybridAncestryData,
  prepareHybridPrimaryData,
  validateHybridSelection
} from "../rules/hybrid-race.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const EQUIPMENT_PACKS = Object.freeze(EQUIPMENT_CATEGORIES.map((category) => category.pack));

/** Wizard steps, in order. */
export const CREATION_STEPS = Object.freeze(["race", "classes", "breakthroughs", "stats", "equipment", "review"]);

function numberFrom(value) {
  const match = String(value ?? "").replaceAll(",", "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function itemList(collection = []) {
  if (Array.isArray(collection)) return collection;
  if (Array.isArray(collection.contents)) return collection.contents;
  if (typeof collection.values === "function") return [...collection.values()];
  return Array.from(collection);
}

/** Return the official compendium equipment ID preserved on an embedded item. */
export function officialEquipmentSourceId(item = {}) {
  return item.getFlag?.("lyrian-chronicles", "officialEquipment")?.sourceItemId ??
    item.flags?.["lyrian-chronicles"]?.officialEquipment?.sourceItemId ?? "";
}

/**
 * Plan idempotent equipment creation and currency spending for a wizard finish.
 * Existing official selections are retained, not duplicated or charged again.
 * A stacking item the character already owns is topped up when the wizard now
 * asks for more of it (`raised`), and only the extra units are charged; asking
 * for fewer leaves what they own alone. Weapons and armour don't stack: more of
 * one already owned is `extras`, that many new items. `freeOwned` counts copies
 * that were a gift (the Mirane kit), which are not the player's purchase.
 */
export function wizardEquipmentPlan({
  actorItems = [],
  equipmentDocs = [],
  currentClim = 0,
  startingClim = 0,
  previouslyApplied = false,
  quantities = {},
  freeOwned = {}
} = {}) {
  const existingSourceIds = new Set(
    itemList(actorItems).map(officialEquipmentSourceId).filter(Boolean)
  );
  const selectedAlreadyOwned = equipmentDocs.filter((doc) => existingSourceIds.has(doc.id));
  const newDocs = equipmentDocs.filter((doc) => !existingSourceIds.has(doc.id));
  const newCost = newDocs.reduce((total, doc) =>
    total + numberFrom(doc.system?.cost) * Math.max(1, Number(quantities[doc.id]) || 1), 0);
  const owned = itemList(actorItems);
  const raised = selectedAlreadyOwned.flatMap((doc) => {
    const wanted = Math.max(1, Math.trunc(Number(quantities[doc.id]) || 1));
    const item = owned.find((candidate) =>
      officialEquipmentSourceId(candidate) === doc.id && candidate.type === "gear");
    const free = Math.max(0, Number(freeOwned[doc.id]) || 0);
    const have = Math.max(0, (Number(item?.system?.quantity) || 0) - free);
    if (!item || wanted <= have) return [];
    return [{ item, quantity: wanted + free, cost: numberFrom(doc.system?.cost) * (wanted - have) }];
  });
  const extras = selectedAlreadyOwned.flatMap((doc) => {
    const wanted = Math.max(1, Math.trunc(Number(quantities[doc.id]) || 1));
    const have = owned.filter((candidate) => officialEquipmentSourceId(candidate) === doc.id &&
      ["weapon", "armor"].includes(candidate.type)).length;
    if (!have || wanted <= have) return [];
    return [{ doc, count: wanted - have, cost: numberFrom(doc.system?.cost) * (wanted - have) }];
  });
  const raisedCost = [...raised, ...extras].reduce((total, entry) => total + entry.cost, 0);
  const rerun = Boolean(previouslyApplied) || selectedAlreadyOwned.length > 0;
  const baseClim = rerun ? Number(currentClim) || 0 : Number(startingClim) || 0;
  return {
    newDocs,
    selectedAlreadyOwned,
    raised,
    extras,
    newCost,
    raisedCost,
    rerun,
    clim: Math.max(0, baseClim - newCost - raisedCost)
  };
}

/** Update an owned class to the reviewed level, or queue a new embedded class. */
export async function reconcileWizardClass({
  actorItems = [],
  classDoc,
  classLevel = 1,
  toCreate = []
} = {}) {
  const level = normalizeClassLevel(classLevel);
  const existing = itemList(actorItems).find(
    (item) => item.type === "class" && item.system?.stableId === classDoc?.system?.stableId
  );
  if (existing) {
    await existing.update({ "system.abilitiesUnlocked": level });
    return { existing, created: false, level };
  }
  if (!classDoc) return { existing: null, created: false, level };
  const classData = classDoc.toObject();
  delete classData._id;
  classData.system.abilitiesUnlocked = level;
  toCreate.push(classData);
  return { existing: null, created: true, level };
}

/** What one level costs by itself: the unlock at level 1, an ability after it. */
function creationStepCost(classSystem, level) {
  return level === 1 ? creationClassCost(classSystem, 1) : LYRIAN.progression.abilityCost;
}

/** Calculate the creation EXP invested in one class at a chosen level. */
export function creationClassCost(classSystem = {}, level = 1) {
  const unlockCost = Math.max(1, Number(classSystem.tier) || 1) * LYRIAN.progression.classCostPerTier;
  return unlockCost + (normalizeClassLevel(level) - 1) * LYRIAN.progression.abilityCost;
}

/**
 * Apply one Foundry V14 form input to wizard state.
 * Keeping this pure makes dropdown, radio, and level behavior regression-testable.
 */
export function applyCreationInput(state, target = {}) {
  const name = String(target.name ?? "");
  const value = String(target.value ?? "");

  if (name.startsWith("mainAssign.") || name.startsWith("subAssign.")) {
    const [bucket, key] = name.split(".");
    if (!key) return false;
    if (!value) {
      delete state[bucket][key];
      return true;
    }
    // Every value of the array can be picked at any time: one that another
    // stat holds is swapped with it, so nothing has to be cleared first.
    const wanted = Number(value);
    const array = bucket === "mainAssign" ? LYRIAN.mainStatArray : LYRIAN.subStatArray;
    const copies = array.filter((entry) => entry === wanted).length;
    const previous = state[bucket][key];
    const holders = Object.keys(state[bucket])
      .filter((other) => other !== key && state[bucket][other] === wanted);
    if (copies && previous !== wanted && holders.length >= copies) {
      if (previous === undefined) delete state[bucket][holders.at(-1)];
      else state[bucket][holders.at(-1)] = previous;
    }
    state[bucket][key] = wanted;
    return true;
  }

  if (name === "newExpertise.skill" || name === "newExpertise.name") {
    state.newExpertise = { ...state.newExpertise, [name.split(".")[1]]: value };
    return true;
  }

  if (name === "mirane") {
    state.mirane = Boolean(target.checked);
    return true;
  }

  if (name === "raceId") {
    state.raceId = value || null;
    state.raceMode = "standard";
    state.hybridType = "";
    state.hybridBreakthroughId = null;
    state.ancestryId = null;
    state.raceMainChoice = "";
    state.raceSubChoice = "";
    state.raceVariant = "";
    state.raceSkillSpend = {};
    return true;
  }

  if (name === "raceMode") {
    state.raceMode = "hybrid";
    state.raceId = null;
    state.ancestryId = null;
    state.hybridType = "";
    state.hybridBreakthroughId = null;
    state.raceMainChoice = "";
    state.raceSubChoice = "";
    state.raceVariant = "";
    state.raceSkillSpend = {};
    return true;
  }

  if (name === "hybridType") {
    state.raceMode = "hybrid";
    state.hybridType = value;
    state.hybridBreakthroughId = target.dataset?.breakthroughId || null;
    state.raceId = target.dataset?.fixedPrimaryId || null;
    state.ancestryId = null;
    state.raceMainChoice = "";
    state.raceSubChoice = "";
    state.raceVariant = "";
    state.raceSkillSpend = {};
    return true;
  }

  if (name === "hybridPrimaryRaceId") {
    state.raceId = value || null;
    state.ancestryId = null;
    state.raceMainChoice = "";
    state.raceSubChoice = "";
    state.raceSkillSpend = {};
    return true;
  }

  if (name === "ancestryId") {
    state.ancestryId = value || null;
    for (const id of Object.keys(state.raceSkillSpend)) {
      if (id !== state.raceId) delete state.raceSkillSpend[id];
    }
    return true;
  }

  // Several classes can be bought at creation, each at its own level.
  if (name === "classPick") {
    const picks = state.classPicks.filter((pick) => pick.id !== value);
    state.classPicks = target.checked && value ? [...picks, { id: value, level: 1 }] : picks;
    return true;
  }

  if (name.startsWith("classLevel.")) {
    const pick = state.classPicks.find((entry) => entry.id === name.slice("classLevel.".length));
    if (!pick) return false;
    pick.level = normalizeClassLevel(value);
    return true;
  }

  // Single-class inputs, kept for macros and older tests: choose exactly one
  // class, then set the level of the first pick.
  if (name === "classId") {
    state.classPicks = value ? [{ id: value, level: 1 }] : [];
    return true;
  }

  if (name === "classLevel") {
    if (!state.classPicks[0]) return false;
    state.classPicks[0].level = normalizeClassLevel(value);
    return true;
  }

  // A race's own picks, "raceChoice.<race>.<key>.<index>": see race-choices.mjs.
  if (name.startsWith("raceChoice.")) {
    const [, race, key, index] = name.split(".");
    const picks = (state.raceChoices ??= {})[race] ??= {};
    const values = [...picks[key] ?? []];
    values[Number(index) || 0] = value;
    picks[key] = Array.from(values, (entry) => entry ?? "");
    return true;
  }

  if (["raceMainChoice", "raceSubChoice", "raceVariant"].includes(name)) {
    state[name] = value;
    return true;
  }

  return false;
}

/** The choices a finished run saves, so a reopened wizard starts from them. */
const SAVED_PICKS = Object.freeze([
  "raceMode", "raceId", "ancestryId", "hybridType", "hybridBreakthroughId", "raceMainChoice", "raceSubChoice",
  "raceVariant", "classPicks", "mainAssign", "subAssign", "skillSpend", "raceSkillSpend", "expertises",
  "raceChoices"
]);

/** Kept as text: a flag object would be merged into the last run's, not replace it. */
function savedPicks(actor) {
  const saved = actor?.getFlag?.("lyrian-chronicles", "characterCreation")?.picks;
  if (typeof saved !== "string") return {};
  try {
    const picks = JSON.parse(saved);
    return Object.fromEntries(SAVED_PICKS.filter((key) => key in picks).map((key) => [key, picks[key]]));
  } catch {
    return {};
  }
}

/** What a stat's list offers: its own value and those no other stat has. */
function freeStatValues(array, used, own) {
  return [...new Set([...(own ? [own] : []), ...unusedArrayValues(array, used)])].sort((a, b) => b - a);
}

/** Two ranks a point, up to the expertise cap of 15. */
const MAX_EXPERTISE_POINTS = Math.floor(LYRIAN.skillCaps.base / 2);

/** The compendium entry an owned class came from, as the wizard's picks name it. */
function compendiumId(item) {
  return item.getFlag?.("lyrian-chronicles", "creationId") ?? "";
}

/** Starting skill points used, in skills and in expertises. */
export function creationSkillPointsSpent(state) {
  return Object.values(state.skillSpend ?? {}).reduce((total, ranks) => total + ranks, 0) +
    (state.expertises ?? []).reduce((total, entry) => total + entry.points, 0);
}

/** How far a value has moved from what an earlier run set, 0 if unknown. */
function raisedSince(current, earlier) {
  if (!Number.isFinite(Number(current)) || !Number.isFinite(earlier)) return 0;
  return Number(current) - earlier;
}

/** The passive a class level gives, shortened for a level button. */
function passiveLabel(system, level) {
  const kind = Object.keys(PASSIVE_LEVELS).find((key) => PASSIVE_LEVELS[key] === level);
  return kind && classLevelText(system, level) ? game.i18n.localize(`LYRIAN.Creation.Passive.${kind}`) : "";
}

/** What each chosen copy of a breakthrough costs, first copy first. */
export function breakthroughCopies(entry, quantities = {}) {
  const wanted = Math.max(1, Math.trunc(Number(quantities[entry.id]) || 1));
  const count = entry.system.repeatable ? wanted : 1;
  return Array.from({ length: count }, (_, owned) => Math.max(0,
    repeatedBreakthroughCost(entry.system.expCost, entry.system.description, owned)));
}

/**
 * Guided character creation.
 *
 * Walks the rulebook character-creation decisions in order: race, class and
 * levels, breakthroughs, stats and skills, equipment, then review. Everything
 * it does is a normal document update, so a GM who prefers to build by hand can
 * ignore it entirely.
 */
export class LyrianCharacterCreation extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(actor, options = {}) {
    super(options);
    this.actor = actor;

    // Search text is deliberately kept off creationState: it filters the view
    // only, and must not survive a reset or count towards a finished wizard.
    this.searchQueries = { classes: "", breakthroughs: "", equipment: "" };
    // Chip filters and fold-out state are view-only in the same way.
    this.pickFilters = {
      classes: { show: "all", role: "all", difficulty: "all" },
      breakthroughs: { show: "all" },
      equipment: { category: "all", show: "all" }
    };
    this.openDetails = new Map();

    const p = LYRIAN.progression;
    this.creationState = {
      step: "race",
      mainAssign: {},        // stat key -> array value
      subAssign: {},
      raceMode: "standard",
      raceId: null,
      ancestryId: null,
      hybridType: "",
      hybridBreakthroughId: null,
      raceMainChoice: "",
      raceSubChoice: "",
      raceVariant: "",
      classPicks: [],        // [{ id, level }] in the order they were chosen
      breakthroughIds: [],
      breakthroughQty: {},   // id -> copies of a repeatable one
      equipmentIds: [],
      equipmentQty: {},      // "pack:id" -> how many to buy
      mirane: Boolean(actor?.getFlag?.("lyrian-chronicles", "characterCreation")?.mirane),
      skillPoints: p.startingSkillPoints,
      skillSpend: {},        // skill key -> ranks bought
      expertises: [],        // [{ skill, name, points }], 2 ranks a point
      newExpertise: { skill: "", name: "" },
      raceChoices: {},       // race compendium ID -> its own picks, by key
      raceSkillSpend: {},    // race compendium ID -> skill bonuses
      expBudget: p.startingClassExp,
      breakthroughBudget: p.startingBreakthroughExp
    };
    Object.assign(this.creationState, savedPicks(actor));
  }

  #heldRender = new HeldRender(this, (options) => super.render(options));

  /** @override Not while a list is open: see rules/held-render.mjs. */
  render(options = {}, _options = {}) {
    return this.#heldRender.render(typeof options === "boolean" ? { ..._options, force: options } : options);
  }

  static DEFAULT_OPTIONS = {
    id: "lyrian-character-creation",
    tag: "form",
    classes: ["lyrian", "lyr-creation"],
    position: { width: 700, height: 700 },
    window: { title: "LYRIAN.Creation.Title", resizable: true },
    form: {
      closeOnSubmit: false,
      submitOnChange: true,
      handler: LyrianCharacterCreation.#onChangeForm
    },
    actions: {
      goStep: LyrianCharacterCreation.#onGoStep,
      nextStep: LyrianCharacterCreation.#onNextStep,
      previousStep: LyrianCharacterCreation.#onPreviousStep,
      adjustSkill: LyrianCharacterCreation.#onAdjustSkill,
      adjustBreakthrough: LyrianCharacterCreation.#onAdjustBreakthrough,
      clearSkills: LyrianCharacterCreation.#onClearSkills,
      addExpertise: LyrianCharacterCreation.#onAddExpertise,
      adjustExpertise: LyrianCharacterCreation.#onAdjustExpertise,
      toggleClass: LyrianCharacterCreation.#onToggleClass,
      adjustRaceSkill: LyrianCharacterCreation.#onAdjustRaceSkill,
      toggleBreakthrough: LyrianCharacterCreation.#onToggleBreakthrough,
      toggleEquipment: LyrianCharacterCreation.#onToggleEquipment,
      adjustEquipmentQty: LyrianCharacterCreation.#onAdjustEquipmentQty,
      finish: LyrianCharacterCreation.#onFinish,
      reset: LyrianCharacterCreation.#onReset
    }
  };

  static PARTS = {
    body: { template: "systems/lyrian-chronicles/templates/apps/character-creation.hbs" }
  };

  /* -------------------------------------------- */

  async _prepareContext() {
    const s = this.creationState;
    const p = LYRIAN.progression;
    const usedMain = Object.values(s.mainAssign);
    const usedSub = Object.values(s.subAssign);
    const [raceEntries, breakthroughEntries, classes, ...equipmentGroups] = await Promise.all([
      this._packIndex("races"),
      this._packIndex("breakthroughs"),
      this._packIndex("classes"),
      ...EQUIPMENT_PACKS.map((pack) => this._packIndex(pack))
    ]);
    this.#restoreFromActor({ raceEntries, breakthroughEntries, classes });
    const races = raceEntries.filter((entry) => entry.system.raceKind === "primary");
    const selectedRace = races.find((entry) => entry.id === s.raceId) ?? null;
    const hybrid = hybridRule(s.hybridType);
    const ancestryPrimaryRace = s.raceMode === "hybrid"
      ? hybridAncestryFamily(s.hybridType, selectedRace?.name)
      : selectedRace?.name;
    const ancestries = selectedRace
      ? raceEntries.filter((entry) => entry.system.raceKind === "ancestry" &&
          entry.system.primaryRace === ancestryPrimaryRace)
      : [];
    const selectedAncestry = ancestries.find((entry) => entry.id === s.ancestryId) ?? null;
    const selectedHybridBreakthrough = breakthroughEntries.find(
      (entry) => entry.system.stableId === hybrid?.breakthroughStableId
    ) ?? null;
    const hybridChoices = Object.values(HYBRID_TYPES).map((rule) => {
      const breakthrough = breakthroughEntries.find(
        (entry) => entry.system.stableId === rule.breakthroughStableId
      );
      const fixedPrimary = rule.primaryRaces.length === 1
        ? races.find((race) => race.name === rule.primaryRaces[0])
        : null;
      return {
        ...rule,
        breakthroughId: breakthrough?.id ?? null,
        description: breakthrough?.system.description ?? "",
        fixedPrimaryId: fixedPrimary?.id ?? null
      };
    });
    const hybridPrimaryOptions = s.hybridType === "faerieChimera"
      ? races.filter((race) => HYBRID_TYPES.faerieChimera.primaryRaces.includes(race.name))
      : [];
    const hybridValidation = s.raceMode === "hybrid" ? validateHybridSelection({
      type: s.hybridType,
      primaryRace: selectedRace?.name,
      ancestryPrimaryRace: selectedAncestry?.system.primaryRace,
      budget: s.breakthroughBudget
    }) : null;
    const raceSkillPools = [selectedRace, selectedAncestry].filter(Boolean).map((race) => {
      const grant = Number(race.system.skillGrant?.points)
        ? race.system.skillGrant
        : raceSkillGrant(race.system.grantedSkills);
      const spent = Object.values(s.raceSkillSpend[race.id] ?? {}).reduce((a, b) => a + b, 0);
      return {
        race,
        points: grant.points,
        remaining: Math.max(0, grant.points - spent),
        skills: (grant.allowedSkills ?? []).map((key) => ({
          key,
          label: game.i18n.localize(LYRIAN.skills[key]?.label ?? key),
          ranks: s.raceSkillSpend[race.id]?.[key] ?? 0,
          canLower: (s.raceSkillSpend[race.id]?.[key] ?? 0) > 0,
          canRaise: spent < grant.points
        }))
      };
    }).filter((pool) => pool.points && pool.skills.length);

    // Every class bought at creation, in the order chosen. A pick whose class
    // has left the compendium is dropped, or it could neither be unticked nor
    // applied. An empty index is a pack still loading, not an empty pack.
    if (classes.length) {
      s.classPicks = s.classPicks.filter((pick) => classes.some((entry) => entry.id === pick.id));
    }
    const pickedClasses = s.classPicks
      .map((pick) => ({ pick, entry: classes.find((entry) => entry.id === pick.id) }))
      .filter(({ entry }) => entry);
    const hybridStableIds = new Set(Object.values(HYBRID_TYPES).map((rule) => rule.breakthroughStableId));
    const hybridExpSpent = s.raceMode === "hybrid" ? Number(hybrid?.cost ?? 0) : 0;
    const breakthroughSpent = breakthroughEntries
      .filter((entry) => s.breakthroughIds.includes(entry.id))
      .reduce((total, entry) => total + breakthroughCopies(entry, s.breakthroughQty)
        .reduce((sum, cost) => sum + cost, 0), 0);
    const breakthroughExpSpent = hybridExpSpent + breakthroughSpent;
    // Slow Starter is paid for here: 200 less EXP for classes.
    const slowStarter = breakthroughEntries.some((entry) =>
      s.breakthroughIds.includes(entry.id) && entry.system.stableId === LYRIAN.slowStarter.stableId);
    const expBudget = Math.max(0, s.expBudget - (slowStarter ? LYRIAN.slowStarter.creationExpPenalty : 0));
    // The choices so far as the items they will become, so the rules that read
    // a finished character can read this one.
    const raceItems = [selectedRace, selectedAncestry].filter(Boolean).map((race) => {
      const data = race === selectedRace && s.raceMode === "hybrid"
        ? prepareHybridPrimaryData({ name: race.name, system: race.system }, s.hybridType) : race;
      return {
        id: race.id, name: race.name, type: "race", system: {
          ...data.system,
          selectedVariant: race === selectedRace ? s.raceVariant : "",
          selectedMainStat: race === selectedRace ? s.raceMainChoice : "",
          selectedSubStat: race === selectedRace ? s.raceSubChoice : "",
          choices: s.raceChoices?.[race.id] ?? {}
        }
      };
    });
    const breakthroughItems = breakthroughEntries.filter((entry) => s.breakthroughIds.includes(entry.id))
      .map((entry) => ({ id: entry.id, name: entry.name, type: "breakthrough", system: entry.system }));
    const classItem = ({ pick, entry }) => ({
      id: entry.id, name: entry.name, type: "class",
      system: { ...entry.system, abilitiesUnlocked: normalizeClassLevel(pick.level) }
    });

    // A class the race starts with is already paid for up to its level.
    const freeLevels = new Map(startingClasses(raceItems).map(({ stableId, level }) => [stableId, level]));
    const freeLevel = (entry) => freeLevels.get(entry.system.stableId) ?? 0;
    for (const { pick, entry } of pickedClasses) {
      if (pick.level < freeLevel(entry)) pick.level = freeLevel(entry);
    }
    const waiverFor = (entry) => freeLevel(entry) ? null
      : classWaiver(raceItems.map((race) => race.system), entry.system.stableId);
    // "If you would get a duplicate ability by spending EXP in a class, the EXP
    // spent is refunded": the race's abilities, a breakthrough's, and those of
    // classes chosen before this one.
    const knownFirst = [
      ...raceItems.flatMap((race) => raceAbilityIds(race.system)),
      ...breakthroughItems.map((item) => item.system.relationships?.granted_ability).filter(Boolean)
    ];
    const refundedLevels = (entry, level) => {
      const position = pickedClasses.findIndex((picked) => picked.entry.id === entry.id);
      const known = new Set([...knownFirst, ...pickedClasses.slice(0, position < 0 ? undefined : position)
        .flatMap((picked) => classFeatureGrants(picked.entry.system, picked.pick.level).map((grant) => grant.stableId))]);
      return classFeatureGrants(entry.system, level)
        .filter((grant) => grant.requiredLevel > freeLevel(entry) && known.has(grant.stableId))
        .map((grant) => grant.requiredLevel);
    };
    const costAt = (entry, level) => {
      const refunded = refundedLevels(entry, level);
      const waived = refunded.includes(1) ? 0 : waiverFor(entry)?.discount ?? 0;
      return Math.max(0, creationClassCost(entry.system, level) - waived -
        (freeLevel(entry) ? creationClassCost(entry.system, freeLevel(entry)) : 0) -
        refunded.reduce((total, step) => total + creationStepCost(entry.system, step), 0));
    };
    const racialClasses = classes.filter((entry) => freeLevel(entry))
      .map((entry) => ({ name: entry.name, level: freeLevel(entry) }));
    const interludeSpent = pickedClasses.filter(({ entry }) => !freeLevel(entry)).length;
    const interludeLeft = p.startingInterludePoints - interludeSpent;
    const classCost = pickedClasses.reduce((total, { pick, entry }) => total + costAt(entry, pick.level), 0);
    // A Human's extra 100 EXP can go to either: what one side needs beyond its
    // own budget is gone for the other.
    const ambition = raceAmbitionExp(raceItems[0]?.system.ambition);
    const classBudget = expBudget + ambition - Math.max(0, breakthroughExpSpent - s.breakthroughBudget);
    const breakthroughBudget = s.breakthroughBudget + ambition - Math.max(0, classCost - expBudget);
    const classExpLeft = classBudget - classCost;
    const breakthroughExpLeft = breakthroughBudget - breakthroughExpSpent;
    // "1000 EXP that must be spent on classes": the rest is lost, except on a
    // character finished before that was so, whose leftover may be spent by now.
    const created = this.actor.getFlag?.("lyrian-chronicles", "characterCreation") ?? {};
    const keepsUnspent = Boolean(created.applied) && !created.unspentLost;
    const classExpLost = keepsUnspent ? 0 : Math.max(0, expBudget - classCost);
    const pickedItems = [...raceItems, ...pickedClasses.map(classItem), ...breakthroughItems];

    const richParents = breakthroughEntries.some((entry) =>
      s.breakthroughIds.includes(entry.id) && entry.system.stableId === LYRIAN.richParents.stableId);
    const raceNames = raceEntries.map((entry) => entry.name);
    const raceFamilies = Object.fromEntries(raceEntries
      .filter((entry) => entry.system.raceKind === "ancestry")
      .map((entry) => [entry.name, entry.system.primaryRace]));
    // A hybrid's ancestry belongs to a second family, and that family's
    // breakthroughs are theirs too: a Faerie-Chimera is also a Fae.
    const characterRaces = [...new Set([
      selectedRace?.name, selectedAncestry?.name, selectedAncestry?.system.primaryRace
    ].filter(Boolean))];
    const label = (check) => game.i18n.format(check.labelKey, check.labelData ?? {});
    // Elements that could still be picked: the choice itself is made later.
    const openElements = [
      ...breakthroughItems.some((item) => item.system.stableId === "breakthrough--elemental-affinity")
        ? Object.keys(ELEMENTAL_MASTERIES) : [],
      ...raceItems.flatMap((race) => raceChoiceSlots(race.system, pickedItems)
        .filter((slot) => slot.key === "element" && !slot.value).flatMap((slot) => slot.options.map(({ value }) => value)))
    ];
    const breakthroughStates = this._breakthroughRequirementStates(breakthroughEntries, {
      classes: pickedClasses.map(({ pick, entry }) => ({
        name: entry.name,
        tier: Math.max(1, Number(entry.system.tier) || 1),
        level: normalizeClassLevel(pick.level)
      })),
      breakthroughIds: [
        ...s.breakthroughIds,
        ...(s.raceMode === "hybrid" && selectedHybridBreakthrough ? [selectedHybridBreakthrough.id] : [])
      ],
      races: characterRaces
    }, { classes, races: raceEntries });
    const breakthroughs = breakthroughEntries
      .filter((entry) => !hybridStableIds.has(entry.system.stableId))
      .map((entry) => {
        const selected = s.breakthroughIds.includes(entry.id);
        const profile = breakthroughProfile(entry, {
          raceNames, raceFamilies, characterRaces, expLeft: breakthroughExpLeft
        });
        const requirement = breakthroughRequirementState(
          breakthroughStates.get(entry.id), profile, entry.system.requirements
        );
        const barred = s.mirane && isMiraneRestrictedBreakthrough(entry, profile);
        const requirementLocked = requirement.locked || barred;
        const available = profile.affordable && !requirementLocked;
        const copies = breakthroughCopies(entry, s.breakthroughQty);
        const nextCost = repeatedBreakthroughCost(
          entry.system.expCost, entry.system.description, copies.length
        );
        return {
          ...entry,
          ...profile,
          quantity: selected ? copies.length : 1,
          lineCost: selected ? copies.reduce((sum, cost) => sum + cost, 0) : profile.cost,
          repeatable: Boolean(entry.system.repeatable),
          canLower: selected && copies.length > 1,
          canRaise: selected && Boolean(entry.system.repeatable) && nextCost <= breakthroughExpLeft,
          barred,
          selected,
          // A pick stays removable even if a later change broke its
          // prerequisite; that shows on the row and in Review instead.
          locked: !selected && !available,
          requirementLocked,
          blockers: [
            ...(requirement.wrongRace
              ? [game.i18n.format("LYRIAN.Requirement.Check.BeRace", { names: requirement.races.join(" / ") })]
              : []),
            ...requirement.blockers.map(label)
          ],
          warnings: requirement.warnings.map(label),
          manual: requirement.manual,
          requirementsMet: !requirementLocked,
          tags: filterTags({ affordable: available, selected, group: profile.group })
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const selectedBreakthroughs = breakthroughs.filter((entry) => entry.selected);
    // Racial picks for the character's own race lead; everyone else's are
    // folded away, since a Fae has no use for twelve Chimera breakthroughs.
    const breakthroughGroups = [
      { key: "yours", label: "LYRIAN.Creation.BreakthroughGroup.yours", open: true },
      { key: "general", label: "LYRIAN.Creation.BreakthroughGroup.general", open: true },
      {
        key: "other",
        label: characterRaces.length
          ? "LYRIAN.Creation.BreakthroughGroup.other"
          : "LYRIAN.Creation.BreakthroughGroup.racial",
        open: false
      }
    ].map((group) => {
      const entries = breakthroughs.filter((entry) => entry.group === group.key);
      return { ...group, entries, open: group.open || entries.some((entry) => entry.selected) };
    }).filter((group) => group.entries.length);

    const equipmentClimTotal = wizardStartingClim(s.mirane) + (richParents ? LYRIAN.richParents.extraClim : 0);
    // Everything can be bought several times over from its one row.
    const quantityOf = (pack, id) => equipmentQuantity(s.equipmentQty, `${pack}:${id}`);
    const equipmentSpent = equipmentGroups.flatMap((entries, index) => entries
      .filter((entry) => s.equipmentIds.includes(`${EQUIPMENT_PACKS[index]}:${entry.id}`))
      .map((entry) => numberFrom(entry.system.cost) * quantityOf(EQUIPMENT_PACKS[index], entry.id)))
      .reduce((total, cost) => total + cost, 0);
    const equipmentClimLeft = equipmentClimTotal - equipmentSpent;
    const miraneKit = s.mirane ? equipmentGroups.flat().find(
      (entry) => entry.system.stableId === LYRIAN.mirane.kitStableId
    ) ?? null : null;
    const equipmentCategories = EQUIPMENT_CATEGORIES.map((category, index) => {
      const entries = (equipmentGroups[index] ?? []).map((entry) => {
        const key = `${category.pack}:${entry.id}`;
        const selected = s.equipmentIds.includes(key);
        // No one price means it isn't sold here: a relic, or a gun built from
        // another. "3000 Clim they can spend on basic equipment."
        const price = printedPrice(entry.system.cost);
        const cost = price ?? 0;
        const noPrice = price === null;
        const affordable = !noPrice && cost <= equipmentClimLeft;
        const quantity = selected ? quantityOf(category.pack, entry.id) : 1;
        return {
          ...entry,
          key,
          packName: category.pack,
          cost,
          noPrice,
          quantity,
          lineCost: cost * quantity,
          canLower: selected && quantity > 1,
          canRaise: selected && quantity < MAX_EQUIPMENT_QUANTITY && affordable,
          burden: numberFrom(entry.system.burden),
          kind: entry.system.subType || entry.system.category || "",
          selected,
          locked: !selected && !affordable,
          tags: filterTags({ category: category.pack, affordable, selected })
        };
      }).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      return { ...category, entries, count: entries.length };
    }).filter((category) => category.entries.length);
    const equipment = equipmentCategories.flatMap((category) => category.entries);
    const selectedEquipment = equipment.filter((entry) => entry.selected)
      .sort((a, b) => a.name.localeCompare(b.name));
    const equipmentBurden = selectedEquipment.reduce((total, entry) => total + entry.burden * entry.quantity, 0) +
      numberFrom(miraneKit?.system.burden);
    const equipmentCount = selectedEquipment.reduce((total, entry) => total + entry.quantity, 0);
    const skillPointsLeft = s.skillPoints - creationSkillPointsSpent(s);
    const skillsComplete = skillPointsLeft === 0 &&
      raceSkillPools.every((pool) => pool.remaining === 0);
    const requirementStates = this._classRequirementStates(classes, {
      classes: pickedClasses.map(({ pick, entry }) => ({
        name: entry.name,
        tier: Math.max(1, Number(entry.system.tier) || 1),
        level: normalizeClassLevel(pick.level)
      })),
      breakthroughs: [
        ...selectedBreakthroughs.map((entry) => entry.name),
        ...(s.raceMode === "hybrid" && selectedHybridBreakthrough ? [selectedHybridBreakthrough.name] : [])
      ],
      races: characterRaces,
      elements: masteredElements([...raceItems, ...breakthroughItems]),
      classElements: pickedClasses.map((picked) => ({
        name: picked.entry.name,
        free: Boolean(freeLevel(picked.entry) || waiverFor(picked.entry)),
        elements: masteredElements([classItem(picked)]),
        open: classPassiveRows(classItem(picked)).filter((row) => row.key === "element" && !row.complete)
          .flatMap((row) => row.slots[0].options.map(({ value }) => value.split(".")[1]))
      })),
      openElements
    }, { breakthroughs: breakthroughEntries, races: raceEntries });
    const classViews = classes.map((entry) => {
      const tier = Math.max(1, Number(entry.system.tier) || 1);
      const pick = s.classPicks.find((candidate) => candidate.id === entry.id);
      const selected = Boolean(pick);
      const level = normalizeClassLevel(pick?.level ?? 1);
      const racial = freeLevel(entry);
      const cost = costAt(entry, level);
      const unlockCost = costAt(entry, 1);
      // A class that comes with the race asks for nothing first.
      const waiver = waiverFor(entry);
      const requirement = racial || waiver ? classRequirementState()
        : requirementStates.get(entry.id) ?? classRequirementState();
      const noInterlude = !selected && !racial && interludeLeft < 1;
      const affordable = selected || (unlockCost <= classExpLeft && !noInterlude);
      const barred = s.mirane && isMiraneRestrictedClass(entry);
      const available = affordable && !requirement.locked && !barred;
      const abilities = this._classAbilities(entry.system);
      const otherSpend = classCost - (selected ? cost : 0);
      return {
        ...entry,
        tier,
        level,
        cost,
        unlockCost,
        selected,
        affordable,
        // A picked class stays changeable even if a later edit broke its
        // prerequisite; that shows as a warning on the row and in Review.
        locked: !selected && !available,
        barred,
        racial,
        waived: Boolean(waiver),
        freeExp: creationClassCost(entry.system, level) - cost,
        refundedLevels: refundedLevels(entry, level),
        refunds: abilities.filter((ability) => refundedLevels(entry, level).includes(ability.level))
          .map((ability) => ability.name).join(", "),
        noInterlude,
        requirementLocked: requirement.locked || barred,
        abilities,
        blockers: requirement.blockers.map(label),
        warnings: requirement.warnings.map(label),
        manual: requirement.manual,
        unlocked: tier > 1 && requirement.unlocked,
        requirementsMet: !requirement.locked && !barred && !requirement.warnings.length,
        roles: [entry.system.role1, entry.system.role2].filter(Boolean).join(" · "),
        difficulty: Number(entry.system.difficulty) || 0,
        requirements: requirementText(entry.system.requirements),
        tags: [
          filterTags({ affordable: available, selected }),
          ...[entry.system.role1, entry.system.role2].filter(Boolean).map((role) => `role:${role}`),
          Number(entry.system.difficulty) ? `difficulty:${Number(entry.system.difficulty)}` : ""
        ].filter(Boolean).join(" "),
        levels: selected
          ? Array.from({ length: p.maxClassLevel }, (_, index) => {
            const choice = index + 1;
            const choiceCost = costAt(entry, choice);
            return {
              level: choice,
              cost: choiceCost,
              mastered: choice === p.maxClassLevel,
              affordable: choice >= racial && otherSpend + choiceCost <= classBudget,
              gains: abilities.filter((ability) => ability.level === choice).map((ability) => ability.name).join(", ") ||
                passiveLabel(entry.system, choice)
            };
          })
          : []
      };
    });
    // Classes are grouped by their own tier so the list reads as a progression
    // ladder rather than one long alphabetical run.
    const classGroups = Array.from(
      classViews.reduce((groups, entry) => {
        if (!groups.has(entry.tier)) groups.set(entry.tier, []);
        groups.get(entry.tier).push(entry);
        return groups;
      }, new Map()),
      ([tier, entries]) => ({
        tier,
        classes: entries.sort((a, b) => a.name.localeCompare(b.name)),
        unlockedCount: entries.filter((entry) => entry.unlocked && !entry.locked).length,
        // Tier 1 is where nearly every character starts. A higher tier opens
        // once it holds a pick, or once the picks have unlocked something in it.
        open: tier === 1 || entries.some((entry) => entry.selected || (entry.unlocked && !entry.locked))
      })
    ).sort((a, b) => a.tier - b.tier);
    const classPicksView = s.classPicks
      .map((pick) => classViews.find((entry) => entry.id === pick.id))
      .filter(Boolean);
    const classRequirementsMet = classPicksView.every((entry) => entry.requirementsMet);
    const statsComplete =
      Object.keys(s.mainAssign).length === 4 && Object.keys(s.subAssign).length === 5;
    const skillBase = this._subStatTotals(selectedRace, selectedAncestry);
    const suited = new Set(pickedClasses.flatMap(({ entry }) => skillsNamedBy(entry.system.skills)));
    const clanSkills = raceChoiceSkills(raceItems);
    const skills = Object.entries(LYRIAN.skills).map(([key, def]) => {
      const ranks = s.skillSpend[key] ?? 0;
      const racial = raceSkillPools.reduce(
        (total, pool) => total + (pool.skills.find((skill) => skill.key === key)?.ranks ?? 0), 0
      ) + (clanSkills[key] ?? 0);
      return {
        key,
        group: def.stat,
        label: game.i18n.localize(def.label),
        hint: `LYRIAN.Creation.SkillHint.${key}`,
        stat: game.i18n.localize(LYRIAN.subStats[def.stat]),
        ranks,
        racial,
        total: skillBase[def.stat] + ranks + racial,
        suited: suited.has(key),
        canLower: ranks > 0,
        canRaise: skillPointsLeft > 0
      };
    });
    // What the sheet will show, before armour and the picks made there.
    const race = racialTraits(raceItems);
    const fromClasses = classPassiveBonuses(pickedItems);
    const fromBreakthroughs = breakthroughBonuses(pickedItems);
    const raceBonuses = raceItems.map((entry) => selectedRaceBonuses(entry.system).main);
    const mainTotal = (key) => (s.mainAssign[key] ?? 0) + (Number(race.main[key]) || 0) +
      raceBonuses.reduce((total, bonus) => total + (Number(bonus[key]) || 0), 0);
    const [power, focus, agility, toughness] = ["power", "focus", "agility", "toughness"].map(mainTotal);
    const preview = [
      ["Hp", 20 + toughness * 10 + fromClasses.hp],
      ["Mana", 6 + power + fromClasses.mana + fromBreakthroughs.mana],
      ["Rp", LYRIAN.actionEconomy.heroic.rp + agility],
      ["Evasion", 7 + agility + race.evasion],
      ["Potency", 11 + focus],
      ["Guard", toughness + race.guard],
      ["Initiative", agility + fromClasses.initiative + fromBreakthroughs.initiative],
      ["Speed", (race.speed || LYRIAN.baseSpeed) + fromBreakthroughs.speed]
    ].map(([key, value]) => ({
      label: `LYRIAN.Creation.Preview.${key}`, hint: `LYRIAN.Creation.PreviewHint.${key}`, value
    }));
    const raceChoices = raceItems.map((entry) => ({
      id: entry.id, name: entry.name, slots: raceChoiceSlots(entry.system, pickedItems)
    })).filter((entry) => entry.slots.length);
    const raceTraits = s.step === "race" ? await this._raceTraits(raceItems) : [];

    const skillGroups = Object.entries(LYRIAN.subStats).map(([key, statLabel]) => ({
      key,
      label: game.i18n.localize(statLabel),
      base: skillBase[key],
      skills: skills.filter((skill) => skill.group === key)
    }));
    const raceComplete = !!selectedRace &&
      (!selectedRace.system.attributeBonuses?.chooseMain || !!s.raceMainChoice) &&
      (!selectedRace.system.attributeBonuses?.chooseSub || !!s.raceSubChoice) &&
      (!ancestries.length || !!s.ancestryId) &&
      (!(selectedRace.system.variants?.length) || !!s.raceVariant) &&
      (s.raceMode !== "hybrid" || (hybridValidation?.valid && !!selectedHybridBreakthrough));
    const creationChecks = [
      { key: "race", step: "race", label: game.i18n.localize("LYRIAN.Creation.Check.Race"), complete: raceComplete },
      { key: "classes", step: "classes", label: game.i18n.localize("LYRIAN.Creation.Check.Classes"), complete: classPicksView.length > 0 && classExpLeft >= 0 && interludeLeft >= 0 },
      { key: "classRequirements", step: "classes", label: game.i18n.localize("LYRIAN.Creation.Check.ClassRequirements"), complete: classRequirementsMet },
      { key: "breakthroughs", step: "breakthroughs", label: game.i18n.localize("LYRIAN.Creation.Check.Breakthroughs"), complete: breakthroughExpLeft >= 0 },
      { key: "breakthroughRequirements", step: "breakthroughs", label: game.i18n.localize("LYRIAN.Creation.Check.BreakthroughRequirements"), complete: selectedBreakthroughs.every((entry) => entry.requirementsMet) },
      { key: "stats", step: "stats", label: game.i18n.localize("LYRIAN.Creation.Check.Stats"), complete: statsComplete },
      { key: "skills", step: "stats", label: game.i18n.localize("LYRIAN.Creation.Check.Skills"), complete: skillsComplete },
      { key: "equipment", step: "equipment", label: game.i18n.localize("LYRIAN.Creation.Check.Equipment"), complete: equipmentClimLeft >= 0 }
    ];
    const creationReady = creationChecks.every((check) => check.complete);
    const checkFor = (key) => creationChecks.find((check) => check.key === key)?.complete ?? false;
    const stepIndex = Math.max(0, CREATION_STEPS.indexOf(s.step));
    // Breakthroughs and equipment are optional, so they show a count rather
    // than a tick that would read as "done" before anything was looked at.
    const steps = CREATION_STEPS.map((id) => {
      const count = id === "breakthroughs" ? s.breakthroughIds.length
        : id === "equipment" ? equipmentCount : 0;
      const over = (id === "breakthroughs" && breakthroughExpLeft < 0) ||
        (id === "equipment" && equipmentClimLeft < 0);
      const complete = {
        race: raceComplete,
        classes: checkFor("classes") && classRequirementsMet,
        stats: statsComplete && skillsComplete,
        review: creationReady
      }[id] ?? false;
      return {
        id,
        active: id === s.step,
        complete: complete && !over,
        count,
        over,
        label: `LYRIAN.Creation.Step.${id}`
      };
    });
    const budget = (key, step, label, left, total) => ({
      key, step, label, left, total, over: left < 0, focus: step === s.step
    });
    const budgets = [
      budget("class", "classes", "LYRIAN.Creation.Budget.class", classExpLeft, classBudget),
      budget("breakthrough", "breakthroughs", "LYRIAN.Creation.Budget.breakthrough",
        breakthroughExpLeft, breakthroughBudget),
      budget("skills", "stats", "LYRIAN.Creation.Budget.skills", skillPointsLeft, s.skillPoints),
      budget("clim", "equipment", "LYRIAN.Creation.Budget.clim", equipmentClimLeft, equipmentClimTotal)
    ];

    return {
      actor: this.actor,
      state: s,
      config: LYRIAN,
      steps,
      budgets,
      previousStep: CREATION_STEPS[stepIndex - 1] ?? null,
      nextStep: CREATION_STEPS[stepIndex + 1] ?? null,
      unusedMain: unusedArrayValues(LYRIAN.mainStatArray, usedMain).join(", "),
      unusedSub: unusedArrayValues(LYRIAN.subStatArray, usedSub).join(", "),

      mainStats: Object.entries(LYRIAN.mainStats).map(([key, label]) => ({
        key,
        label: game.i18n.localize(label),
        hint: `LYRIAN.Creation.StatHint.${key}`,
        assigned: s.mainAssign[key] ?? null,
        options: freeStatValues(LYRIAN.mainStatArray, usedMain, s.mainAssign[key])
      })),

      subStats: Object.entries(LYRIAN.subStats).map(([key, label]) => ({
        key,
        label: game.i18n.localize(label),
        hint: `LYRIAN.Creation.StatHint.${key}`,
        assigned: s.subAssign[key] ?? null,
        options: freeStatValues(LYRIAN.subStatArray, usedSub, s.subAssign[key])
      })),

      statsComplete,

      races,
      ancestries,
      selectedRace,
      selectedAncestry,
      hybridMode: s.raceMode === "hybrid",
      hybridChoices,
      hybridPrimaryOptions,
      selectedHybridBreakthrough,
      hybridCost: hybrid?.cost ?? 200,
      hybridBudgetRemaining: breakthroughExpLeft,
      showRaceAmbition: Boolean(selectedRace?.system.ambition) &&
        !(s.raceMode === "hybrid" && s.hybridType === "humanChimera"),
      raceNeedsMainChoice: !!selectedRace?.system.attributeBonuses?.chooseMain,
      raceNeedsSubChoice: !!selectedRace?.system.attributeBonuses?.chooseSub,
      raceVariants: selectedRace?.system.variants ?? [],
      raceComplete,
      mainStatChoices: Object.entries(LYRIAN.mainStats).map(([key, label]) => ({ key, label: game.i18n.localize(label) })),
      subStatChoices: Object.entries(LYRIAN.subStats).map(([key, label]) => ({ key, label: game.i18n.localize(label) })),
      classes,
      classGroups,
      classPicks: classPicksView,
      classCost,
      classExpLeft,
      racialClasses,
      interludeLeft,
      interludeSpent,
      creationChecks,
      creationReady,
      breakthroughs,
      breakthroughGroups,
      selectedBreakthroughs,
      breakthroughExpSpent,
      breakthroughExpLeft,
      equipment,
      equipmentCategories,
      selectedEquipment,
      equipmentSpent,
      equipmentBurden,
      equipmentCount,
      equipmentClimLeft,
      equipmentClimTotal,

      expBudget,
      classExpLost,
      keepsUnspent,
      ambition,
      pickedItems,
      preview,
      raceChoices,
      raceTraits,
      slowStarter,
      miraneKit,
      miraneExtraClim: LYRIAN.mirane.extraClim,
      classRoles: [...new Set(classes.flatMap((entry) => [entry.system.role1, entry.system.role2]))]
        .filter(Boolean).sort((a, b) => a.localeCompare(b)),
      classDifficulties: [...new Set(classes.map((entry) => Number(entry.system.difficulty) || 0))]
        .filter(Boolean).sort((a, b) => a - b),

      skills,
      skillGroups,
      skillPips: Array.from({ length: s.skillPoints }, (_, index) => index < s.skillPoints - skillPointsLeft),
      canClearSkills: skillPointsLeft < s.skillPoints,
      skillPointsLeft,
      skillsComplete,
      raceSkillPools,
      expertises: s.expertises.map((entry) => ({
        ...entry,
        skillLabel: game.i18n.localize(LYRIAN.skills[entry.skill]?.label ?? entry.skill),
        ranks: entry.points * 2,
        canRaise: skillPointsLeft > 0 && entry.points < MAX_EXPERTISE_POINTS
      })),
      canAddExpertise: skillPointsLeft > 0,

      mainArray: LYRIAN.mainStatArray.join(", "),
      subArray: LYRIAN.subStatArray.join(", "),
      isStep: (id) => s.step === id
    };
  }

  /* -------------------------------------------- */

  /**
   * @override
   * Capture once, before the first part is swapped out. The scrolling element
   * here is .lyr-creation-step, which lives inside the part and is therefore
   * rebuilt from scratch, so its offset has to be read before it is gone.
   */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState?.(partId, newElement, priorElement, state);
    this.#scrollOffsets ??= captureScroll(this.element);
    this.#anchorOffset ??= measureAnchor(this.element, this.#anchorKey) ?? this.#eventOffset;
  }

  /**
   * The row the player last pressed, and its distance from the window top:
   * measured when the click or key press happened, and again just before the
   * old content is swapped out.
   */
  #anchorKey = null;
  #anchorOffset = null;
  #eventOffset = null;

  /** @override Note which row each click or key press belongs to. */
  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    const note = (event) => {
      this.#anchorKey = event.target?.closest?.("[data-anchor]")?.dataset.anchor ?? null;
      this.#eventOffset = measureAnchor(this.element, this.#anchorKey);
      // A section opened by the template's default, not by a click, may never
      // have been recorded; record it now so the re-render cannot fold it
      // shut under the row being pressed.
      const section = event.target?.closest?.("details[data-detail-key]");
      if (section?.open && !event.target.closest("summary")) {
        this.openDetails.set(section.dataset.detailKey, true);
      }
    };
    // Capture phase, so it is noted before the action or change re-renders.
    // Change and click are what re-render, so the row is measured again then.
    for (const type of ["pointerdown", "keydown", "click", "change"]) {
      this.element.addEventListener(type, note, true);
    }
  }

  /** Offsets held between the pre-sync capture and the post-render restore. */
  #scrollOffsets = null;

  /** @override Restore once the replacement content is actually in the DOM. */
  _onRender(context, options) {
    this.#onRenderSearch(context, options);
    this.element.querySelector('[name="newExpertise.name"]')?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      LyrianCharacterCreation.#onAddExpertise.call(this);
    });
    restoreScroll(this.element, this.#scrollOffsets);
    // Then pin the pressed row in place, since the content above it may have
    // grown or shrunk; the restored offset stays as the fallback.
    const key = this.#anchorKey;
    const offset = this.#anchorOffset ?? this.#eventOffset;
    restoreAnchor(this.element, key, offset);
    this.#scrollOffsets = null;
    this.#anchorOffset = null;
    this.#eventOffset = null;
    // Foundry puts focus back on the pressed control after the swap, and the
    // browser scrolls a focused control into view; pin the row once more on
    // the next frame so that, or a late layout change, cannot move it.
    if (key && Number.isFinite(offset)) {
      globalThis.requestAnimationFrame?.(() => {
        if (this.#anchorKey === key) restoreAnchor(this.element, key, offset);
      });
    }
  }

  /**
   * Wire the pick-list search boxes, filter chips and fold-out sections.
   *
   * Filtering runs against the DOM instead of the form pipeline on purpose: the
   * wizard re-renders on every form change, so routing search text through it
   * would tear the input out from under the cursor on each keystroke.
   */
  #onRenderSearch(context, options) {
    super._onRender?.(context, options);
    for (const details of this.element.querySelectorAll("details[data-detail-key]")) {
      const key = details.dataset.detailKey;
      // A section the player opened or closed stays that way when adding an
      // entry re-renders the step; otherwise the template's default applies.
      if (this.openDetails.has(key)) details.open = this.openDetails.get(key);
      const list = details.closest("[data-search-scope]")?.dataset.searchScope;
      details.addEventListener("toggle", () => {
        // A search opens folded sections to show its matches; that is not the
        // player choosing to keep them open once the search is cleared.
        if (list && this.searchQueries[list]?.trim()) return;
        this.openDetails.set(key, details.open);
      });
    }
    for (const chip of this.element.querySelectorAll("[data-filter-list]")) {
      const { filterList: list, filterKey: key, filterValue: value } = chip.dataset;
      chip.classList.toggle("is-active", (this.pickFilters[list]?.[key] ?? "all") === value);
      chip.setAttribute("aria-pressed", String(chip.classList.contains("is-active")));
      chip.addEventListener("click", () => {
        (this.pickFilters[list] ??= {})[key] = value;
        for (const other of this.element.querySelectorAll(
          `[data-filter-list="${list}"][data-filter-key="${key}"]`
        )) {
          other.classList.toggle("is-active", other === chip);
          other.setAttribute("aria-pressed", String(other === chip));
        }
        this._applySearch(list);
      });
    }
    const lists = [...this.element.querySelectorAll("[data-search-scope]")]
      .map((scope) => scope.dataset.searchScope);
    for (const input of this.element.querySelectorAll("[data-search-list]")) {
      const list = input.dataset.searchList;
      input.value = this.searchQueries[list] ?? "";
      input.addEventListener("input", () => {
        this.searchQueries[list] = input.value;
        this._applySearch(list);
      });
    }
    for (const list of lists) this._applySearch(list);
  }

  /** Hide entries that do not match the stored query or chips, plus any emptied group. */
  _applySearch(list) {
    const scope = this.element.querySelector(`[data-search-scope="${list}"]`);
    if (!scope) return;
    const query = this.searchQueries[list] ?? "";
    const filters = this.pickFilters[list] ?? {};

    for (const entry of scope.querySelectorAll("[data-search-name]")) {
      const visible = matchesSearch(entry.dataset.searchName, query) &&
        passesFilters(entry.dataset.tags ?? "", filters);
      entry.classList.toggle("is-filtered", !visible);
    }
    // A tier heading with everything filtered out from under it is just noise.
    for (const group of scope.querySelectorAll("[data-search-group]")) {
      const remaining = group.querySelectorAll("[data-search-name]:not(.is-filtered)").length;
      group.classList.toggle("is-filtered", remaining === 0);
      // Searching should find things in folded sections too.
      if (query.trim() && remaining && group.tagName === "DETAILS") group.open = true;
      const counter = group.querySelector("[data-search-count]");
      if (counter) counter.textContent = String(remaining);
    }
    const noMatches = scope.querySelector("[data-search-empty]");
    if (noMatches) {
      const remaining = scope.querySelectorAll("[data-search-name]:not(.is-filtered)").length;
      noMatches.classList.toggle("is-filtered", remaining > 0);
    }
  }

  /**
   * Check every class's requirement against the classes, breakthroughs and
   * races chosen so far. The full pass reads ~190 requirements, so the result
   * is reused until one of those three choices changes; a skill +/- or an
   * equipment pick re-renders without re-checking.
   */
  _classRequirementStates(classes, chosen, { breakthroughs = [], races = [] } = {}) {
    const key = JSON.stringify([classes.length, chosen]);
    if (this.#requirementCache?.key === key) return this.#requirementCache.states;
    const catalog = {
      classes: classes.map((entry) => ({ name: entry.name, tier: Number(entry.system.tier) || 1 })),
      breakthroughs: breakthroughs.map((entry) => entry.name),
      races: races.map((entry) => entry.name)
    };
    // A class cannot be its own prerequisite.
    const evaluate = (entry, known) => evaluateRequirement(entry.system.requirements, {
      atCharacterCreation: true,
      catalog,
      actor: { ...chosen, ...known, classes: chosen.classes.filter((pick) => pick.name !== entry.name) },
      subject: entry.name
    });
    // Nor can two open each other by the element each teaches: a class adds
    // its element only once it is open without the one being checked.
    const picks = (chosen.classElements ?? []).map((pick) => ({
      ...pick, entry: classes.find((entry) => entry.name === pick.name)
    })).filter((pick) => pick.entry);
    const elementsWithout = (name) => {
      const known = { elements: [...chosen.elements ?? []], openElements: [...chosen.openElements ?? []] };
      let waiting = picks.filter((pick) => pick.name !== name);
      for (let added = true; added;) {
        const ready = waiting.filter((pick) => pick.free || evaluate(pick.entry, known).status !== "fail");
        added = ready.length > 0;
        waiting = waiting.filter((pick) => !ready.includes(pick));
        known.elements.push(...ready.flatMap((pick) => pick.elements));
        known.openElements.push(...ready.flatMap((pick) => pick.open));
      }
      return known;
    };
    const shared = elementsWithout("");
    const states = new Map(classes.map((entry) => [entry.id, classRequirementState(
      evaluate(entry, picks.some((pick) => pick.name === entry.name) ? elementsWithout(entry.name) : shared),
      entry.system.requirements
    )]));
    this.#requirementCache = { key, states };
    return states;
  }

  /** Whether a class on the sheet came from an earlier run of this wizard. */
  #wizardMade(item) {
    return Boolean(item.getFlag?.("lyrian-chronicles", "creationPick") ||
      this.#restoredPicks?.classItemIds?.includes(item.id));
  }

  /** Skill points a race, a breakthrough or a class gives, by skill, after this run. */
  #grantedSkillPoints(context, previousPicks = {}) {
    // Only what stays on the sheet: a class taken off takes its points along,
    // and one picked at a lower level its later ones.
    const left = new Map(context.selectedBreakthroughs.map((entry) => [entry.system.stableId, entry.quantity]));
    const staying = itemList(this.actor.items).flatMap((item) => {
      if (item.type === "breakthrough") {
        if (!item.getFlag?.("lyrian-chronicles", "creationPick")) return [item];
        const copies = left.get(item.system.stableId) ?? 0;
        left.set(item.system.stableId, copies - 1);
        return copies > 0 ? [item] : [];
      }
      if (item.type !== "class") return [];
      const pick = context.classPicks.find((entry) => entry.system.stableId === item.system.stableId);
      if (!pick) return this.#wizardMade(item) ? [] : [item];
      const before = previousPicks.classPicks?.find((entry) => entry.id === pick.id)?.level ?? pick.level;
      const since = Math.max(0, item.system.abilitiesUnlocked - before);
      return [{ type: "class", system: { ...item.system, abilitiesUnlocked: normalizeClassLevel(pick.level + since) } }];
    });
    const points = { ...breakthroughBonuses(staying).skills };
    const add = (key, value) => { points[key] = (points[key] ?? 0) + (Number(value) || 0); };
    for (const [key, value] of Object.entries(classPassiveBonuses(staying).skills)) add(key, value);
    for (const pool of context.raceSkillPools) for (const skill of pool.skills) add(skill.key, skill.ranks);
    for (const [key, value] of Object.entries(raceChoiceSkills(context.pickedItems))) add(key, value);
    return points;
  }

  /**
   * The skill ranks and expertises this run writes. A reopened wizard takes the
   * earlier run's back and adds this one's; what was raised since is later
   * progress and stays. A rank that comes out the same is not written.
   */
  #skillPlan(raw, previousCreation, previousPicks) {
    const s = this.creationState;
    const update = {};
    // Saved as a list so each run replaces it: a merged object kept the
    // picks of every earlier run.
    const previousSkills = Array.isArray(previousCreation.skills) ? previousCreation.skills : [];
    const earlierRanks = Object.fromEntries(previousSkills.map(({ key, ranks }) => [key, Number(ranks) || 0]));
    for (const key of new Set([...Object.keys(earlierRanks), ...Object.keys(s.skillSpend)])) {
      const current = Number(raw.skills?.[key]?.rank) || 0;
      const since = previousCreation.skills ? Math.max(0, current - (earlierRanks[key] ?? 0)) : 0;
      const rank = (s.skillSpend[key] ?? 0) + since;
      if (rank !== current) update[`system.skills.${key}.rank`] = rank;
    }
    // Expertises: the last run's come off, this run's go on, two ranks a point.
    const earlier = previousPicks.expertises ?? [];
    for (const skill of new Set([...earlier, ...s.expertises].map((entry) => entry.skill))) {
      const list = Array.from(raw.skills?.[skill]?.expertises ?? [],
        ({ name, rank }) => ({ name, rank: Number(rank) || 0 }));
      const change = (entries, sign) => {
        for (const { name, points } of entries.filter((entry) => entry.skill === skill)) {
          const held = list.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
          if (held) held.rank = Math.max(0, held.rank + sign * points * 2);
          else if (sign > 0) list.push({ name, rank: points * 2 });
        }
      };
      change(earlier, -1);
      change(s.expertises, 1);
      update[`system.skills.${skill}.expertises`] = list.filter((entry) => entry.rank > 0 ||
        !earlier.some((old) => old.skill === skill && old.name.toLowerCase() === entry.name.toLowerCase()));
    }
    return update;
  }

  /** Picks read off a character an older version made; see #restoreFromActor. */
  #restoredPicks = null;
  #actorRestored = false;

  /**
   * A character finished by an earlier version saved no picks: read them back
   * off the sheet, as far as it still shows them.
   */
  #restoreFromActor({ raceEntries, breakthroughEntries, classes }) {
    if (this.#actorRestored || !raceEntries.length || !classes.length) return;
    this.#actorRestored = true;
    const s = this.creationState;
    const actor = this.actor;
    // Picks the sheet can change too, so it has the last word.
    for (const item of itemList(actor?.items)) {
      const entry = item.type === "race" && raceEntries.find((race) => race.system.stableId === item.system.stableId);
      if (entry && Object.keys(item.system.choices ?? {}).length) {
        (s.raceChoices ??= {})[entry.id] = structuredClone(item.system.choices);
      }
    }
    const flag = actor?.getFlag?.("lyrian-chronicles", "characterCreation");
    if (flag?.applied && typeof flag.picks !== "string" && !s.raceId && !s.classPicks.length) {
      const owned = itemList(actor.items);
      const entryFor = (item, entries) => entries.find((entry) => entry.system.stableId === item?.system.stableId);
      const primary = owned.find((item) => item.type === "race" && item.system.raceKind === "primary");
      const ancestry = owned.find((item) => item.type === "race" && item.system.raceKind === "ancestry");
      const race = entryFor(primary, raceEntries);
      if (race) {
        s.raceId = race.id;
        s.raceMainChoice = primary.system.selectedMainStat ?? "";
        s.raceSubChoice = primary.system.selectedSubStat ?? "";
        s.raceVariant = primary.system.selectedVariant ?? "";
        s.raceSkillSpend[race.id] = { ...primary.system.selectedSkillBonuses };
        const hybrid = primary.getFlag?.("lyrian-chronicles", "hybridRace");
        if (hybrid?.type) {
          s.raceMode = "hybrid";
          s.hybridType = hybrid.type;
          s.hybridBreakthroughId = breakthroughEntries.find((entry) =>
            entry.system.stableId === hybridRule(hybrid.type)?.breakthroughStableId)?.id ?? null;
        }
      }
      const second = entryFor(ancestry, raceEntries);
      if (second) {
        s.ancestryId = second.id;
        s.raceSkillSpend[second.id] = { ...ancestry.system.selectedSkillBonuses };
      }
      // Levels bought since are more than the starting EXP covers.
      let left = s.expBudget;
      const classItemIds = [];
      for (const item of owned.filter((entry) => entry.type === "class").slice(0, LYRIAN.progression.startingInterludePoints)) {
        const entry = entryFor(item, classes);
        let level = normalizeClassLevel(item.system.abilitiesUnlocked);
        while (entry && level > 1 && creationClassCost(entry.system, level) > left) level -= 1;
        if (!entry || creationClassCost(entry.system, level) > left) continue;
        left -= creationClassCost(entry.system, level);
        s.classPicks.push({ id: entry.id, level });
        classItemIds.push(item.id);
      }
      const fill = (table, source, array, target) => {
        // Highest stat to highest value. One raised since sits above its value,
        // and the difference is put back when the choices are applied.
        const keys = Object.keys(table).sort((a, b) => (Number(source?.[b]?.value) || 0) - (Number(source?.[a]?.value) || 0));
        const values = [...array].sort((a, b) => b - a);
        if (keys.some((key, index) => (Number(source?.[key]?.value) || 0) < values[index])) return;
        keys.forEach((key, index) => { target[key] = values[index]; });
      };
      const raw = actor._source?.system ?? actor.system;
      fill(LYRIAN.mainStats, raw.stats, LYRIAN.mainStatArray, s.mainAssign);
      fill(LYRIAN.subStats, raw.subStats, LYRIAN.subStatArray, s.subAssign);
      this.#restoredPicks = structuredClone({
        classPicks: s.classPicks, mainAssign: s.mainAssign, subAssign: s.subAssign, classItemIds
      });
      for (const { key, ranks } of Array.isArray(flag.skills) ? flag.skills : []) s.skillSpend[key] = Number(ranks) || 0;
    }
    this.#restoreCreationPicks(breakthroughEntries);
    this.#openingPicks ??= this.#picksText();
  }

  #picksRestored = false;

  /**
   * A reopened wizard starts with the breakthroughs its last run bought, so
   * finishing again only drops one the player took off.
   */
  #restoreCreationPicks(entries) {
    if (this.#picksRestored || !entries.length) return;
    this.#picksRestored = true;
    const s = this.creationState;
    if (s.breakthroughIds.length) return;
    for (const entry of entries) {
      const copies = itemList(this.actor?.items).filter((item) => item.type === "breakthrough" &&
        item.getFlag?.("lyrian-chronicles", "creationPick") &&
        item.system.stableId === entry.system.stableId).length;
      if (!copies) continue;
      s.breakthroughIds.push(entry.id);
      if (copies > 1) s.breakthroughQty[entry.id] = copies;
    }
  }

  /** The last requirement pass, keyed by what it was checked against. */
  #requirementCache = null;

  /**
   * Check every breakthrough's requirement against the chosen classes, the
   * other chosen breakthroughs and the character's races. Like the class
   * pass, the result is reused until one of those changes.
   */
  _breakthroughRequirementStates(entries, chosen, { classes = [], races = [] } = {}) {
    const key = JSON.stringify([entries.length, classes.length, chosen]);
    if (this.#breakthroughCache?.key === key) return this.#breakthroughCache.states;
    const classCatalog = classes.map((entry) => ({ name: entry.name, tier: Number(entry.system.tier) || 1 }));
    const raceCatalog = races.map((entry) => entry.name);
    const owned = entries.filter((entry) => chosen.breakthroughIds.includes(entry.id));
    const states = new Map(entries.map((entry) => [entry.id, evaluateRequirement(entry.system.requirements, {
      atCharacterCreation: true,
      catalog: {
        classes: classCatalog,
        // Without itself: "Divine Luck II" also reads as "Divine Luck I".
        breakthroughs: entries.filter((other) => other.id !== entry.id).map((other) => other.name),
        races: raceCatalog
      },
      actor: {
        classes: chosen.classes,
        breakthroughs: owned.filter((other) => other.id !== entry.id).map((other) => other.name),
        races: chosen.races
      }
    })]));
    this.#breakthroughCache = { key, states };
    return states;
  }

  /** The last breakthrough requirement pass. */
  #breakthroughCache = null;

  /* -------------------------------------------- */

  /** The traits a race brings, in the rulebook's words. */
  async _raceTraits(raceItems) {
    if (!raceItems.length) return [];
    const abilities = new Map((await this._packIndex("player-abilities"))
      .map((entry) => [entry.system.stableId, entry]));
    return raceItems.map((race) => ({
      name: race.name,
      traits: raceAbilityIds(race.system).map((id) => abilities.get(id)).filter(Boolean)
        .map((entry) => ({ id: entry.id, name: entry.name, description: entry.system.description ?? "" }))
    })).filter((race) => race.traits.length);
  }

  /** Each sub stat as the finished character will have it, race included. */
  _subStatTotals(race, ancestry) {
    const s = this.creationState;
    const bonuses = [race, ancestry].filter(Boolean).map((entry) => selectedRaceBonuses({
      ...entry.system,
      selectedMainStat: entry === race ? s.raceMainChoice : "",
      selectedSubStat: entry === race ? s.raceSubChoice : ""
    }).sub);
    return Object.fromEntries(Object.keys(LYRIAN.subStats).map((key) => [
      key,
      (s.subAssign[key] ?? 0) + bonuses.reduce((total, bonus) => total + (Number(bonus[key]) || 0), 0)
    ]));
  }

  /** The abilities a class teaches, each with the class level that grants it. */
  _classAbilities(system = {}) {
    const names = new Map((system.relationships?._links ?? []).map((link) => [link.stableId, link.name]));
    return classFeatureGrants(system, LYRIAN.progression.maxClassLevel)
      .map((grant) => ({ level: grant.requiredLevel, name: names.get(grant.stableId) }))
      .filter((ability) => ability.name);
  }

  /** Read a compendium's index; returns [] when the pack has no content yet. */
  async _packIndex(packName) {
    const pack = game.packs.get(`lyrian-chronicles.${packName}`);
    if (!pack) return [];
    const index = await pack.getIndex({ fields: [
      "system.raceKind", "system.primaryRace", "system.attributes", "system.ambition",
      "system.attributeBonuses", "system.variants", "system.tier",
      "system.grantedSkills", "system.skillGrant", "system.description",
      "system.stableId", "system.expCost", "system.requirements", "system.relationships",
      "system.cost", "system.burden", "system.category", "system.subType", "system.quantity",
      "system.role1", "system.role2", "system.difficulty", "system.heart", "system.soul",
      "system.skills", "system.repeatable"
    ] });
    return index.map((e) => ({
      id: e._id, uuid: e.uuid, name: e.name, img: e.img, system: e.system ?? {}
    }));
  }

  /* -------------------------------------------- */

  /** Handle all dropdown and radio changes through ApplicationV2's native form pipeline. */
  static async #onChangeForm(event) {
    if (!applyCreationInput(this.creationState, event.target)) return;
    // Leaving the name box to press Add is a change too. Drawing the window
    // again there took the button away under the mouse, and the click with it.
    if (String(event.target.name ?? "").startsWith("newExpertise.")) return;
    await this.render();
  }

  /* -------------------------------------------- */
  /*  Actions                                      */
  /* -------------------------------------------- */

  /** Show another step from its top, not at the last step's scroll offset. */
  #showStep(step) {
    if (!CREATION_STEPS.includes(step)) return;
    this.creationState.step = step;
    // An empty capture makes _preSyncPartState skip reading the old offset,
    // and a new step has no row to keep in place.
    this.#scrollOffsets = {};
    this.#anchorKey = null;
    this.#eventOffset = null;
    this.render();
  }

  static async #onGoStep(event, target) {
    this.#showStep(target.dataset.step);
  }

  static async #onNextStep() {
    const index = CREATION_STEPS.indexOf(this.creationState.step);
    this.#showStep(CREATION_STEPS[Math.min(CREATION_STEPS.length - 1, index + 1)]);
  }

  static async #onPreviousStep() {
    const index = CREATION_STEPS.indexOf(this.creationState.step);
    this.#showStep(CREATION_STEPS[Math.max(0, index - 1)]);
  }

  static async #onAdjustSkill(event, target) {
    const key = target.dataset.skill;
    const delta = Number(target.dataset.delta);
    const current = this.creationState.skillSpend[key] ?? 0;
    const spent = creationSkillPointsSpent(this.creationState);

    if (delta > 0 && spent >= this.creationState.skillPoints) return;
    const next = Math.max(0, current + delta);

    if (next === 0) delete this.creationState.skillSpend[key];
    else this.creationState.skillSpend[key] = next;
    this.render();
  }

  /** Hand every starting skill point back. Racial points stay where they are. */
  static async #onClearSkills() {
    this.creationState.skillSpend = {};
    this.creationState.expertises = [];
    this.render();
  }

  /** Put a point into an expertise: "adds 2 points instead of 1". */
  static async #onAddExpertise() {
    const s = this.creationState;
    // Straight from the boxes: pressing Enter in one never counts as a change.
    for (const field of ["skill", "name"]) {
      const box = this.element?.querySelector?.(`[name="newExpertise.${field}"]`);
      if (box) s.newExpertise[field] = box.value;
    }
    const skill = s.newExpertise.skill;
    const name = String(s.newExpertise.name ?? "").trim();
    if (!LYRIAN.skills[skill] || !name) {
      return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.ExpertiseIncomplete"));
    }
    const held = s.expertises.find((entry) => entry.skill === skill && entry.name.toLowerCase() === name.toLowerCase());
    if (held && held.points >= MAX_EXPERTISE_POINTS) return;
    if (creationSkillPointsSpent(s) >= s.skillPoints) {
      return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.NoSkillPoints"));
    }
    if (held) held.points += 1;
    else s.expertises.push({ skill, name, points: 1 });
    s.newExpertise = { skill: "", name: "" };
    this.render();
  }

  static async #onAdjustExpertise(event, target) {
    const s = this.creationState;
    const entry = s.expertises[Number(target.dataset.index)];
    const delta = Math.sign(Number(target.dataset.delta) || 0);
    if (!entry || !delta || (delta > 0 && (creationSkillPointsSpent(s) >= s.skillPoints ||
      entry.points >= MAX_EXPERTISE_POINTS))) return;
    entry.points += delta;
    if (entry.points < 1) s.expertises = s.expertises.filter((other) => other !== entry);
    this.render();
  }

  static async #onToggleClass(event, target) {
    const id = target.dataset.id;
    const picked = this.creationState.classPicks.some((pick) => pick.id === id);
    if (!picked) {
      const context = await this._prepareContext();
      const entry = context.classGroups.flatMap((group) => group.classes)
        .find((candidate) => candidate.id === id);
      if (!entry) return;
      if (entry.requirementLocked) {
        return ui.notifications.warn(game.i18n.format("LYRIAN.Creation.RequirementNotMetNamed", { name: entry.name }));
      }
      if (!entry.affordable) {
        return ui.notifications.warn(game.i18n.localize(
          entry.noInterlude ? "LYRIAN.Creation.NoInterlude" : "LYRIAN.Creation.CannotAfford"));
      }
    }
    applyCreationInput(this.creationState, { name: "classPick", value: id, checked: !picked });
    this.render();
  }

  static async #onToggleBreakthrough(event, target) {
    const id = target.dataset.id;
    const cost = Number(target.dataset.cost) || 0;
    const selected = this.creationState.breakthroughIds;
    if (selected.includes(id)) {
      this.creationState.breakthroughIds = selected.filter((entryId) => entryId !== id);
      delete this.creationState.breakthroughQty[id];
    } else {
      const context = await this._prepareContext();
      if (context.breakthroughExpLeft < cost) {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.BreakthroughBudgetExceeded"));
      }
      const entry = context.breakthroughs.find((candidate) => candidate.id === id);
      if (entry?.requirementLocked) {
        return ui.notifications.warn(game.i18n.format("LYRIAN.Creation.RequirementNotMetNamed", { name: entry.name }));
      }
      this.creationState.breakthroughIds = [...selected, id];
    }
    this.render();
  }

  /** Take one more, or one fewer, copy of a repeatable breakthrough. */
  static async #onAdjustBreakthrough(event, target) {
    const id = target.dataset.id;
    const delta = Number(target.dataset.delta) || 0;
    const context = await this._prepareContext();
    const entry = context.breakthroughs.find((candidate) => candidate.id === id);
    if (!entry?.selected || (delta > 0 ? !entry.canRaise : !entry.canLower)) return;
    this.creationState.breakthroughQty[id] = entry.quantity + Math.sign(delta);
    this.render();
  }

  static async #onToggleEquipment(event, target) {
    const key = target.dataset.key;
    const cost = Number(target.dataset.cost) || 0;
    const selected = this.creationState.equipmentIds;
    if (selected.includes(key)) {
      this.creationState.equipmentIds = selected.filter((entryKey) => entryKey !== key);
      delete this.creationState.equipmentQty[key];
    } else {
      const context = await this._prepareContext();
      if (context.equipment.find((entry) => entry.key === key)?.noPrice) {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.NotForSale"));
      }
      if (context.equipmentClimLeft < cost) {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.EquipmentBudgetExceeded"));
      }
      this.creationState.equipmentIds = [...selected, key];
    }
    this.render();
  }

  /** Buy one more, or one fewer, of a chosen item. */
  static async #onAdjustEquipmentQty(event, target) {
    const key = target.dataset.key;
    const delta = Math.sign(Number(target.dataset.delta) || 0);
    const s = this.creationState;
    if (!delta || !s.equipmentIds.includes(key)) return;
    const current = equipmentQuantity(s.equipmentQty, key);
    const next = Math.max(1, Math.min(MAX_EQUIPMENT_QUANTITY, current + delta));
    if (next === current) return;
    if (delta > 0) {
      const context = await this._prepareContext();
      const entry = context.equipment.find((candidate) => candidate.key === key);
      if (!entry || context.equipmentClimLeft < entry.cost) {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.EquipmentBudgetExceeded"));
      }
    }
    if (next > 1) s.equipmentQty[key] = next;
    else delete s.equipmentQty[key];
    this.render();
  }

  static async #onAdjustRaceSkill(event, target) {
    const raceId = target.dataset.raceId;
    const key = target.dataset.skill;
    const delta = Number(target.dataset.delta);
    const maximum = Number(target.dataset.maximum) || 0;
    const allocation = this.creationState.raceSkillSpend[raceId] ??= {};
    const spent = Object.values(allocation).reduce((a, b) => a + b, 0);
    if (delta > 0 && spent >= maximum) return;
    const next = Math.max(0, (allocation[key] ?? 0) + delta);
    if (next) allocation[key] = next;
    else delete allocation[key];
    this.render();
  }

  static async #onReset() {
    // Reset throws away every choice in the wizard, so it asks first.
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "LYRIAN.Creation.ResetTitle" },
      content: `<p>${game.i18n.localize("LYRIAN.Creation.ResetConfirm")}</p>`,
      rejectClose: false
    });
    if (!confirmed) return;
    this.creationState.mainAssign = {};
    this.creationState.subAssign = {};
    this.creationState.skillSpend = {};
    this.creationState.raceSkillSpend = {};
    this.creationState.raceMode = "standard";
    this.creationState.raceId = null;
    this.creationState.ancestryId = null;
    this.creationState.hybridType = "";
    this.creationState.hybridBreakthroughId = null;
    this.creationState.raceMainChoice = "";
    this.creationState.raceSubChoice = "";
    this.creationState.raceVariant = "";
    this.creationState.raceChoices = {};
    this.creationState.classPicks = [];
    this.creationState.breakthroughIds = [];
    this.creationState.breakthroughQty = {};
    this.creationState.equipmentIds = [];
    this.creationState.equipmentQty = {};
    this.creationState.mirane = false;
    this.creationState.expertises = [];
    this.creationState.newExpertise = { skill: "", name: "" };
    // The view starts over as well: a "Chosen" filter left on would show an
    // empty list straight after the reset.
    this.searchQueries = { classes: "", breakthroughs: "", equipment: "" };
    this.pickFilters = {
      classes: { show: "all", role: "all", difficulty: "all" },
      breakthroughs: { show: "all" },
      equipment: { category: "all", show: "all" }
    };
    this.openDetails.clear();
    this.#showStep("race");
  }

  /**
   * Write everything to the actor in one update, then drag in the chosen
   * race and class documents.
   */
  static async #onFinish() {
    // Applying takes a while; a second click would create everything again.
    if (this.#finishing) return;
    this.#finishing = true;
    try {
      await this.#finish();
    } finally {
      this.#finishing = false;
    }
  }

  #finishing = false;
  #applied = false;

  /** The choices as text, to tell whether anything was changed since opening. */
  #picksText() {
    const s = this.creationState;
    return JSON.stringify([SAVED_PICKS.map((key) => s[key]), s.breakthroughIds, s.breakthroughQty,
      s.equipmentIds, s.equipmentQty, s.mirane]);
  }

  #openingPicks = null;

  /** @override Closing throws unapplied choices away, so ask first. */
  async close(options = {}) {
    const changed = this.#openingPicks !== null && this.#openingPicks !== this.#picksText();
    if (changed && !this.#applied && !options.force) {
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("LYRIAN.Creation.CloseTitle") },
        content: `<p>${game.i18n.localize("LYRIAN.Creation.ClosePrompt")}</p>`
      });
      if (!confirmed) return this;
    }
    return super.close(options);
  }

  async #finish() {
    const s = this.creationState;
    const actor = this.actor;
    const p = LYRIAN.progression;
    const context = await this._prepareContext();
    if (!context.creationReady) {
      const missing = context.creationChecks.filter((check) => !check.complete)
        .map((check) => check.label).join(", ");
      return ui.notifications.warn(
        game.i18n.format("LYRIAN.Creation.IncompleteDetail", { missing })
      );
    }

    const previousCreation = actor.getFlag("lyrian-chronicles", "characterCreation") ?? {};
    const saved = savedPicks(actor);
    // An older character saved none: what was read off the sheet on opening.
    const previousPicks = Object.keys(saved).length ? saved : this.#restoredPicks ?? {};
    // The saved figures: prepared ones include Active Effects.
    const raw = actor._source?.system ?? actor.system;
    const skillPlan = this.#skillPlan(raw, previousCreation, previousPicks);
    const skillPoints = this.#grantedSkillPoints(context, previousPicks);
    const violations = skillCapViolations({
      ...actor.system,
      skills: Object.fromEntries(Object.entries(actor.system.skills ?? {})
        .map(([key, skill]) => [key, { ...skill, points: skillPoints[key] ?? 0 }]))
    }, skillPlan);
    if (violations.length && !game.user?.isGM) {
      // Checked before anything is written, so nothing is left half done.
      const names = [...new Set(violations.map(({ skill }) => game.i18n.localize(LYRIAN.skills[skill]?.label ?? skill)))];
      return ui.notifications.warn(game.i18n.format("LYRIAN.Creation.OverSkillCap", { skills: names.join(", ") }));
    }
    const { DialogV2 } = foundry.applications.api;
    if (previousCreation.applied && typeof DialogV2?.confirm === "function") {
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("LYRIAN.Creation.ReapplyTitle") },
        content: `<p>${game.i18n.format("LYRIAN.Creation.ReapplyPrompt", { name: foundry.utils.escapeHTML(actor.name) })}</p>`
      });
      if (!confirmed) return;
    }
    if (context.classExpLost && typeof DialogV2?.confirm === "function") {
      const confirmed = await DialogV2.confirm({
        window: { title: game.i18n.localize("LYRIAN.Creation.UnspentTitle") },
        content: `<p>${game.i18n.format("LYRIAN.Creation.UnspentPrompt", { left: context.classExpLost })}</p>`
      });
      if (!confirmed) return;
    }
    // EXP marked as spent on something that isn't a class or breakthrough.
    const itemExp = () => itemList(actor.items).reduce((total, item) => total +
      (item.type === "class" ? Number(item.system.expInvested) || 0
        : item.type === "breakthrough" ? Number(item.system.expCost) || 0 : 0), 0);
    // What the last run bought and the sheet lost since stays in the spent
    // EXP, but these picks replace it, so it isn't charged on top of them.
    let classPaid = {};
    try {
      classPaid = JSON.parse(previousCreation.classPaid ?? "{}");
    } catch {
      // Not kept by an older version: the full price then.
    }
    const lostClasses = (previousPicks.classPicks ?? []).reduce((total, { id, level }) => {
      const entry = context.classes.find((candidate) => candidate.id === id);
      if (!entry) return total;
      const owned = itemList(actor.items).find((item) =>
        item.type === "class" && item.system.stableId === entry.system.stableId);
      if (!owned) return total + (classPaid[entry.system.stableId] ?? creationClassCost(entry.system, level));
      if (owned.system.abilitiesUnlocked >= level) return total;
      const refunded = (owned.getFlag?.("lyrian-chronicles", "creationRefunded") ?? [])
        .filter((step) => step > owned.system.abilitiesUnlocked && step <= level);
      return total + (level - owned.system.abilitiesUnlocked - refunded.length) * p.abilityCost;
    }, 0);
    // An older version saved only what came out of the creation budget, and
    // the oldest didn't mark which breakthroughs those were.
    const marked = Number.isFinite(previousCreation.breakthroughPaid);
    const lostBreakthroughs = Math.max(0, (marked ? previousCreation.breakthroughPaid
      : Number(actor.system.exp?.outsideCore) || 0) - itemList(actor.items)
      .filter((item) => item.type === "breakthrough" && (!marked ||
        item.getFlag?.("lyrian-chronicles", "creationPick") || isHybridBreakthrough(item)))
      .reduce((total, item) => total + (Number(item.system.expCost) || 0), 0));
    const lostExp = lostClasses + lostBreakthroughs;
    const otherExp = previousCreation.applied
      ? Math.max(0, (Number(actor.system.exp?.spent) || 0) - itemExp() - lostExp) : 0;

    const racePack = game.packs.get("lyrian-chronicles.races");
    const classPack = game.packs.get("lyrian-chronicles.classes");
    const breakthroughPack = game.packs.get("lyrian-chronicles.breakthroughs");
    const [primaryDoc, ancestryDoc, classDocs, hybridBreakthroughDoc, breakthroughDocs, equipmentDocs] = await Promise.all([
      s.raceId ? racePack?.getDocument(s.raceId) : null,
      s.ancestryId ? racePack?.getDocument(s.ancestryId) : null,
      Promise.all(s.classPicks.map((pick) => classPack?.getDocument(pick.id))),
      s.raceMode === "hybrid" && s.hybridBreakthroughId
        ? breakthroughPack?.getDocument(s.hybridBreakthroughId)
        : null,
      Promise.all(s.breakthroughIds.map((id) => breakthroughPack?.getDocument(id))),
      Promise.all(s.equipmentIds.map((key) => {
        const separator = key.indexOf(":");
        const packName = key.slice(0, separator);
        const id = key.slice(separator + 1);
        return game.packs.get(`lyrian-chronicles.${packName}`)?.getDocument(id);
      }))
    ]);
    if (!primaryDoc || !classDocs.length || classDocs.some((doc) => !doc) || (s.ancestryId && !ancestryDoc) ||
        breakthroughDocs.some((doc) => !doc) || equipmentDocs.some((doc) => !doc)) {
      return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.SourceMissing"));
    }

    const hybrid = hybridRule(s.hybridType);
    if (s.raceMode === "hybrid") {
      const validation = validateHybridSelection({
        type: s.hybridType,
        primaryRace: primaryDoc.name,
        ancestryPrimaryRace: ancestryDoc?.system.primaryRace,
        budget: s.breakthroughBudget
      });
      if (!validation.valid || hybridBreakthroughDoc?.system.stableId !== hybrid?.breakthroughStableId) {
        return ui.notifications.warn(game.i18n.localize(`LYRIAN.Hybrid.Invalid.${validation.reason || "type"}`));
      }
    }

    let faerieFlashLink = null;
    if (s.raceMode === "hybrid" && s.hybridType === "faerieChimera" &&
        primaryDoc.name === "Chimera" && ancestryDoc?.name === "High Fae") {
      const index = await racePack.getIndex({ fields: ["system.stableId"] });
      const faeEntry = index.find((entry) => entry.system?.stableId === "primary-race--fae");
      const fae = faeEntry ? await racePack.getDocument(faeEntry._id) : null;
      faerieFlashLink = fae?.system.relationships?._links?.find(
        (link) => link.stableId === "ability--faerie-flash"
      ) ?? null;
      if (!faerieFlashLink) {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Hybrid.FaerieFlashMissing"));
      }
    }

    const toCreate = [];
    const primaryData = s.raceMode === "hybrid"
      ? prepareHybridPrimaryData(primaryDoc.toObject(), s.hybridType)
      : primaryDoc.toObject();
    delete primaryData._id;
    primaryData.system.selectedMainStat = s.raceMainChoice;
    primaryData.system.selectedSubStat = s.raceSubChoice;
    primaryData.system.selectedVariant = s.raceVariant;
    primaryData.system.choices = structuredClone(s.raceChoices?.[s.raceId] ?? {});
    primaryData.system.selectedSkillBonuses = { ...(s.raceSkillSpend[s.raceId] ?? {}) };

    if (s.raceMode === "hybrid") {
      const flag = hybridRaceFlag(s.hybridType, primaryDoc.name, ancestryDoc.name);
      primaryData.flags ??= {};
      primaryData.flags["lyrian-chronicles"] ??= {};
      primaryData.flags["lyrian-chronicles"].hybridRace = flag;
    }
    toCreate.push(primaryData);

    if (ancestryDoc) {
      const ancestryData = s.raceMode === "hybrid"
        ? prepareHybridAncestryData(ancestryDoc.toObject(), {
          type: s.hybridType,
          primaryRace: primaryDoc.name,
          faerieFlashLink
        })
        : ancestryDoc.toObject();
      delete ancestryData._id;
      ancestryData.system.choices = structuredClone(s.raceChoices?.[s.ancestryId] ?? {});
      ancestryData.system.selectedSkillBonuses = { ...(s.raceSkillSpend[s.ancestryId] ?? {}) };
      toCreate.push(ancestryData);
    }

    const racial = new Map(startingClasses([
      { system: primaryDoc.system, selectedVariant: s.raceVariant },
      ...(ancestryDoc ? [{ system: ancestryDoc.system }] : [])
    ]).map(({ stableId, level }) => [stableId, level]));
    const keptClasses = new Set();
    // Classes unlocked in play, now picked here: their Interlude Point is
    // spent already.
    let unlockedInPlay = 0;
    for (const [index, classDoc] of classDocs.entries()) {
      const pick = s.classPicks[index];
      const owned = itemList(actor.items).find((item) =>
        item.type === "class" && item.system.stableId === classDoc.system.stableId);
      // Levels gained in play since the last run stay on top of the pick.
      const before = previousPicks.classPicks?.find((entry) => entry.id === pick.id)?.level;
      const since = !owned || !previousCreation.applied ? 0
        : Math.max(0, owned.system.abilitiesUnlocked - (before ?? pick.level));
      const free = racial.get(classDoc.system.stableId) ?? 0;
      if (owned && !free && !this.#wizardMade(owned) && !owned.getFlag?.("lyrian-chronicles", "racialClass")) unlockedInPlay += 1;
      const view = context.classPicks.find((entry) => entry.id === pick.id);
      const flags = {
        creationPick: true, creationId: pick.id, creationFreeExp: view.freeExp, creationRefunded: view.refundedLevels,
        ...(free ? { racialClass: free } : {})
      };
      const { existing } = await reconcileWizardClass({
        actorItems: actor.items,
        classDoc,
        classLevel: normalizeClassLevel(pick.level + since),
        toCreate
      });
      if (existing) {
        keptClasses.add(existing.id);
        const wasRacial = existing.getFlag?.("lyrian-chronicles", "racialClass");
        // What the last run gave comes off and this one's goes on; a refund
        // the sheet gave for a level taken in play stays.
        const flag = (key) => existing.getFlag?.("lyrian-chronicles", key);
        const before = flag("creationFreeExp") ?? (wasRacial ? creationClassCost(classDoc.system, wasRacial) : 0);
        const inPlay = (flag("refundedLevels") ?? []).filter((step) => !(flag("creationRefunded") ?? []).includes(step));
        const twice = view.refundedLevels.filter((step) => inPlay.includes(step))
          .reduce((total, step) => total + creationStepCost(classDoc.system, step), 0);
        const freeExp = Math.max(0, (Number(existing.system.freeExp) || 0) - before) + view.freeExp - twice;
        await existing.update({
          "flags.lyrian-chronicles.creationPick": true, "flags.lyrian-chronicles.creationId": pick.id,
          "flags.lyrian-chronicles.creationFreeExp": view.freeExp - twice,
          "flags.lyrian-chronicles.creationRefunded": view.refundedLevels.filter((step) => !inPlay.includes(step)),
          "flags.lyrian-chronicles.refundedLevels": [...new Set([...inPlay, ...view.refundedLevels])],
          "flags.lyrian-chronicles.racialClass": free,
          "system.freeExp": Math.min(freeExp, creationClassCost(classDoc.system, existing.system.abilitiesUnlocked))
        });
      } else {
        const created = toCreate.at(-1);
        created.system.freeExp = view.freeExp;
        created.flags ??= {};
        created.flags["lyrian-chronicles"] = {
          ...created.flags["lyrian-chronicles"], ...flags, refundedLevels: view.refundedLevels
        };
      }
    }
    const droppedClasses = [];
    for (const item of itemList(actor.items)) {
      if (item.type !== "class" || keptClasses.has(item.id)) continue;
      if (!this.#wizardMade(item)) continue;
      const level = item.system.abilitiesUnlocked;
      const free = racial.get(item.system.stableId) ?? 0;
      const wasFree = Number(item.getFlag?.("lyrian-chronicles", "racialClass")) || 0;
      const earlier = previousPicks.classPicks?.find((pick) => pick.id === compendiumId(item))?.level;
      if (free) {
        // Still the race's own: levels gained in play stay, levels the last
        // run picked and this one didn't come off.
        const since = Math.max(0, level - (earlier ?? wasFree));
        await item.update({
          "system.abilitiesUnlocked": normalizeClassLevel(free + since),
          "system.freeExp": creationClassCost(item.system, free),
          "flags.lyrian-chronicles.creationFreeExp": creationClassCost(item.system, free),
          "flags.lyrian-chronicles.racialClass": free
        });
      } else if (wasFree && earlier === undefined && level > wasFree) {
        // No longer free, but taken further since: theirs to keep, and to pay for.
        await item.update({
          "system.freeExp": 0, "flags.lyrian-chronicles.racialClass": 0,
          "flags.lyrian-chronicles.creationPick": false, "flags.lyrian-chronicles.creationFreeExp": 0
        });
      } else droppedClasses.push(item);
    }

    // Copies an earlier run of this wizard bought are its picks to replace:
    // the ones chosen again are kept with their choices, the others go.
    const wizardBought = itemList(actor.items).filter((item) =>
      item.type === "breakthrough" && item.getFlag?.("lyrian-chronicles", "creationPick"));
    const keptPicks = new Set();
    for (const doc of breakthroughDocs) {
      const same = itemList(actor.items).filter((item) =>
        item.type === "breakthrough" && item.system.stableId === doc.system.stableId);
      const picked = same.filter((item) => wizardBought.includes(item));
      const costs = breakthroughCopies(doc, s.breakthroughQty);
      // An older character's picks carry no mark, so there any copy counts,
      // and is marked now so the next run counts it the same way.
      const have = picked.length && doc.system.repeatable ? picked : same;
      for (const item of have.slice(0, costs.length)) {
        keptPicks.add(item.id);
        if (!picked.includes(item)) await item.update({ "flags.lyrian-chronicles.creationPick": true });
      }
      for (const expCost of costs.slice(have.length)) {
        const breakthroughData = doc.toObject();
        delete breakthroughData._id;
        breakthroughData.system.expCost = expCost;
        breakthroughData.flags ??= {};
        breakthroughData.flags["lyrian-chronicles"] = {
          ...breakthroughData.flags["lyrian-chronicles"], creationPick: true
        };
        toCreate.push(breakthroughData);
      }
    }
    const droppedPicks = wizardBought.filter((item) => !keptPicks.has(item.id));

    if (hybridBreakthroughDoc) {
      const breakthroughData = hybridBreakthroughDoc.toObject();
      delete breakthroughData._id;
      breakthroughData.flags ??= {};
      breakthroughData.flags["lyrian-chronicles"] ??= {};
      breakthroughData.flags["lyrian-chronicles"].hybridRace = hybridRaceFlag(
        s.hybridType, primaryDoc.name, ancestryDoc.name
      );
      toCreate.push(breakthroughData);
    }

    const hasWizardCore = Boolean(actor.items.find((item) => item.type === "race")) &&
      Boolean(actor.items.find((item) => item.type === "class"));
    const equipmentQuantities = Object.fromEntries(s.equipmentIds.map((key, index) => [
      equipmentDocs[index].id,
      equipmentQuantity(s.equipmentQty, key)
    ]));
    const previouslyApplied = Boolean(previousCreation.applied || hasWizardCore);
    // What Mirane and Rich Parents add. Reopened with either changed, the
    // purse gains or loses the difference once, on top of what is there now.
    // Measured from the table's figure at the first run, so changing that
    // setting later doesn't move a finished character's purse.
    const tableClim = wizardStartingClim(false);
    const climBase = Number(previousCreation.climBase ?? tableClim);
    const richClim = context.equipmentClimTotal - wizardStartingClim(s.mirane);
    const wantedBonus = wizardStartingClim(s.mirane, climBase) - climBase + richClim;
    const paidBonus = Number(previousCreation.climBonus) || 0;
    // Only what the purse really held can be taken back; the rest stays
    // recorded as paid, or ticking the box again would pay it twice.
    const climShift = previouslyApplied
      ? Math.max(wantedBonus - paidBonus, -Math.max(0, Number(actor.system.clim) || 0))
      : wantedBonus - paidBonus;
    const climBonus = paidBonus + climShift;
    const kitId = context.miraneKit?.id ?? "";
    const giveKit = Boolean(kitId) && !previousCreation.miraneKit;
    const equipmentPlan = wizardEquipmentPlan({
      actorItems: actor.items,
      equipmentDocs,
      quantities: equipmentQuantities,
      currentClim: (Number(actor.system.clim) || 0) + climShift,
      startingClim: context.equipmentClimTotal,
      previouslyApplied,
      freeOwned: previousCreation.miraneKit ? { [previousCreation.miraneKit]: 1 } : {}
    });
    // Weapons and armour are one item each, so they can be worn and modded
    // apart; everything else is one row with a quantity.
    const addEquipment = (doc, count) => {
      const equipmentData = convertOfficialEquipment(doc.toObject());
      if (!equipmentData) return;
      // A compendium entry that already comes as a bundle keeps its bundle size.
      if (equipmentData.type === "gear") {
        equipmentData.system.quantity = (Number(equipmentData.system.quantity) || 1) * count;
        toCreate.push(equipmentData);
        return;
      }
      for (let index = 0; index < count; index += 1) toCreate.push(structuredClone(equipmentData));
    };
    for (const doc of equipmentPlan.newDocs) addEquipment(doc, equipmentQuantities[doc.id] ?? 1);
    for (const { doc, count } of equipmentPlan.extras) addEquipment(doc, count);
    if (giveKit) {
      // The free kit joins the row of any kit bought or already owned.
      const bought = toCreate.find((data) => officialEquipmentSourceId(data) === kitId);
      const raised = equipmentPlan.raised.find(({ item }) => officialEquipmentSourceId(item) === kitId);
      const owned = itemList(actor.items).find((item) =>
        item.type === "gear" && officialEquipmentSourceId(item) === kitId);
      if (bought) bought.system.quantity += 1;
      else if (raised) raised.quantity += 1;
      else if (owned) {
        equipmentPlan.raised.push({ item: owned, quantity: (Number(owned.system.quantity) || 0) + 1, cost: 0 });
      } else {
        const kitDoc = await game.packs.get("lyrian-chronicles.gear-kits")?.getDocument(kitId);
        if (kitDoc) addEquipment(kitDoc, 1);
      }
    }
    for (const { item, quantity } of equipmentPlan.raised) {
      await item.update({ "system.quantity": quantity });
    }

    const update = {};
    for (const [key, value] of Object.entries(s.mainAssign)) {
      update[`system.stats.${key}.value`] = value + raisedSince(raw.stats?.[key]?.value, previousPicks.mainAssign?.[key]);
    }
    for (const [key, value] of Object.entries(s.subAssign)) {
      update[`system.subStats.${key}.value`] = value + raisedSince(raw.subStats?.[key]?.value, previousPicks.subAssign?.[key]);
    }
    Object.assign(update, skillPlan);
    update["flags.lyrian-chronicles.characterCreation.skills"] = Object.entries(s.skillSpend)
      .map(([key, ranks]) => ({ key, ranks }));

    // Starting budgets. The EXP is settled in one update below, once the
    // breakthroughs bought from the creation budget are known, so a refused
    // update can't leave the total and the spent EXP out of step.
    // "A new class costs 1 interlude point." On a rerun only the difference is
    // settled; a character made before this was counted keeps their points.
    if (!previouslyApplied) {
      update["system.interlude.points"] = Math.max(0, p.startingInterludePoints - context.interludeSpent);
    } else if (Number.isFinite(previousCreation.interludeSpent)) {
      update["system.interlude.points"] = Math.max(0, (Number(actor.system.interlude?.points) || 0) +
        previousCreation.interludeSpent + unlockedInPlay - context.interludeSpent);
    }
    update["flags.lyrian-chronicles.characterCreation.classPaid"] = JSON.stringify(
      Object.fromEntries(context.classPicks.map((entry) => [entry.system.stableId, entry.cost])));
    update["flags.lyrian-chronicles.characterCreation.interludeSpent"] = context.interludeSpent;
    update["flags.lyrian-chronicles.characterCreation.picks"] = JSON.stringify(
      Object.fromEntries(SAVED_PICKS.map((key) => [key, s[key]])));
    update["system.clim"] = equipmentPlan.clim;
    update["flags.lyrian-chronicles.characterCreation.applied"] = true;
    update["flags.lyrian-chronicles.characterCreation.mirane"] = s.mirane;
    update["flags.lyrian-chronicles.characterCreation.climBonus"] = climBonus;
    update["flags.lyrian-chronicles.characterCreation.climBase"] = climBase;
    if (giveKit) update["flags.lyrian-chronicles.characterCreation.miraneKit"] = kitId;

    // Refill pools to the new maxima.
    const tough = s.mainAssign.toughness ?? 3;
    const power = s.mainAssign.power ?? 3;
    update["system.hp.value"] = 20 + tough * 10;
    update["system.mana.value"] = 6 + power;

    // `diff: false` so an update that changes nothing still comes back: only
    // a refused one returns nothing.
    if (!(await actor.update(update, { diff: false, lyrianSkillPoints: skillPoints }))) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Creation.NotApplied", { name: actor.name }));
    }

    // Replace the race selection cleanly when the wizard is reopened. Generated
    // traits are removed by the synchronization pass below.
    const existingRaces = actor.items.filter((item) => item.type === "race");
    if (existingRaces.length) {
      await actor.deleteEmbeddedDocuments("Item", existingRaces.map((item) => item.id));
    }

    if (droppedPicks.length || droppedClasses.length) {
      await actor.deleteEmbeddedDocuments("Item", [...droppedPicks, ...droppedClasses].map((item) => item.id));
    }

    const existingHybridBreakthroughs = actor.items.filter(
      (item) => item.type === "breakthrough" && isHybridBreakthrough(item)
    );
    if (existingHybridBreakthroughs.length) {
      await actor.deleteEmbeddedDocuments("Item", existingHybridBreakthroughs.map((item) => item.id));
    }
    if (toCreate.length) {
      await actor.createEmbeddedDocuments("Item", toCreate, { lyrianCharacterCreation: true });
    }

    // The race's free classes the player didn't take further.
    await actor.grantStartingClasses?.({ creationPick: true });
    await actor.syncProgressionFeatures();

    // A purchased class is committed EXP.
    const classExp = actor.items
      .filter((item) => item.type === "class")
      .reduce((total, item) => total + item.system.expInvested, 0);
    const breakthroughExp = actor.items
      .filter((item) => item.type === "breakthrough")
      .reduce((total, item) => total + item.system.expCost, 0);
    // Rulebook 0.13.3, Rules, step 3 (Breakthroughs): "Each character starts
    // with 300 exp that can only be used on breakthroughs. This EXP is not
    // added to your spirit core and any exp not spent during this time is
    // removed after the character creation process." So what was spent from
    // that budget is kept out of Spirit Core, and the rest is not carried over
    // as spendable EXP. Class EXP is spent EXP like any other and is core.
    // Only what this wizard picked from the budget counts, not breakthroughs
    // bought later with earned EXP (a reopened wizard still owns those).
    const breakthroughBudget = Math.max(0, Number(s.breakthroughBudget ?? p.startingBreakthroughExp) || 0);
    const pickedFromBudget = [
      ...breakthroughDocs.flatMap((doc) => breakthroughCopies(doc, s.breakthroughQty)),
      Math.max(0, Number(hybridBreakthroughDoc?.system?.expCost) || 0)
    ].reduce((total, cost) => total + cost, 0);
    const fromBreakthroughBudget = Math.min(pickedFromBudget, breakthroughBudget);
    // Class EXP left over is lost as well: "1000 EXP that must be spent on
    // classes". What went past a budget came from a Human's extra 100, which
    // the race adds by itself.
    // EXP earned after an earlier creation run is kept on a rebuild.
    const expBase = context.expBudget - context.classExpLost + fromBreakthroughBudget;
    const earnedSince = Number.isFinite(Number(previousCreation.expBase))
      ? Math.max(0, (Number(actor.system.exp.total) || 0) - Number(previousCreation.expBase))
      : 0;
    const expApplied = await actor.update({
      "system.exp.total": expBase + earnedSince,
      "system.exp.spent": classExp + breakthroughExp + otherExp,
      "system.exp.outsideCore": fromBreakthroughBudget,
      "flags.lyrian-chronicles.characterCreation.unspentLost": !context.keepsUnspent,
      "flags.lyrian-chronicles.characterCreation.breakthroughPaid": pickedFromBudget,
      "flags.lyrian-chronicles.characterCreation.expBase": expBase
    }, { diff: false });
    if (!expApplied) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Creation.NotApplied", { name: actor.name }));
    }

    // Race bonuses may change HP and mana maxima; start the new character full.
    await actor.update({
      "system.hp.value": actor.system.hp.max,
      "system.mana.value": actor.system.mana.max,
      "system.ap.value": actor.system.ap.max,
      "system.rp.value": actor.system.rp.max
    });

    ui.notifications.info(
      game.i18n.format("LYRIAN.Creation.Done", { name: actor.name })
    );
    this.#applied = true;
    this.close();
    // First the sheet: it opened over the list of what is still to pick.
    await actor.sheet.render(true);
    showOpenChoices(actor);
  }
}

/* -------------------------------------------- */

/** List what is still to be picked on the sheet, and where. */
function showOpenChoices(actor) {
  const open = openChoices(actor);
  const { DialogV2 } = foundry.applications.api;
  if (!open.length || typeof DialogV2?.prompt !== "function") return;
  const rows = open.map((entry) => `<li>${foundry.utils.escapeHTML(game.i18n.format(
    `LYRIAN.Creation.OpenChoice.${entry.kind}`, { name: entry.name, level: entry.level ?? 1 }))}</li>`).join("");
  // Not waited for: the character is finished, this is a to-do list.
  DialogV2.prompt({
    window: { title: game.i18n.format("LYRIAN.Creation.OpenChoicesTitle", { name: actor.name }) },
    content: `<p>${game.i18n.localize("LYRIAN.Creation.OpenChoicesIntro")}</p><ul>${rows}</ul>`,
    rejectClose: false
  }).catch(() => null);
}

/** Open the wizard for an actor. */
export function runCharacterCreation(actor) {
  if (!actor || actor.type !== "character") {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Creation.CharactersOnly"));
  }
  // One wizard per character: a second click brings the open one forward
  // rather than starting a second that could also be finished.
  const open = Array.from(foundry.applications.instances?.values?.() ?? [])
    .find((app) => app instanceof LyrianCharacterCreation && app.actor === actor && app.rendered);
  if (open) {
    open.bringToFront?.();
    return open;
  }
  return new LyrianCharacterCreation(actor, { id: `lyrian-character-creation-${actor.id}` }).render(true);
}
