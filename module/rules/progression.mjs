import { LYRIAN } from "../config.mjs";

/**
 * The Clim a character is created with.
 *
 * The rulebook says 3000. A table running a campaign that starts richer — the
 * Angel's Sword character sheet has a "Mirane?" box that makes it 4000 — sets
 * its own figure, and the creation wizard uses that instead of the book's.
 * Read through here rather than off the config so the two cannot drift.
 */
export function startingClim(config = globalThis.CONFIG?.LYRIAN ?? null) {
  const fallback = Number(config?.progression?.startingClim);
  const base = Number.isFinite(fallback) ? fallback : 3000;
  try {
    const raw = game.settings.get("lyrian-chronicles", "startingClim");
    // An unset or cleared setting is not a choice of zero. Number(null) and
    // Number("") are both 0, so they have to be ruled out before the coercion
    // or a blank field would quietly start every character penniless.
    if (raw === null || raw === undefined || raw === "") return base;
    const chosen = Number(raw);
    return Number.isFinite(chosen) && chosen >= 0 ? chosen : base;
  } catch {
    // Settings are not registered yet, or this is running outside Foundry.
    return base;
  }
}

/**
 * The Clim the creation wizard hands out. Mirane adds 1000 to the rulebook's
 * 3000; a table that already set 4000 or more for Mirane is not topped up twice.
 */
export function wizardStartingClim(mirane = false, base = startingClim()) {
  if (!mirane) return base;
  return Math.max(base, LYRIAN.progression.startingClim + LYRIAN.mirane.extraClim);
}

/**
 * The Clim a character being created should start with, or null to leave it.
 *
 * The schema's default is the rulebook's 3000, fixed when the schema was
 * defined, so a character made with Create Actor ignored the table's Starting
 * Clim setting until someone ran the wizard. Anything that arrives with its own
 * Clim — a duplicate, an import, a compendium entry — keeps it: that figure was
 * chosen, and this only fills in for one that was not.
 *
 * @param {string} type     The actor type being created.
 * @param {object} data     The creation data, nested or with flat keys.
 * @param {number} chosen   The table's starting figure.
 * @returns {number|null}
 */
export function creationClim(type, data = {}, chosen = startingClim()) {
  if (type !== "character") return null;
  const given = data?.system?.clim ?? data?.["system.clim"];
  return given === undefined || given === null ? chosen : null;
}

export const CLASS_FEATURE_LEVELS = Object.freeze([1, 2, 4, 6, 8]);

export const REQUIRED_ANCESTRIES = Object.freeze({
  chimera: { name: "Chimera", count: 20 },
  fae: { name: "Fae", count: 13 },
  youkai: { name: "Youkai", count: 11 }
});

/** Return the required ancestry rule for a primary race, if it has one. */
export function raceAncestryRequirement(primaryRace = "") {
  const key = String(primaryRace).trim().toLocaleLowerCase();
  return REQUIRED_ANCESTRIES[key] ?? null;
}

const STANDARD_SKILLS = Object.freeze({
  athletics: "Athletics",
  riding: "Riding",
  deception: "Deception",
  roguecraft: "Roguecraft",
  stealth: "Stealth",
  artifice: "Artifice",
  appraise: "Appraise",
  commonKnowledge: "Common Knowledge",
  flight: "Flight",
  history: "History",
  linguistics: "Linguistics",
  magic: "Magic",
  medicine: "Medicine",
  religion: "Religion",
  animalHusbandry: "Animal Husbandry",
  insight: "Insight",
  perception: "Perception",
  survival: "Survival",
  art: "Art",
  intimidation: "Intimidation",
  negotiation: "Negotiation"
});

export function normalizeClassLevel(value) {
  return Math.max(1, Math.min(8, Number(value) || 1));
}

/** The EXP a class costs in all, up to and including a level. */
export function classExpCost(system = {}, level = 1) {
  const p = LYRIAN.progression;
  return Math.max(1, Number(system.tier) || 1) * p.classCostPerTier + (normalizeClassLevel(level) - 1) * p.abilityCost;
}

export function classFeatureGrants(classSystem, level = 1) {
  const relationships = classSystem?.relationships ?? {};
  const stableIds = [
    relationships.key_ability,
    ...(relationships.abilities ?? []),
    relationships.ultimate_ability
  ];

  return CLASS_FEATURE_LEVELS.map((requiredLevel, index) => ({
    stableId: stableIds[index],
    requiredLevel,
    role: index === 0 ? "Key Ability" : index === 4 ? "Ultimate" : `Ability ${index}`
  })).filter((grant) => grant.stableId && grant.requiredLevel <= normalizeClassLevel(level));
}

/** Stable identity for one generated race/class feature on an owned Actor. */
export function featureSourceKey(source = {}) {
  const sourceItemId = String(source.sourceItemId ?? "").trim();
  const stableId = String(source.stableId ?? "").trim();
  return sourceItemId && stableId ? `${sourceItemId}:${stableId}` : "";
}

/** Keep the first generated feature for each source and identify duplicate rows. */
export function indexGeneratedFeatures(entries = []) {
  const byKey = new Map();
  const duplicates = [];
  for (const entry of entries) {
    const source = entry.source ?? entry.getFlag?.("lyrian-chronicles", "featureSource") ?? {};
    const key = featureSourceKey(source);
    if (!key || !byKey.has(key)) {
      if (key) byKey.set(key, entry);
      continue;
    }
    duplicates.push(entry);
  }
  return { byKey, duplicates };
}

