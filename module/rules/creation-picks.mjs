/**
 * Pure helpers behind the character creation pick lists.
 *
 * The wizard's class, breakthrough and equipment steps used to be flat grids of
 * image-and-name tiles. These helpers derive what a player needs to choose
 * well (plain-text requirements, whether an option is for their race, whether
 * they can still afford it) without touching Foundry, so they can be tested.
 */

import { LYRIAN } from "../config.mjs";

const ENTITIES = Object.freeze({
  "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&#x27;": "'"
});

/** Turn a short compendium HTML fragment into one line of plain text. */
export function plainText(html = "") {
  return String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, " ")
    .trim();
}

/** A requirement of "-" or nothing means the option is open to everyone. */
export function requirementText(html = "") {
  const text = plainText(html);
  return /^[-–—\s]*$/.test(text) ? "" : text;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match a race name the way the rulebook writes it in prose. "Lamiafolk" is
 * "a Lamia", "Willo Wisp" is "Willowisp", "Red Pandafolk" is "Red Panda".
 */
export function racePattern(name = "") {
  const base = String(name).trim().replace(/[\s-]*folk$/i, "");
  if (!base) return null;
  const words = base.split(/[\s-]+/).filter(Boolean).map(escapeRegExp);
  return new RegExp(`\\b${words.join("[\\s-]*")}(?:[\\s-]*folk)?\\b`, "i");
}

/**
 * Race names (from `raceNames`) that a breakthrough's name or requirement
 * names, most specific only: "a High Fae" is not every Fae, and "a Raijin
 * Youkai" is not every Youkai. `raceFamilies` maps an ancestry to its primary.
 */
export function racesMentioned(text = "", raceNames = [], raceFamilies = {}) {
  const haystack = String(text ?? "");
  const found = raceNames.filter((name) => racePattern(name)?.test(haystack));
  return found.filter((name) => !found.some((other) => other !== name && (
    raceFamilies[other] === name || racePattern(name)?.test(other)
  )));
}

/**
 * Describe one breakthrough for the pick list.
 *
 * `group` is "yours" when it is a racial breakthrough for one of the
 * character's races, "other" when it is racial but for someone else, and
 * "general" otherwise. A character with no race yet has no "yours" group.
 */
export function breakthroughProfile(entry = {}, {
  raceNames = [],
  raceFamilies = {},
  characterRaces = [],
  expLeft = Infinity
} = {}) {
  const requirements = requirementText(entry.system?.requirements);
  const cost = Number(entry.system?.expCost) || 0;
  // Racial breakthroughs carry the race in a bracketed name suffix, "Become
  // Fire (Salamander)", and in their requirement; either is enough. Only the
  // suffix counts, so "Slime Summoner" is not read as a Slimefolk pick.
  const suffixes = [...String(entry.name ?? "").matchAll(/\(([^)]*)\)/g)].map((match) => match[1]);
  const races = racesMentioned([requirements, ...suffixes].join(" "), raceNames, raceFamilies);
  const mine = new Set(characterRaces.filter(Boolean).map((name) => name.toLowerCase()));
  const forYou = races.some((name) => mine.has(name.toLowerCase()));
  const racial = races.length > 0;
  return {
    requirements,
    cost,
    racial,
    races,
    forYou,
    group: racial ? (forYou ? "yours" : "other") : "general",
    // "At character creation or after being killed by a vampire" can still
    // be taken later, so it is not now-or-never.
    creationOnly: /character creation/i.test(requirements) &&
      !/character creation,? or\b/i.test(requirements),
    gmApproval: /gm approval|\(restricted\)/i.test(`${requirements} ${entry.name ?? ""}`),
    affordable: cost <= expLeft
  };
}

/** Whether the Mirane campaign rules bar a breakthrough at character creation. */
export function isMiraneRestrictedBreakthrough(entry = {}, { gmApproval = false } = {}) {
  const name = String(entry.name ?? "");
  return gmApproval || LYRIAN.mirane.restrictedBreakthroughs.some((barred) =>
    name === barred || name.startsWith(`${barred} (`));
}

/** Whether the Mirane campaign rules bar a class at character creation. */
export function isMiraneRestrictedClass(entry = {}) {
  return LYRIAN.mirane.restrictedClasses.includes(String(entry.name ?? ""));
}

