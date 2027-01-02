import { masteredElements } from "./elements.mjs";
import { LYRIAN } from "../config.mjs";
import { ELEMENTAL_MASTERIES } from "./breakthrough-effects.mjs";
import { collectActorProficiencies, coversProficiency, isWeaponKind, proficienciesNamedIn } from "./proficiencies.mjs";

export const REQUIREMENT_STATUS = Object.freeze({
  PASS: "pass",
  FAIL: "fail",
  MANUAL: "manual"
});

/** An expertise has the rank, under a name the rulebook doesn't use. */
const EXPERTISE_NAMED = "The expertise must be the one named";

const EMPTY_REQUIREMENTS = new Set(["", "-", "none", "none.", "n/a"]);

function key(value = "") {
  return String(value)
    .normalize("NFKD")
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLocaleLowerCase();
}

export function normalizeRequirement(value = "") {
  let text = String(value ?? "").trim();
  if (text === "LQ==") text = "-";
  return text
    .replace(/<br\s*\/?\s*>/gi, ". ")
    .replace(/<\/p\s*>/gi, ". ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    // The rulebook's Racial Flight spells the Willo Wisp as one word.
    .replace(/\bWillowisp\b/gi, "Willo Wisp")
    // Sword Saint asks for the Iai Style class by another spelling.
    .replace(/\bIaido style\b/gi, "Iai Style")
    .replace(/\s+/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();
}

/** A requirement as plain words to show, or "" when it says there is none. */
export function requirementText(value = "") {
  const text = normalizeRequirement(value).replace(/^[.\s]+|[.\s]+$/g, "");
  return EMPTY_REQUIREMENTS.has(text.toLowerCase()) ? "" : text;
}

function names(entries = []) {
  return entries.map((entry) => ({
    name: String(entry?.name ?? entry ?? "").trim(),
    key: key(entry?.name ?? entry),
    aliases: [...new Set([
      key(entry?.name ?? entry),
      key(String(entry?.name ?? entry ?? "").replace(/\s*\([^)]*\)/g, "")),
      key(String(entry?.name ?? entry ?? "").replace(/\s+I$/i, "")),
      key(String(entry?.name ?? entry ?? "").replace(/folk$/i, ""))
    ].filter(Boolean))],
    tier: Number(entry?.tier ?? entry?.system?.tier ?? 0),
    level: Number(entry?.level ?? entry?.system?.abilitiesUnlocked ?? 0),
    mastered: Boolean(entry?.mastered ?? Number(entry?.level ?? entry?.system?.abilitiesUnlocked) >= 8)
  })).filter((entry) => entry.key);
}

function mentioned(catalog, text) {
  const normalized = ` ${key(text)} `;
  const occurrences = [];
  for (const entry of catalog) {
    for (const alias of entry.aliases) {
      const needle = ` ${alias} `;
      let start = normalized.indexOf(needle);
      while (start >= 0) {
        occurrences.push({ entry, alias, start, end: start + needle.length });
        start = normalized.indexOf(needle, start + 1);
      }
    }
  }
  // A name inside a longer one is part of it, not a second requirement:
  // "a mastered Animal Summoner" does not also ask for Summoner, and
  // "a High Fae" is not every Fae.
  const surviving = occurrences.filter((current) => !occurrences.some((other) =>
    other !== current && other.start <= current.start && other.end >= current.end &&
    other.end - other.start > current.end - current.start));
  return [...new Map(surviving.map(({ entry }) => [entry.key, entry])).values()];
}

function ownedByName(owned, candidate) {
  return owned.some((entry) =>
    entry.aliases.some((alias) => candidate.aliases.includes(alias)));
}

function addCheck(checks, id, labelKey, labelData, passed) {
  if (checks.some((check) => check.id === id)) return;
  checks.push({
    id,
    labelKey,
    labelData,
    status: passed ? REQUIREMENT_STATUS.PASS : REQUIREMENT_STATUS.FAIL
  });
}

/** "Proficient with shields and medium or heavy armor", clause by clause. */
function proficiencyRequirement(text, context, checks) {
  const owned = context.actor.proficiencies.map((entry) => entry?.name ?? entry);
  const check = (wanted, passed) => addCheck(checks,
    `proficiency:${wanted.map((name) => key(name)).join("|")}`, "LYRIAN.Requirement.Check.ProficientWith",
    { names: wanted.join(" / ") }, passed);
  for (const sentence of text.split(/[.;]/)) {
    const start = sentence.search(/\bproficien(?:t|cy)\b/i);
    if (start < 0) continue;
    const clause = sentence.slice(start);
    // "in at least 1 melee weapon", "in any two-handed melee weapon"
    const any = clause.match(/\b(?:in|with)\s+(?:at least\s+)?(?:1|one|any|a)\s+(two[- ]handed\s+)?(?:(melee|ranged)\s+)?weapon\b/i);
    if (any) {
      const kind = { twoHanded: Boolean(any[1]), melee: /melee/i.test(any[2] ?? ""), ranged: /ranged/i.test(any[2] ?? "") };
      check([any[0].replace(/^(?:in|with)\s+/i, "")], owned.some((name) => isWeaponKind(name, kind)));
      continue;
    }
    // "one of A, B or C" is one choice; otherwise "and" joins separate needs.
    const parts = /\b(?:one|any) of\b/i.test(clause) ? [clause] : clause.split(/\band\b(?!\s+(?:light|medium|heavy)\b)/i);
    for (const part of parts) {
      const wanted = proficienciesNamedIn(part);
      if (!wanted.length) continue;
      const either = /\bor\b|\b(?:one|any) of\b/i.test(part);
      const has = (name) => coversProficiency(owned, name);
      if (either) check(wanted, wanted.some(has));
      else for (const name of wanted) check([name], has(name));
    }
  }
}

/**
 * "5 skill points in the history skill", or a route past a class or race:
 * "or 10 points in Art (Flute) expertise".
 */
function skillRequirement(text, skills, checks, manual) {
  for (const sentence of text.split(".")) {
    const match = sentence.match(/(\d+)\s+(?:skill )?points? in (?:the |an )?([a-z]+)\b/i);
    const skillKey = match && Object.keys(LYRIAN.skills).find((entry) => entry.toLowerCase() === match[2].toLowerCase());
    if (!skillKey) continue;
    const minimum = Number(match[1]);
    const skill = skills[skillKey] ?? {};
    const named = [...sentence.matchAll(/\(([^)]+)\)/g)].map(([, name]) => key(name));
    const ranked = (skill.expertises ?? []).filter((entry) => Number(entry.rank) >= minimum);
    const met = named.length ? ranked.some((entry) => named.some((name) => key(entry.name).includes(name)))
      : (Number(skill.points) || 0) >= minimum;
    const alternative = /\balternatively\b|\bor\s+(?:at least\s+)?\d+\s+(?:skill )?points?\b/i.test(sentence);
    const orRace = /\bor be an?\b/i.test(sentence);
    if (!alternative && !orRace && named.length && !met && ranked.length) {
      manual.push(EXPERTISE_NAMED);
      continue;
    }
    if (!alternative && !orRace) {
      addCheck(checks, `skill:${skillKey}:${minimum}`, "LYRIAN.Requirement.Check.SkillPoints",
        { minimum, skill: game.i18n.localize(LYRIAN.skills[skillKey].label) }, met);
      continue;
    }
    const route = checks.find((check) => check.id.startsWith(orRace ? "race" : "class:named:"));
    if (!route) continue;
    // Named by hand, so "Jump" may well be the Jumping that is asked for.
    const alike = !met && orRace && ranked.length > 0;
    const instrument = !met && ranked.length > 0 && /\bof an instrument\b/i.test(sentence);
    if (met || instrument || alike) route.status = REQUIREMENT_STATUS.PASS;
    if (alike) manual.push(EXPERTISE_NAMED);
    if (instrument) manual.push("The expertise must be for an instrument");
  }
}