export function raceAttributeBonuses(attributes = "") {
  const text = String(attributes);
  const main = {};
  const sub = {};
  const mainKeys = ["power", "focus", "agility", "toughness"];
  const subKeys = ["fitness", "cunning", "reason", "awareness", "presence"];

  for (const key of mainKeys) {
    const match = text.match(new RegExp(`([+-]\\d+)\\s+in\\s+${key}`, "i"));
    if (match) main[key] = Number(match[1]);
  }
  for (const key of subKeys) {
    const match = text.match(new RegExp(`([+-]\\d+)\\s+in\\s+${key}`, "i"));
    if (match) sub[key] = Number(match[1]);
  }

  return {
    main,
    sub,
    chooseMain: /main stat of your choice/i.test(text) ? 1 : 0,
    chooseSub: /substat of your choice|sub stat of your choice/i.test(text) ? 1 : 0
  };
}

/**
 * Spirit Core from a character's EXP. Rulebook 0.13.3, Rules, Derived Stats:
 * "Your spirit core value is equal to your total EXP spent. It starts at 0."
 * The one exception is the character-creation breakthrough budget: "This EXP
 * is not added to your spirit core", so what was spent from it is left out.
 * A race's ambition EXP (the Human's extra 100) is ordinary EXP: it counts
 * once it is spent, like any other, and not before.
 * @param {number} spent         All EXP spent, system.exp.spent.
 * @param {number} [outsideCore] EXP spent from the creation breakthrough budget.
 */
export function spiritCoreFromExp(spent = 0, outsideCore = 0) {
  return Math.max(0, (Number(spent) || 0) - Math.max(0, Number(outsideCore) || 0));
}

export function raceAmbitionExp(ambition = "") {
  const match = String(ambition).match(/additional\s+(\d+)\s+exp/i);
  return match ? Number(match[1]) : 0;
}

/** Convert official racial skill text into an allocatable restricted pool. */
export function raceSkillGrant(skills = "") {
  const text = String(skills);
  const pointsMatch = text.match(/(?:gain|additional)\s+\+?(\d+)\s+skill points?/i);
  const points = pointsMatch ? Number(pointsMatch[1]) : 0;
  if (!points) return { points: 0, allowedSkills: [] };

  const anyStandard = /any\s+non[- ]crafting\s+or\s+gathering\s+skill/i.test(text);
  const allowedSkills = anyStandard
    ? Object.keys(STANDARD_SKILLS)
    : Object.entries(STANDARD_SKILLS)
      .filter(([, label]) => new RegExp(`\\b${label.replace(" ", "\\s+")}\\b`, "i").test(text))
      .map(([key]) => key);
  return { points, allowedSkills };
}

/** Validate and cap a race item's chosen skill bonuses to its official pool. */
export function selectedRaceSkillBonuses(raceSystem = {}) {
  const grant = Number(raceSystem.skillGrant?.points)
    ? raceSystem.skillGrant
    : raceSkillGrant(raceSystem.grantedSkills);
  const allowed = new Set(grant.allowedSkills ?? []);
  const chosen = raceSystem.selectedSkillBonuses ?? {};
  const bonuses = {};
  let remaining = Math.max(0, Number(grant.points) || 0);

  for (const key of allowed) {
    if (!remaining) break;
    const value = Math.max(0, Math.floor(Number(chosen[key]) || 0));
    if (!value) continue;
    bonuses[key] = Math.min(value, remaining);
    remaining -= bonuses[key];
  }
  return {
    bonuses,
    granted: Math.max(0, Number(grant.points) || 0),
    allocated: Math.max(0, Number(grant.points) || 0) - remaining,
    unallocated: remaining
  };
}

export function selectedRaceBonuses(raceSystem = {}) {
  const automation = Object.keys(raceSystem.attributeBonuses ?? {}).length
    ? raceSystem.attributeBonuses
    : raceAttributeBonuses(raceSystem.attributes);
  const main = { ...(automation.main ?? {}) };
  const sub = { ...(automation.sub ?? {}) };
  if (automation.chooseMain && raceSystem.selectedMainStat) {
    main[raceSystem.selectedMainStat] = (main[raceSystem.selectedMainStat] ?? 0) + automation.chooseMain;
  }
  if (automation.chooseSub && raceSystem.selectedSubStat) {
    sub[raceSystem.selectedSubStat] = (sub[raceSystem.selectedSubStat] ?? 0) + automation.chooseSub;
  }
  return { main, sub };
}

/**
 * What another copy of a repeatable breakthrough costs.
 *
 * Primary Stat Training: "Each time you take this breakthrough the cost
 * increases by 100, up to a maximum of 700." The first copy costs the printed
 * price; each copy already owned adds the step, capped where the text caps it.
 *
 * @param {number} baseCost       The printed EXP cost.
 * @param {string} description    The breakthrough's text.
 * @param {number} alreadyOwned   Copies the character has before this one.
 */
export function repeatedBreakthroughCost(baseCost, description = "", alreadyOwned = 0) {
  const base = Number(baseCost) || 0;
  const text = String(description).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");
  const match = text.match(/cost increases by (\d+)(?:,?\s*up to a maximum of (\d+))?/i);
  if (!match || !(alreadyOwned > 0)) return base;
  const cost = base + Number(match[1]) * alreadyOwned;
  return match[2] ? Math.min(cost, Number(match[2])) : cost;
}