/** The main skills a class's own skill text names, for "suits your class". */
export function skillsNamedBy(text = "") {
  const plain = plainText(text);
  return Object.entries(LYRIAN.skills)
    .filter(([key]) => new RegExp(`\\b${skillWords(key)}\\b`, "i").test(plain))
    .map(([key]) => key);
}

/** "animalHusbandry" -> "animal\\s+husbandry", the way class text writes it. */
function skillWords(key) {
  return key.replace(/([A-Z])/g, " $1").trim().replace(/\s+/g, "\\s+");
}

/** Equipment compendium packs, in the order the wizard shows them. */
export const EQUIPMENT_CATEGORIES = Object.freeze([
  { pack: "weapons", label: "LYRIAN.Creation.Category.weapons" },
  { pack: "armor-shields", label: "LYRIAN.Creation.Category.armor-shields" },
  { pack: "consumables", label: "LYRIAN.Creation.Category.consumables" },
  { pack: "gear-kits", label: "LYRIAN.Creation.Category.gear-kits" },
  { pack: "artifices", label: "LYRIAN.Creation.Category.artifices" }
]);

/** The values of a stat array that no stat has taken yet, in array order. */
export function unusedArrayValues(array = [], used = []) {
  const remaining = [...used];
  return array.filter((value) => {
    const index = remaining.indexOf(value);
    if (index === -1) return true;
    remaining.splice(index, 1);
    return false;
  });
}

/**
 * Space-separated filter tags for one pick-list row. The wizard filters rows
 * in the DOM by these, so a chip click never re-renders the form.
 */
export function filterTags({ category = "", affordable = true, selected = false, group = "" } = {}) {
  return [
    category && `cat:${category}`,
    group && `group:${group}`,
    (affordable || selected) && "affordable",
    selected && "selected"
  ].filter(Boolean).join(" ");
}

/** True when a row with `tags` passes every active filter in `filters`. */
export function passesFilters(tags = "", filters = {}) {
  const own = new Set(String(tags).split(/\s+/).filter(Boolean));
  return Object.values(filters).every((value) => !value || value === "all" || own.has(value));
}

/**
 * What an entry costs, or null when no one price is printed: a relic, a list of
 * materials, "Original Weapon + 3000", "2000/4000/10000 Clim".
 */
export function printedPrice(cost) {
  const text = String(cost ?? "").replaceAll(",", "").trim();
  const match = text.match(/^(\d+)\s*(?:c|clim)?\.?$/i);
  return match ? Number(match[1]) : null;
}

/**
 * A second route to a class that `evaluateRequirement` cannot see at creation:
 * an "Alternatively, ..." sentence, or "or 10 points in" a skill.
 * A class with one is never locked, since the player may qualify that way.
 */
const OTHER_ROUTE = new RegExp([
  "\\balternatively\\b",
  "\\bor\\s+(?:at least\\s+)?\\d+\\s+points?\\b"
].join("|"), "i");

/**
 * Clauses the checker passes over in silence once it has read anything else:
 * proficiencies, mystic eye slots, skill points and expertise, spells. They
 * have to be confirmed by the GM, so the class says so.
 */
const UNCHECKED_CLAUSE = /\bproficien(?:t|cy)\b|\beye slot\b|\bskill points?\b|\bpoints in\b|\bexpertise\b|\bspells?\b|\belement mastered\b/i;

/**
 * Read an `evaluateRequirement` result for a class in the creation wizard.
 *
 * - A failed class prerequisite ("Fighter mastered", "any tier 2 class
 *   mastered") locks the class until a chosen class meets it, since the
 *   player can fix that on the same step, unless the requirement offers
 *   another route the checker cannot see (see OTHER_ROUTE).
 * - A failed breakthrough or race prerequisite does not lock: breakthroughs
 *   are picked on a later step. It is a warning until met.
 * - Anything the checker cannot prove (abilities, proficiencies, a choice
 *   between a race and a class, the clauses in UNCHECKED_CLAUSE) is left to
 *   the GM.
 * - `unlocked` marks a class whose class prerequisites the current picks
 *   already satisfy, so the player can see what their choices opened up.
 */
