import { LYRIAN } from "../config.mjs";
import { collectActorProficiencies } from "./proficiencies.mjs";

export const REQUIREMENT_STATUS = Object.freeze({
  PASS: "pass",
  FAIL: "fail",
  MANUAL: "manual"
});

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
    .replace(/\s+/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();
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
  const raceText = text.replace(/\b(?:Fae|Faerie) (?:Flash|Step)\b/gi, " ");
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

  const proficiencyNames = names(context.actor?.proficiencies);
  if (/\bproficien(?:t|cy)\b/i.test(text)) {
    const proficiencyCatalog = names(context.catalog?.proficiencies);
    const requested = mentioned(proficiencyCatalog, text);
    if (requested.length) {
      recognized = true;
      const passed = /\b(?:one of|at least one|any)\b/i.test(text)
        ? requested.some((candidate) => ownedByName(proficiencyNames, candidate))
        : requested.every((candidate) => ownedByName(proficiencyNames, candidate));
      addCheck(checks, `proficiency:${requested.map((entry) => entry.key).join("|")}`,
        "LYRIAN.Requirement.Check.ProficientWith",
        { names: requested.map((entry) => entry.name).join(" / ") }, passed);
    }
  }

  const equipped = names(context.actor?.equippedWeapons);
  const weaponOnly = mentioned(names(context.catalog?.weapons), text);
  if (/\b(?:only|must be using|attack with)\b/i.test(text) && weaponOnly.length) {
    recognized = true;
    addCheck(checks, `weapon:${weaponOnly.map((entry) => entry.key).join("|")}`,
      "LYRIAN.Requirement.Check.UseWeapon",
      { names: weaponOnly.map((entry) => entry.name).join(" / ") },
      weaponOnly.some((candidate) => ownedByName(equipped, candidate)));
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
  const failed = checks.filter((check) => check.status === REQUIREMENT_STATUS.FAIL);
  const passed = checks.filter((check) => check.status === REQUIREMENT_STATUS.PASS);
  if (crossDomainAlternative && passed.length && !failed.length) {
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
      proficiencies: [
        ...Object.entries(LYRIAN.weaponGroups).flatMap(([group, definition]) => [
          group, game.i18n.localize(definition.label)
        ]),
        ...Object.entries(LYRIAN.armorCategories).flatMap(([category, definition]) => [
          category, game.i18n.localize(definition.label),
          `${game.i18n.localize(definition.label)} armor`,
          `${game.i18n.localize(definition.label)} armour`
        ]),
        ...proficiencies.groups.weapons.map((entry) => entry.name),
        ...proficiencies.groups.armor.map((entry) => entry.name)
      ],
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
      proficiencies: [
        ...proficiencies.groups.weapons.map((entry) => entry.name),
        ...proficiencies.groups.armor.map((entry) => entry.name),
        // "Proficient with Light and Medium armor" leaves the word off Light.
        ...proficiencies.groups.armor.map((entry) => entry.name.replace(/\s+armou?r$/i, ""))
      ],
      spiritCore: actor.system.spiritCore,
      equippedWeapons: (equipment.weapons ?? []).flatMap((weapon) => [
        weapon.name,
        weapon.system?.group,
        weapon.system?.group ? game.i18n.localize(LYRIAN.weaponGroups[weapon.system.group]?.label ?? weapon.system.group) : ""
      ].filter(Boolean)),
      hasTwoHandedWeapon: (equipment.weapons ?? []).some((weapon) => weapon.system?.isTwoHanded),
      hasShield: Boolean(equipment.shield)
    }
  };
}

export async function evaluateItemRequirements(actor, item, options = {}) {
  const requirement = item?.system?.requirements ?? item?.system?.requirement ?? "";
  const context = await actorRequirementContext(actor, options);
  context.subject = item?.type === "class" ? item.name : "";
  return evaluateRequirement(requirement, context);
}

export async function confirmItemRequirements(actor, item, options = {}) {
  const result = await evaluateItemRequirements(actor, item, options);
  if (result.status === REQUIREMENT_STATUS.PASS) return true;

  const failed = result.checks
    .filter((check) => check.status === REQUIREMENT_STATUS.FAIL)
    .map((check) => `<li>${game.i18n.format(check.labelKey, check.labelData)}</li>`)
    .join("");
  const content = [
    `<p><strong>${item.name}</strong></p>`,
    `<p>${result.text}</p>`,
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