/**
 * Evaluate actor-state requirements without interpreting encounter facts that
 * Foundry cannot prove (for example, "an ally was hit" or "target is prone").
 * Unknown/contextual clauses are returned as manual instead of guessed.
 */
export function evaluateRequirement(requirement, context = {}) {
  const text = normalizeRequirement(requirement);
  const normalized = key(text);
  if (EMPTY_REQUIREMENTS.has(normalized)) {
    return { status: REQUIREMENT_STATUS.PASS, text, checks: [], manual: [] };
  }

  const classCatalog = names(context.catalog?.classes);
  const breakthroughCatalog = names(context.catalog?.breakthroughs);
  const abilityCatalog = names(context.catalog?.abilities);
  const raceCatalog = names(context.catalog?.races);
  const ownedClasses = names(context.actor?.classes);
  const ownedBreakthroughs = names(context.actor?.breakthroughs);
  const ownedAbilities = names(context.actor?.abilities);
  const ownedRaces = names(context.actor?.races);
  const checks = [];
  const manual = [];
  let recognized = false;
  let classDomain = false;
  let breakthroughDomain = false;
  let abilityDomain = false;
  let raceDomain = false;

  const masteryLanguage = /\b(mastered|maxed|mastery)\b/i.test(text);
  const anyClass = /\b(?:any|at least (?:one|1)) (?:class (?:mastered|maxed)|(?:mastered|maxed) class)\b/i.test(text);
  if (anyClass) {
    recognized = true;
    classDomain = true;
    addCheck(checks, "class:any-mastered", "LYRIAN.Requirement.Check.AnyClassMastered", {},
      // Early Ascension: "treated as having 1 class mastered" for exactly this.
      ownedClasses.some((entry) => entry.mastered) ||
      ownedBreakthroughs.some((entry) => entry.key === "early ascension"));
  }

  const classCountMatch = text.match(/\b(?:two|2) classes? (?:mastered|maxed)\b/i);
  if (classCountMatch) {
    recognized = true;
    classDomain = true;
    addCheck(checks, "class:two-mastered", "LYRIAN.Requirement.Check.TwoClassesMastered", {},
      ownedClasses.filter((entry) => entry.mastered).length >= 2);
    // Trickster: "of which 1 must be a tier 2 class".
    const tier = Number(text.match(/\bof which (?:1|one) must be a tier (\d)/i)?.[1]);
    if (tier) {
      addCheck(checks, `class:tier:${tier}`, "LYRIAN.Requirement.Check.TierClassMastered", { tier },
        ownedClasses.some((entry) => entry.mastered && entry.tier === tier));
    }
  }

  // "Any tier 2 mastered" drops the word "class" in five 0.13.3 entries
  // (Aetherologist, the three Mystic Eyes, Transcendent Lightning Style).
  for (const match of text.matchAll(/(?:any|one|1) tier\s*(\d+)(?: class)? (?:mastered|maxed)/gi)) {
    recognized = true;
    classDomain = true;
    const tier = Number(match[1]);
    addCheck(checks, `class:tier:${tier}`, "LYRIAN.Requirement.Check.TierClassMastered", { tier },
      ownedClasses.some((entry) => entry.mastered && entry.tier === tier));
  }

  // "Any points in Acolyte": the class at any level.
  for (const match of text.matchAll(/\bany points in (?:the )?([a-z][a-z' -]*)/gi)) {
    const wanted = mentioned(classCatalog, match[1])[0];
    if (!wanted) continue;
    recognized = true;
    classDomain = true;
    addCheck(checks, `class:points:${wanted.key}`, "LYRIAN.Requirement.Check.HaveClass", { class: wanted.name },
      ownedClasses.some((entry) => entry.key === wanted.key));
  }

  if (masteryLanguage) {
    for (const sentence of text.split(/[.;]/).map((part) => part.trim()).filter(Boolean)) {
      if (!/\b(mastered|maxed)\b/i.test(sentence)) continue;
      const candidates = mentioned(classCatalog, sentence.replace(/\bany points in [a-z' -]+/gi, " "));
      if (!candidates.length) continue;
      recognized = true;
      classDomain = true;
      const unique = [...new Map(candidates.map((entry) => [entry.key, entry])).values()];
      const mastered = unique.filter((candidate) =>
        ownedClasses.some((entry) => entry.key === candidate.key && entry.mastered));
      const alternative = /\bor\b/i.test(sentence) || (sentence.includes(",") && unique.length > 1);
      const passed = alternative ? mastered.length > 0 : mastered.length === unique.length;
      addCheck(
        checks,
        `class:named:${unique.map((entry) => entry.key).join("|")}`,
        "LYRIAN.Requirement.Check.NamedClassesMastered",
        { classes: unique.map((entry) => entry.name).join(alternative ? " / " : ", ") },
        passed
      );
    }
  }

  const mentionedBreakthroughs = mentioned(breakthroughCatalog, text);
  if (/\b(?:breakthrough|purchased|must have|requires?)\b/i.test(text) && mentionedBreakthroughs.length) {
    recognized = true;
    breakthroughDomain = true;
    const passed = mentionedBreakthroughs.some((candidate) => ownedByName(ownedBreakthroughs, candidate));
    addCheck(checks, `breakthrough:${mentionedBreakthroughs.map((entry) => entry.key).join("|")}`,
      "LYRIAN.Requirement.Check.OwnBreakthrough",
      { names: mentionedBreakthroughs.map((entry) => entry.name).join(" / ") }, passed);
  }

  const mentionedAbilities = mentioned(abilityCatalog, text);
  if (/\b(?:ability|learned|possess|must have|requires?)\b/i.test(text) && mentionedAbilities.length) {
    recognized = true;
    abilityDomain = true;
    const passed = mentionedAbilities.some((candidate) => ownedByName(ownedAbilities, candidate));
    addCheck(checks, `ability:${mentionedAbilities.map((entry) => entry.key).join("|")}`,
      "LYRIAN.Requirement.Check.KnowAbility",
      { names: mentionedAbilities.map((entry) => entry.name).join(" / ") }, passed);
  }

  // "Have Fae Flash II" is an ability, not the Fae race.
  // "Must be in Dog Form" and "in Lone Wolf Stance" name what is active, not a race.
  const raceText = text.replace(/\b(?:Fae|Faerie) (?:Flash|Step)\b/gi, " ")
    .replace(/\bin (?:an? |the |your )?(?:[a-z'-]+ ){1,3}(?:form|stance)\b/gi, " ");
  const raceMentions = mentioned(raceCatalog, raceText);
  // Two names side by side, with no comma between: "Nio, Bullfolk" is a list.
  const phrases = raceText.split(/[,;.:/&]/).map((phrase) => ` ${key(phrase)} `);
  const sideBySide = (first, second) => phrases.some((phrase) => phrase.includes(` ${first} ${second} `));
  // "a Raijin Youkai" is one race, the more specific one, not either of two.
  const mentionedRaces = raceMentions.filter((candidate) => !raceMentions.some((other) =>
    other !== candidate && other.aliases.some((specific) => candidate.aliases.some((family) =>
      sideBySide(specific, family)))));
  // "Human. Ranger mastered." opens with the race and nothing else says so.
  const opening = key(raceText.split(/[.,;]/)[0]);
  const exactRace = mentionedRaces.some((candidate) =>
    candidate.aliases.includes(normalized) || candidate.aliases.includes(opening));
  if ((/\b(?:race|only|must be|be a|be human|be fae|be chimera|be youkai)\b/i.test(text) || exactRace) && mentionedRaces.length) {
    recognized = true;
    raceDomain = true;
    // "Arachne Spiderfolk": the race, but only with that breakthrough.
    const qualifiedBy = (candidate) => breakthroughCatalog.find((entry) => entry.aliases.some((first) =>
      candidate.aliases.some((race) => sideBySide(first, race))));
    // The Unknown Paladin: "you fulfill the human requirement to become a
    // Paladin", so it counts for Paladin classes and nothing else.
    const paladin = /\bpaladin\b/i.test(String(context.subject ?? "")) &&
      ownedBreakthroughs.some((entry) => entry.key === "the unknown paladin");
    const matched = mentionedRaces.filter((candidate) => {
      if (paladin && candidate.key === "human") return true;
      const needed = qualifiedBy(candidate);
      return ownedByName(ownedRaces, candidate) && (!needed || ownedByName(ownedBreakthroughs, needed));
    });
    // Of the race, but without the breakthrough the text asks for with it.
    const unqualified = !matched.length && mentionedRaces.some((candidate) => ownedByName(ownedRaces, candidate));
    addCheck(checks, `${unqualified ? "race-qualified" : "race"}:${mentionedRaces.map((entry) => entry.key).join("|")}`,
      "LYRIAN.Requirement.Check.BeRace",
      { names: mentionedRaces.map((entry) => entry.name).join(" / ") }, matched.length > 0);
    // "A human and only a human": no second family.
    const only = text.match(/\bonly an? ([a-z]+)\b/i);
    const sole = only ? mentioned(raceCatalog, only[1])[0] : null;
    if (sole && matched.length && ownedRaces.some((race) => raceCatalog.some((entry) => entry.key === race.key) &&
        !ownedByName([race], sole))) {
      addCheck(checks, `race-only:${sole.key}`, "LYRIAN.Requirement.Check.OnlyRace", { name: sole.name }, false);
    }
    // "Nio, Bullfolk, Bearfolk or Male Oni": the sheet does not record sex, so
    // a character who qualifies only through the qualified race is confirmed
    // by hand rather than let through or refused.
    const qualified = [...text.matchAll(/\b(?:male|female)\s+([a-z][a-z'-]*)/gi)].map((m) => key(m[1]));
    if (matched.length && matched.every((candidate) =>
      candidate.aliases.some((alias) => qualified.includes(alias)))) {
      manual.push("The character's sex must be confirmed");
    }
  }

  // "Evil Eye mastered or Oni plus any tier 2 mastered" (the three Mystic Eyes
  // classes): being the race stands in for mastering the named class, and the
  // tier clause applies either way. The race has none of the words the race
  // check above looks for, so it is read here from its position.
  const raceInstead = text.match(/\bmastered\s+or\s+([a-z][a-z' -]*?)\s+plus\b/i);
  const insteadRace = raceInstead ? mentioned(raceCatalog, raceInstead[1])[0] : null;
  if (insteadRace) {
    const named = checks.find((check) => check.id.startsWith("class:named:"));
    if (named) {
      named.labelData = { classes: `${named.labelData.classes} / ${insteadRace.name}` };
      if (ownedByName(ownedRaces, insteadRace)) named.status = REQUIREMENT_STATUS.PASS;
    }
  }

  for (const match of text.matchAll(/(\d[\d,]*)\+?\s+spirit core/gi)) {
    recognized = true;
    const minimum = Number(match[1].replaceAll(",", ""));
    addCheck(checks, `spirit-core:${minimum}`, "LYRIAN.Requirement.Check.SpiritCore", { minimum },
      Number(context.actor?.spiritCore ?? 0) >= minimum);
  }

  if (/\b(?:at|chosen at|taken at) character creation\b/i.test(text)) {
    recognized = true;
    // "At character creation or after being killed by a vampire's bite": the
    // second route is the table's call, so ask instead of refusing.
    if (!context.atCharacterCreation && /\bcharacter creation,?\s+or\s+after\b/i.test(text)) {
      manual.push("How it was earned must be confirmed");
    } else addCheck(checks, "character-creation", "LYRIAN.Requirement.Check.CharacterCreation", {},
      Boolean(context.atCharacterCreation));
  }

  // "Any class mastered or Fire mastery", "Mage mastered or Wind mastered":
  // the element stands in for the class.
  const elements = context.actor?.elements;
  const elementRoute = text.match(new RegExp(
    `\\bor\\s+(?:have\\s+)?(?:the\\s+)?(${Object.keys(ELEMENTAL_MASTERIES).join("|")}|ice)\\b(?:\\s+element)?\\s+master(?:ed|y)\\b`, "i"));
  if (elements && elementRoute) {
    const wanted = elementRoute[1].toLowerCase() === "ice" ? "frost" : elementRoute[1].toLowerCase();
    const route = checks.find((check) => /^class:(?:any-mastered|named:)/.test(check.id));
    if (route) {
      route.labelKey = "LYRIAN.Requirement.Check.ClassOrElement";
      route.labelData = {
        class: route.labelData.classes ?? game.i18n.localize("LYRIAN.Requirement.AnyClass"),
        element: ELEMENTAL_MASTERIES[wanted].name
      };
      if (elements.includes(wanted)) route.status = REQUIREMENT_STATUS.PASS;
      else if (route.status !== REQUIREMENT_STATUS.PASS && context.actor.openElements?.includes(wanted)) {
        route.status = REQUIREMENT_STATUS.PASS;
        manual.push(`The element picked must be ${ELEMENTAL_MASTERIES[wanted].name}`);
      }
    }
  }
  if (elements && /\bone element mastered\b/i.test(text)) {
    recognized = true;
    addCheck(checks, "element:any", "LYRIAN.Requirement.Check.AnyElement", {}, elements.length > 0);
  }

  const spells = context.actor?.spells;
  if (Number.isFinite(spells) && /\bat least (?:1|one) spell\b/i.test(text)) {
    recognized = true;
    addCheck(checks, "spell:any", "LYRIAN.Requirement.Check.AnySpell", {}, spells > 0);
    if (spells && /\bspell that deals damage\b/i.test(text)) manual.push("The spell must deal damage");
  }

  if (context.actor?.skills) skillRequirement(text, context.actor.skills, checks, manual);
  if (checks.some((check) => check.id.startsWith("skill:"))) recognized = true;

  if (context.actor?.proficiencies && /\bproficien(?:t|cy)\b/i.test(text)) {
    const before = checks.length;
    proficiencyRequirement(text, context, checks);
    if (checks.length > before) recognized = true;
  }

  const equipped = names(context.actor?.equippedWeapons);
  // "Light swords", "Heavy Blades": the rulebook writes some of them as plurals.
  const weaponNames = names(context.catalog?.weapons).map((entry) => ({
    ...entry, aliases: [...entry.aliases, ...entry.aliases.map((alias) => `${alias}s`)]
  }));
  const weaponOnly = mentioned(weaponNames, text);
  // "A melee weapon or with a Set of Missiles": any melee weapon will do.
  const anyMelee = /\bwith an? melee weapon or\b/i.test(text);
  if (/\b(?:only|must be using|attack with)\b/i.test(text) && weaponOnly.length) {
    recognized = true;
    addCheck(checks, `weapon:${weaponOnly.map((entry) => entry.key).join("|")}`,
      "LYRIAN.Requirement.Check.UseWeapon",
      { names: [...(anyMelee ? [game.i18n.localize("LYRIAN.Requirement.AnyMelee")] : []),
        ...weaponOnly.map((entry) => entry.name)].join(" / ") },
      (anyMelee && Boolean(context.actor?.hasMeleeWeapon)) || weaponOnly.some((candidate) => ownedByName(equipped, candidate)));
  }
  if (/\btwo[- ]handed weapons? only\b/i.test(text)) {
    recognized = true;
    addCheck(checks, "weapon:two-handed", "LYRIAN.Requirement.Check.UseTwoHanded", {},
      Boolean(context.actor?.hasTwoHandedWeapon));
  }
  if (/\b(?:using|use|with) (?:a )?(?:great)?shield\b/i.test(text)) {
    recognized = true;
    addCheck(checks, "equipment:shield", "LYRIAN.Requirement.Check.UseShield", {},
      Boolean(context.actor?.hasShield));
  }

  if (/\bGM approval\b/i.test(text)) manual.push("GM approval is required");

  const contextual = /\b(?:target|ally|enemy|previous action|previous turn|this encounter|same encounter|within range|airborne|mounted|stance|active|affected by|took damage|dealt damage|failed a saving throw|crafting session|gathering session|GM(?:'s)? discretion)\b/i;
  if (contextual.test(text)) manual.push("Encounter or GM context must be confirmed");

  // Cross-domain alternatives are deliberately advisory unless one side is
  // already proven. This prevents a valid alternative from being blocked by a
  // parser that cannot safely reconstruct the rulebook's full expression.
  const domains = [raceDomain, breakthroughDomain, abilityDomain, classDomain].filter(Boolean).length;
  const crossDomainAlternative = /\bor\b/i.test(text) && domains > 1;
  if (crossDomainAlternative) {
    const refused = certainFailure(text, context);
    if (refused) {
      return {
        status: REQUIREMENT_STATUS.FAIL, text, manual: [],
        checks: [...checks.filter((check) => check.status === REQUIREMENT_STATUS.PASS), ...refused]
      };
    }
  }
  const failed = checks.filter((check) => check.status === REQUIREMENT_STATUS.FAIL);
  const passed = checks.filter((check) => check.status === REQUIREMENT_STATUS.PASS);
  if (crossDomainAlternative && passed.length && !failed.length && !manual.includes(EXPERTISE_NAMED)) {
    return { status: REQUIREMENT_STATUS.PASS, text, checks, manual };
  }
  if (crossDomainAlternative && failed.length) manual.push("An alternative requirement needs confirmation");

  // "Divine's Chosen breakthrough or be human": two routes, both read, neither
  // met. Nothing is left for the table to confirm.
  const noRouteMet = crossDomainAlternative && !passed.length && failed.length === 2 && manual.length === 1 &&
    !masteryLanguage && (text.match(/\bor\b/gi) ?? []).length === 1 && !/[.;,].*\S/.test(text.replace(/\.\s*$/, ""));
  if (noRouteMet) return { status: REQUIREMENT_STATUS.FAIL, text, checks, manual: [] };

  if (failed.length && !crossDomainAlternative) {
    return { status: REQUIREMENT_STATUS.FAIL, text, checks, manual };
  }
  if (!recognized || manual.length || crossDomainAlternative) {
    return { status: REQUIREMENT_STATUS.MANUAL, text, checks, manual: [...new Set(manual.length ? manual : ["Requirement needs confirmation"])] };
  }
  return { status: REQUIREMENT_STATUS.PASS, text, checks, manual: [] };
}

/**
 * The failed checks that settle it whatever the "or" in a text leaves open, or
 * null. Dragoon: "Lancer mastered. 10 Points in ... or be a Jiangshi" needs
 * Lancer either way. Thief: "Be a rabbitfolk or have Rogue mastered and ..." is
 * out when neither side is met.
 */
function certainFailure(text, context) {
  if (/\balternatively\b/i.test(text)) return null;
  const failedIn = (part) => {
    const result = evaluateRequirement(part, context);
    return result.status === REQUIREMENT_STATUS.FAIL
      ? result.checks.filter((check) => check.status === REQUIREMENT_STATUS.FAIL) : null;
  };
  const sentences = text.split(/[.;]\s*(?=[A-Z0-9])/).map((part) => part.trim()).filter(Boolean);
  for (const sentence of sentences) {
    const routes = sentence.split(/\s+or\s+/i);
    if (sentences.length < 2 && routes.length < 2) continue;
    const failures = routes.map(failedIn);
    if (failures.every(Boolean)) return failures.flat();
  }
  return null;
}

async function packCatalog(packName, fields = []) {
  const pack = game.packs.get(`lyrian-chronicles.${packName}`);
  if (!pack) return [];
  const index = await pack.getIndex({ fields });
  return index.map((entry) => ({ name: entry.name, ...(entry.system ?? {}) }));
}

export async function actorRequirementContext(actor, options = {}) {
  const [classes, breakthroughs, abilities, races] = await Promise.all([
    packCatalog("classes", ["system.tier"]),
    packCatalog("breakthroughs"),
    packCatalog("player-abilities"),
    packCatalog("races")
  ]);
  const proficiencies = collectActorProficiencies(actor);
  const equipment = actor.system.equipment ?? {};
  const ownedRaces = actor.items.filter((item) => item.type === "race").flatMap((item) => [
    item.name, item.system.primaryRace, item.system.subrace, item.system.clan,
    item.system.selectedVariant
  ].filter(Boolean));
  return {
    atCharacterCreation: Boolean(options.atCharacterCreation),
    catalog: {
      classes,
      breakthroughs,
      abilities,
      races,
      weapons: Object.entries(LYRIAN.weaponGroups).flatMap(([group, definition]) => [
        group, game.i18n.localize(definition.label)
      ])
    },
    actor: {
      classes: actor.items.filter((item) => item.type === "class").map((item) => ({
        name: item.name,
        tier: item.system.tier,
        level: item.system.abilitiesUnlocked,
        mastered: item.system.mastered
      })),
      breakthroughs: actor.items.filter((item) => item.type === "breakthrough").map((item) => item.name),
      abilities: actor.items.filter((item) => ["ability", "monsterAbility"].includes(item.type)).map((item) => item.name),
      races: ownedRaces,
      // Unarmed as this table's baseline is not a proficiency anyone earned.
      proficiencies: [...proficiencies.groups.weapons, ...proficiencies.groups.armor]
        .filter((entry) => !entry.granted || entry.sources.length).map((entry) => entry.name),
      elements: actor.system.elements ?? [],
      spells: actor.items.filter((item) => item.type === "ability" &&
        /\bspell\b/i.test(Array.from(item.system.keywords ?? []).join(" "))).length,
      skills: Object.fromEntries(Object.entries(actor.system.skills ?? {}).map(([name, skill]) => [name, {
        points: (Number(skill.rank) || 0) + (Number(skill.points) || 0),
        expertises: [...(skill.expertises ?? []), ...(skill.free ?? [])]
      }])),
      spiritCore: actor.system.spiritCore,
      equippedWeapons: (equipment.weapons ?? []).flatMap((weapon) => [
        weapon.name,
        weapon.system?.group,
        weapon.system?.group ? game.i18n.localize(LYRIAN.weaponGroups[weapon.system.group]?.label ?? weapon.system.group) : ""
      ].filter(Boolean)),
      hasMeleeWeapon: (equipment.weapons ?? []).some((weapon) => !weapon.system?.isRanged),
      hasTwoHandedWeapon: (equipment.weapons ?? []).some((weapon) => weapon.system?.isTwoHanded),
      hasShield: Boolean(equipment.shield)
    }
  };
}

export async function evaluateItemRequirements(actor, item, options = {}) {
  const requirement = item?.system?.requirements ?? item?.system?.requirement ?? "";
  const context = await actorRequirementContext(actor, options);
  context.subject = item?.type === "class" ? item.name : "";
  if (item?.type === "class") {
    // A class just dropped is on the sheet already, and can't be its own
    // prerequisite, by level or by the element it teaches.
    const others = actor.items.filter((owned) => owned.id !== item.id &&
      !(owned.type === "class" && owned.system.stableId && owned.system.stableId === item.system.stableId));
    context.actor.elements = masteredElements(others);
    context.actor.classes = context.actor.classes.filter((owned) => owned.name !== item.name);
  }
  return evaluateRequirement(requirement, context);
}

export async function confirmItemRequirements(actor, item, options = {}) {
  const result = await evaluateItemRequirements(actor, item, options);
  if (result.status === REQUIREMENT_STATUS.PASS) return true;

  // Names and requirements can be typed by anyone who may edit the item.
  const escape = foundry.utils.escapeHTML;
  const failed = result.checks
    .filter((check) => check.status === REQUIREMENT_STATUS.FAIL)
    .map((check) => `<li>${escape(game.i18n.format(check.labelKey, check.labelData))}</li>`)
    .join("");
  const content = [
    `<p><strong>${escape(item.name)}</strong></p>`,
    `<p>${escape(result.text)}</p>`,
    failed ? `<p>${game.i18n.localize("LYRIAN.Requirement.NotMet")}</p><ul>${failed}</ul>` : "",
    result.status === REQUIREMENT_STATUS.MANUAL
      ? `<p>${game.i18n.localize("LYRIAN.Requirement.ManualPrompt")}</p>`
      : `<p>${game.i18n.localize("LYRIAN.Requirement.AutomaticFailed")}</p>`
  ].join("");

  if (result.status === REQUIREMENT_STATUS.FAIL && !game.user.isGM) {
    ui.notifications.warn(game.i18n.format("LYRIAN.Requirement.Failed", { name: item.name }));
    return false;
  }
  return foundry.applications.api.DialogV2.confirm({
    window: { title: game.i18n.format("LYRIAN.Requirement.ConfirmTitle", { name: item.name }) },
    content
  });
}