export function classRequirementState(result = {}, text = "") {
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const requirement = plainText(text);
  const otherRoute = OTHER_ROUTE.test(requirement);
  const failed = result.status === "fail"
    ? checks.filter((check) => check.status === "fail")
    : [];
  const isClass = (check) => String(check.id ?? "").startsWith("class:");
  // "Idol or Bard mastered or 10 points in ... and any class mastered": the
  // other route replaces the named class, not the last part.
  const always = /\band any class mastered\b/i.test(requirement);
  const blockers = otherRoute ? failed.filter((check) => always && check.id === "class:any-mastered") : failed.filter(isClass);
  const classChecks = checks.filter(isClass);
  return {
    locked: blockers.length > 0,
    blockers,
    warnings: otherRoute ? [] : failed.filter((check) => !isClass(check)),
    manual: result.status === "manual" || otherRoute || UNCHECKED_CLAUSE.test(requirement),
    unlocked: classChecks.length > 0 && classChecks.every((check) => check.status === "pass")
  };
}

/**
 * A breakthrough whose prerequisite has a second route the wizard cannot see:
 * "Must have Flight racial ability or Racial Flight breakthrough". Racial and
 * class abilities are not known until the character is made, so a failed
 * breakthrough or class check on such a row is the GM's call, not a lock.
 */
const ABILITY_ROUTE = /\bability\b[^.]*\bor\b|\bor\b[^.]*\bability\b/i;

/** Checks a player can fix on the race, class or breakthrough steps. */
const HARD_CHECK = /^(?:class|breakthrough):/;

/**
 * Read an `evaluateRequirement` result for a breakthrough in the wizard.
 *
 * - Race comes from `profile` (see breakthroughProfile), which already knows
 *   the most specific race a racial breakthrough is for: "a Raijin Youkai"
 *   is not every Youkai. A racial breakthrough for another race is locked.
 * - A failed class prerequisite ("Cavalier mastered") or breakthrough
 *   prerequisite ("Must have Blend In") locks the row until a pick meets it.
 * - Proficiencies come from class abilities, which exist only once the
 *   character is made, so a proficiency prerequisite is shown as a need for
 *   the GM to confirm rather than guessed at. The same goes for spirit core
 *   and anything else the checker reads but cannot settle at creation.
 */
export function breakthroughRequirementState(result = {}, profile = {}, text = "") {
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const requirement = plainText(text);
  const otherRoute = ABILITY_ROUTE.test(requirement);
  const failed = checks.filter((check) => check.status === "fail" &&
    !/^race(?:-only|-qualified)?:/.test(String(check.id ?? "")));
  const isHard = (check) => HARD_CHECK.test(String(check.id ?? ""));
  const blockers = result.status === "fail" && !otherRoute ? failed.filter(isHard) : [];
  // The right race isn't always enough: "Centaur or Arachne Spiderfolk" also
  // wants the Arachne breakthrough, "only a human" rules a hybrid out.
  const stricter = checks.some((check) => check.status === "fail" &&
    /^race-(?:only|qualified):/.test(String(check.id ?? "")));
  const wrongRace = Boolean(profile.racial && !profile.forYou) || Boolean(stricter);
  const warnings = failed.filter((check) => !blockers.includes(check));
  return {
    locked: wrongRace || blockers.length > 0,
    wrongRace,
    races: wrongRace ? [...(profile.races ?? [])] : [],
    blockers,
    warnings,
    manual: result.status === "manual" || otherRoute || warnings.length > 0 ||
      /\bproficien(?:t|cy)\b/i.test(requirement)
  };
}

/** Equipment packs whose items stack in one inventory row (potions, kits). */
const STACKABLE_PACKS = new Set(["consumables", "gear-kits"]);

/** The most of one item the wizard will buy in a single row. */
export const MAX_EQUIPMENT_QUANTITY = 99;

/** True when items from `pack` can be bought more than once. */
export function isStackablePack(pack = "") {
  return STACKABLE_PACKS.has(String(pack));
}

/**
 * The quantity bought of one selected equipment row: a whole number from 1
 * to MAX_EQUIPMENT_QUANTITY, and always 1 for a row that does not stack.
 */
export function equipmentQuantity(quantities = {}, key = "", stackable = true) {
  if (!stackable) return 1;
  const value = Math.trunc(Number(quantities?.[key]));
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.min(MAX_EQUIPMENT_QUANTITY, value);
}
