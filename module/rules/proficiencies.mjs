import { mixedHouse } from "./breakthrough-effects.mjs";
import { tookClanSkills } from "./race-choices.mjs";

const CANONICAL = Object.freeze({
  "light armor": ["armor", "Light Armor"],
  "medium armor": ["armor", "Medium Armor"],
  "heavy armor": ["armor", "Heavy Armor"],
  "shield": ["armor", "Shields"],
  "shields": ["armor", "Shields"],
  "normal shield": ["armor", "Shields"],
  "normal shields": ["armor", "Shields"],
  "greatshield": ["armor", "Greatshields"],
  "greatshields": ["armor", "Greatshields"],
  "small weapon": ["weapons", "Small Weapons"],
  "small weapons": ["weapons", "Small Weapons"],
  "bludgeoning weapon": ["weapons", "Bludgeoning Weapons"],
  "bludgeoning weapons": ["weapons", "Bludgeoning Weapons"],
  "dueling weapon": ["weapons", "Dueling Weapons"],
  "dueling weapons": ["weapons", "Dueling Weapons"],
  "light sword": ["weapons", "Light Swords"],
  "light swords": ["weapons", "Light Swords"],
  "polearm": ["weapons", "Polearm"],
  "polearms": ["weapons", "Polearm"],
  "longsword": ["weapons", "Longsword"],
  "longswords": ["weapons", "Longsword"],
  "axe": ["weapons", "Axe"],
  "axes": ["weapons", "Axe"],
  "katana": ["weapons", "Katana"],
  "katanas": ["weapons", "Katana"],
  "heavy blade": ["weapons", "Heavy Blades"],
  "heavy blades": ["weapons", "Heavy Blades"],
  "twinblade": ["weapons", "Twinblade"],
  "twinblades": ["weapons", "Twinblade"],
  "thrown weapon": ["weapons", "Thrown Weapons"],
  "thrown weapons": ["weapons", "Thrown Weapons"],
  "throwing weapon": ["weapons", "Thrown Weapons"],
  "throwing weapons": ["weapons", "Thrown Weapons"],
  "set of missile": ["weapons", "Set of Missiles"],
  "set of missiles": ["weapons", "Set of Missiles"],
  "bow": ["weapons", "Bow"],
  "bows": ["weapons", "Bow"],
  "crossbow": ["weapons", "Crossbow"],
  "crossbows": ["weapons", "Crossbow"],
  "sling": ["weapons", "Sling"],
  "slings": ["weapons", "Sling"],
  "pistol": ["weapons", "Pistol"],
  "pistols": ["weapons", "Pistol"],
  "musket": ["weapons", "Musket"],
  "muskets": ["weapons", "Musket"],
  "sets of missiles": ["weapons", "Set of Missiles"],
  "shotgun": ["weapons", "Shotgun"],
  "shotguns": ["weapons", "Shotgun"],
  "sniper rifle": ["weapons", "Sniper Rifle"],
  "sniper rifles": ["weapons", "Sniper Rifle"],
  "saboteur thread dagger": ["weapons", "Saboteur Thread Daggers"],
  "saboteur thread daggers": ["weapons", "Saboteur Thread Daggers"],
  "lance": ["weapons", "Lance"],
  "lances": ["weapons", "Lance"],
  "whip": ["weapons", "Whip"],
  "whips": ["weapons", "Whip"],
  "gauntlet": ["weapons", "Gauntlets"],
  "gauntlets": ["weapons", "Gauntlets"],
  "channeling weapon": ["weapons", "Channeling Weapons"],
  "channeling weapons": ["weapons", "Channeling Weapons"],
  "wand": ["weapons", "Wands"],
  "wands": ["weapons", "Wands"],
  "staff": ["weapons", "Staves"],
  "staffs": ["weapons", "Staves"],
  "staves": ["weapons", "Staves"],
  "magic staff": ["weapons", "Staves"],
  "magic staffs": ["weapons", "Staves"],
  "scythe": ["weapons", "Scythe"],
  "scythes": ["weapons", "Scythe"],
  "giant scissors": ["weapons", "Giant Scissors"],
  "pickaxe": ["weapons", "Pickaxe"],
  "pickaxes": ["weapons", "Pickaxe"],
  "hori": ["weapons", "Hori"],
  "sickle": ["weapons", "Sickle"],
  "sickles": ["weapons", "Sickle"],
  "artificer's multitool": ["weapons", "Artificer's Multitool"],
  "smith's hammer": ["weapons", "Smith's Hammer"],
  "cannon": ["weapons", "Cannons"],
  "cannons": ["weapons", "Cannons"],
  "artifice chainsaw": ["weapons", "Artifice Chainsaws"],
  "artifice chainsaws": ["weapons", "Artifice Chainsaws"],
  "unarmed": ["weapons", "Unarmed"]
});

const FIXED_TERMS = Object.freeze(Object.keys(CANONICAL).sort((a, b) => b.length - a.length));

const LANGUAGES = Object.freeze(["Common", "Sorthen", "Sylvan", "Kiraran"]);

export const COMMON_WEAPON_PROFICIENCIES = Object.freeze([
  "Small Weapons", "Polearm", "Light Swords", "Longsword", "Dueling Weapons",
  "Axe", "Bludgeoning Weapons", "Katana", "Heavy Blades", "Twinblade",
  "Thrown Weapons", "Set of Missiles", "Bow", "Crossbow", "Musket", "Sling"
]);

/**
 * Gauntlets are left out: "If you are proficient in unarmed attacks, you are
 * automatically proficient in this weapon. Otherwise, you are never proficient."
 */
export const SPECIALIZED_WEAPON_PROFICIENCIES = Object.freeze([
  "Pistol", "Shotgun", "Sniper Rifle", "Saboteur Thread Daggers", "Lance", "Whip", "Channeling Weapons",
  "Artifice Chainsaws"
]);

/** Artisan weapons, "a subclass of specialized weapons". */
export const OTHER_WEAPON_PROFICIENCIES = Object.freeze([
  "Scythe", "Giant Scissors", "Pickaxe", "Hori", "Sickle", "Smith's Hammer"
]);

/** Common groups used at range; the rest are melee. A thrown weapon is both. */
const COMMON_RANGED = Object.freeze([
  "Thrown Weapons", "Set of Missiles", "Bow", "Crossbow", "Musket", "Sling"
]);

const RANGED = new Set([
  ...COMMON_RANGED.filter((name) => name !== "Thrown Weapons"), "Pistol", "Shotgun", "Sniper Rifle", "Cannons", "Wands"
]);
/** Melee groups with no two-handed version. */
const ONE_HANDED = new Set([
  "Small Weapons", "Light Swords", "Dueling Weapons", "Saboteur Thread Daggers", "Lance", "Whip", "Gauntlets", "Hori",
  "Sickle", "Unarmed", "Thrown Weapons"
]);

/** Whether a weapon group is of the kind a rule asks for: "any two-handed melee weapon". */
export function isWeaponKind(name, { melee = false, ranged = false, twoHanded = false } = {}) {
  const known = canonicalProficiency(name, "weapons");
  if (known.kind !== "weapons") return false;
  if (melee && RANGED.has(known.name)) return false;
  if (ranged && !RANGED.has(known.name) && known.name !== "Thrown Weapons") return false;
  return !(twoHanded && ONE_HANDED.has(known.name));
}

/** Whether one of the owned proficiencies covers `name`: a wand is a channeling weapon. */
export function coversProficiency(owned, name) {
  const wanted = proficiencyKey(canonicalProficiency(name).name);
  const channeling = ["wands", "staves"].includes(wanted);
  return Array.from(owned ?? []).some((entry) => {
    const { key } = canonicalProficiency(entry);
    return key === wanted || (channeling && key === "channeling weapons");
  });
}

/** Every proficiency a piece of rules text names, longest name first where they overlap. */
export function proficienciesNamedIn(value) {
  // "medium or heavy armor", "Light and Medium armor"
  let text = String(value ?? "").replace(
    /\b(light|medium|heavy)(?=\s*(?:,|\band\b|\bor\b)\s*(?:light|medium|heavy)\b[^.;]*\barmou?r\b)/gi, "$1 armor");
  text = ` ${proficiencyKey(text).replaceAll("armour", "armor").replaceAll(" ", "  ")} `;
  const found = [];
  for (const term of FIXED_TERMS) {
    const needle = ` ${term.replaceAll(" ", "  ")} `;
    const at = text.indexOf(needle);
    if (at < 0) continue;
    text = text.replaceAll(needle, " ".repeat(needle.length));
    found.push({ at, name: CANONICAL[term][1] });
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map(({ name }) => name))];
}

export const ARMOR_PROFICIENCIES = Object.freeze([
  "Light Armor", "Medium Armor", "Heavy Armor", "Shields", "Greatshields"
]);

const CHOICE_TITLES = Object.freeze({
  "language-choice": "Additional language or dialect",
  "common-weapons": "Common weapon group",
  "specialized-weapons": "Specialized weapon group",
  "common-or-specialized-weapons": "Common or specialized weapon group",
  "listed-weapons": "Weapon group",
  "listed-options": "Weapon proficiency",
  "heavy-armor-or-greatshield": "Heavy Armor or Greatshield",
  "armor-choice": "Armor or shield proficiency",
  "armor-or-shield": "Armor or shield proficiency",
  "weapon-choice": "Weapon proficiency"
});

function plainText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Case-insensitive duplicate key shared by automatic and manual entries. */
export function proficiencyKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[^a-z0-9']+/g, " ")
    .replace(/\s+/g, " ");
}

/** The name unarmed proficiency is stored under, per the CANONICAL map above. */
export const UNARMED_PROFICIENCY = "Unarmed";

/**
 * Weapon proficiencies every character has without being granted them.
 *
 * Unarmed is baseline here by table decision. The rulebook's alternative —
 * an unproficient unarmed strike dealing a flat 1 point instead of a full
 * One-Handed weapon's damage — is therefore not reached. Remove the entry to
 * put that rule back; everything else reads this list rather than assuming.
 */
export const BASELINE_WEAPON_PROFICIENCIES = Object.freeze([UNARMED_PROFICIENCY]);

/**
 * Whether a character is proficient with unarmed strikes.
 *
 * True for everyone while Unarmed is baseline, but written to read the real
 * sources rather than return a constant, so removing it from the baseline
 * restores the rulebook behaviour without touching anything else.
 *
 * A grant from a race, a class or the proficiencies tab canonicalizes to the
 * weapon proficiency "Unarmed" and is stored by name. The separate
 * `proficiencies.unarmed` boolean has no writer anywhere in the system, but is
 * still honoured so a document carrying it set keeps the grant.
 */
export function isUnarmedProficient(system) {
  if (system?.proficiencies?.unarmed) return true;
  const target = proficiencyKey(UNARMED_PROFICIENCY);
  const held = [
    ...BASELINE_WEAPON_PROFICIENCIES,
    ...Array.from(system?.proficiencies?.weapons ?? [])
  ];
  return held.some((name) => proficiencyKey(name) === target);
}

/** Normalize common official spelling/plural variants while preserving homebrew names. */
export function canonicalProficiency(value, requestedKind = "weapons") {
  const key = proficiencyKey(value);
  // The sheet labels say "Armour"; the rulebook's names say "Armor".
  const known = CANONICAL[key] ?? CANONICAL[key.replaceAll("armour", "armor")];
  if (known) return { kind: known[0], name: known[1], key: proficiencyKey(known[1]) };
  const name = String(value ?? "").trim().replace(/\s+/g, " ");
  return { kind: requestedKind, name, key };
}

function emptyGrant() {
  return { weapons: [], armor: [], languages: [], choices: [] };
}

function countFrom(value) {
  const number = Number.parseInt(value, 10);
  if (Number.isFinite(number)) return number;
  return /^(?:one|a|single)$/i.test(String(value ?? "")) ? 1 : 1;
}

function choice(key, kind, label, options, count = 1, allowCustom = false) {
  return { key, kind, label: label.trim(), options: [...new Set(options)], count, allowCustom };
}

function choiceTitle(rule) {
  const baseKey = String(rule.key ?? "").replace(/-\d+$/, "");
  return CHOICE_TITLES[baseKey] ?? `${rule.kind === "armor" ? "Armor" : rule.kind === "languages" ? "Language" : "Weapon"} proficiency`;
}

function choiceTitleKey(rule) {
  const baseKey = String(rule.key ?? "").replace(/-\d+$/, "");
  const known = new Set(Object.keys(CHOICE_TITLES));
  if (known.has(baseKey)) return `LYRIAN.Proficiency.Choice.${baseKey}`;
  return `LYRIAN.Proficiency.Choice.${rule.kind}`;
}

function explicitWeaponList(value) {
  return String(value ?? "")
    .split(/,|\band\b|\bor\b/i)
    .map((entry) => entry.replace(/[.;:]+$/g, "").trim())
    .filter(Boolean)
    .map((entry) => canonicalProficiency(entry, "weapons").name)
    .filter((entry) => entry && entry.toLowerCase() !== "weapons");
}

/** Convert official choice wording into enforceable, source-owned selection rules. */
function parseProficiencyChoices(text) {
  const choices = [];
  const add = (entry) => {
    let key = entry.key;
    let suffix = 2;
    while (choices.some((existing) => existing.key === key)) key = `${entry.key}-${suffix++}`;
    choices.push({ ...entry, key });
  };

  if (/language of your choice|special dialect of your sub-?race/i.test(text)) {
    add(choice(
      "language-choice", "languages", "Choose one additional language or subrace dialect.",
      LANGUAGES, 1, true
    ));
  }

  const sentences = text.split(/(?<=[.!?])\s+/);
  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index].trim();
    if (!/proficien/i.test(sentence)) continue;
    const alternative = /^Alternatively\b/i.test(sentences[index + 1] ?? "") ? ` ${sentences[index + 1]}` : "";
    const wording = `${sentence}${alternative}`.trim();

    let match = sentence.match(/\b(\d+|one|a|single)\s+common(?:\s+weapon)?(?:\s+groups?)?\s+and\s+(\d+|one|a|single)\s+specialized/i);
    if (match) {
      add(choice("common-weapons", "weapons", sentence, COMMON_WEAPON_PROFICIENCIES, countFrom(match[1])));
      add(choice("specialized-weapons", "weapons", sentence, SPECIALIZED_WEAPON_PROFICIENCIES, countFrom(match[2])));
      continue;
    }

    match = sentence.match(/\b(\d+|one|a|single)\s+(?:common|basic)(?:\s+weapon)?(?:\s+groups?|\s+proficiency)?\s+or\s+(?:one\s+)?(?:common\s+or\s+)?specialized/i)
      ?? sentence.match(/\b(\d+|one|a|single)\s+common\s+or\s+specialized/i);
    if (match) {
      add(choice(
        "common-or-specialized-weapons", "weapons", sentence,
        [...COMMON_WEAPON_PROFICIENCIES, ...SPECIALIZED_WEAPON_PROFICIENCIES], countFrom(match[1])
      ));
      continue;
    }

    // "1 basic melee weapon", "a common ranged weapon group and a common melee
    // weapon group", "1 smithing weapon": each is its own pick.
    const kinds = [...sentence.matchAll(
      /\b(\d+|one|a|single)\s+(?:common\s+(ranged|melee)|basic(?:\s+(ranged|melee))?|(smithing))\s+weapons?\b(?!\s+proficiency)/gi
    )];
    if (kinds.length && !/of your cho(?:ice|osing)/i.test(sentence)) {
      for (const [, count, common, basic, smithing] of kinds) {
        const reach = (common ?? basic ?? (smithing ? "melee" : "")).toLowerCase();
        const options = reach === "ranged" ? COMMON_RANGED
          : reach === "melee"
            ? COMMON_WEAPON_PROFICIENCIES.filter((name) => name === "Thrown Weapons" || !COMMON_RANGED.includes(name))
            : COMMON_WEAPON_PROFICIENCIES;
        add(choice("common-weapons", "weapons", sentence, options, countFrom(count)));
      }
      continue;
    }

    match = sentence.match(/proficiency in ((?:[a-z' -]+, )+[a-z' -]+ or [a-z' -]+)\.?$/i);
    if (match) {
      const listed = explicitWeaponList(match[1]);
      if (listed.every((name) => CANONICAL[proficiencyKey(name)])) {
        add(choice("listed-weapons", "weapons", sentence, listed));
        continue;
      }
    }

    match = sentence.match(/\b(\d+|one|a|single)\s+(?:other\s+)?common(?:\s+weapon)?(?:\s+groups?)?/i);
    if (match) {
      const options = /channeling weapons/i.test(text)
        ? [...COMMON_WEAPON_PROFICIENCIES, "Wands", "Staves"]
        : COMMON_WEAPON_PROFICIENCIES;
      add(choice("common-weapons", "weapons", sentence, options, countFrom(match[1])));
      continue;
    }

    match = sentence.match(/one of the following weapon groups:\s*(.+)$/i);
    if (match) {
      add(choice("listed-weapons", "weapons", sentence, explicitWeaponList(match[1])));
      continue;
    }

    match = sentence.match(/either\s+(.+?)\s+or\s+(.+?)(?:\.|$)/i)
      ?? sentence.match(/choice between\s+(.+?)\s+or\s+(.+?)(?:\.|$)/i);
    if (match) {
      add(choice("listed-options", "weapons", sentence, explicitWeaponList(`${match[1]} or ${match[2]}`)));
      continue;
    }

    if (/proficiency in Heavy Armor or Greatshields/i.test(sentence)) {
      add(choice("heavy-armor-or-greatshield", "armor", sentence, ["Heavy Armor", "Greatshields"]));
      continue;
    }

    if (/\b(?:\d+|one|a|single)\s+armor category of your cho(?:ice|osing)/i.test(sentence)) {
      const options = /shield or greatshield/i.test(wording)
        ? ARMOR_PROFICIENCIES
        : ARMOR_PROFICIENCIES.slice(0, 3);
      add(choice("armor-choice", "armor", wording, options));
      continue;
    }

    if (/\b(?:\d+|one|a|single)\s+armor\s+or\s+(?:in\s+)?the shield/i.test(sentence)) {
      add(choice("armor-or-shield", "armor", sentence, ["Light Armor", "Medium Armor", "Heavy Armor", "Shields"]));
      continue;
    }

    if (/another weapon of your choice|weapon proficiency of your choice|smithing melee weapon of your choice|carpentry weapon of your choice/i.test(sentence)) {
      add(choice(
        "weapon-choice", "weapons", sentence,
        [...COMMON_WEAPON_PROFICIENCIES, ...SPECIALIZED_WEAPON_PROFICIENCIES, ...OTHER_WEAPON_PROFICIENCIES]
      ));
    }
  }
  return choices;
}

/** Parse permanent fixed grants and retain choice text for the player. */
export function parseProficiencyGrants(value) {
  const text = plainText(value);
  const grant = emptyGrant();
  if (!text) return grant;
  grant.choices.push(...parseProficiencyChoices(text));

  const add = (kind, name) => {
    const canonical = canonicalProficiency(name, kind);
    if (!grant[canonical.kind].some((entry) => proficiencyKey(entry) === canonical.key)) {
      grant[canonical.kind].push(canonical.name);
    }
    if (canonical.name === UNARMED_PROFICIENCY) add("weapons", "Gauntlets");
  };

  if (/\b(?:speak|read|write)\b/i.test(text)) {
    for (const language of LANGUAGES) {
      if (new RegExp(`\\b${language}\\b`, "i").test(text)) add("languages", language);
    }
  }

  const sentences = text.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    if (!/\bgain\b[^.!?]*\bproficien|\bwielding proficiency\b|weapon in which you are proficient/i.test(sentence)) continue;
    // "Considered proficient" is normally conditional on one attack or form,
    // not a permanent character proficiency.
    if (/considered proficient/i.test(sentence) && !/\bgain\b/i.test(sentence)) continue;

    // "You can use a Smith's Hammer as a crafting tool. You may also use it as a
    // Bludgeoning weapon in which you are proficient": the hammer, not the group.
    if (/\buse it as an? [^.]*weapon in which you are proficient/i.test(sentence)) {
      const tool = text.match(/\buse an? ([a-z'’ ]+?) as an? crafting tool/i);
      if (tool) add("weapons", tool[1]);
      continue;
    }

    const choiceMatch = sentence.match(/\b(?:one of|one common|a single common|single common|a common|\d+ common|\d+ basic|\d+ smithing|\d+ armor|of your cho(?:ice|osing)|either|choice between|one basic|one smithing|one carpentry)\b/i);
    let fixedPart = choiceMatch ? sentence.slice(0, choiceMatch.index) : sentence;
    if (/\bproficien(?:cy|t)\b[^.!?]*\bor\b/i.test(fixedPart)) {
      fixedPart = "";
    }
    // Armour named after a weapon pick ("1 common melee weapon, light armor and
    // shields") is given outright, not part of the pick.
    if (choiceMatch && !/\bor\b|\barmor category\b|\d+ armor/i.test(sentence)) {
      const after = sentence.slice(choiceMatch.index);
      for (const term of ["light armor", "medium armor", "heavy armor", "greatshields", "shields"]) {
        if (new RegExp(`\\b${term}\\b`, "i").test(after)) fixedPart += ` ${term},`;
      }
    }
    // "the Sickle and can use it as a farming tool and One-Handed axe"
    fixedPart = fixedPart.replace(/\band can use it as\b.*$/i, "");
    // "light and medium armor"
    fixedPart = fixedPart.replace(/\b(light|medium)\s+and\s+(medium|heavy)\s+armor\b/gi, "$1 armor, $2 armor");

    const lowered = fixedPart.toLowerCase();
    for (const term of FIXED_TERMS) {
      const pattern = new RegExp(`(?:^|[^a-z])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z])`, "i");
      if (pattern.test(lowered)) add(term.includes("armor") || term.includes("shield") ? "armor" : "weapons", term);
    }
    if (/smith['’]s hammer[^.!?]*\bproficient/i.test(sentence)) add("weapons", "Smith's Hammer");
  }

  return grant;
}

export function dedupeProficiencies(values, kind) {
  const seen = new Set();
  const result = [];
  for (const value of values ?? []) {
    const canonical = canonicalProficiency(value, kind);
    if (!canonical.name || seen.has(canonical.key)) continue;
    seen.add(canonical.key);
    result.push(canonical.name);
  }
  return result;
}

/** Trainings that let the player pick, read from the breakthrough's own text. */
const TRAINING_CHOICES = Object.freeze({
  // "a weapon group. You may not select Speciality Weapons with this."
  "breakthrough--weapon-training": choice(
    "common-weapons", "weapons", "a weapon group", COMMON_WEAPON_PROFICIENCIES
  ),
  "breakthrough--speciality-weapon-training": choice(
    "specialized-weapons", "weapons", "a Speciality Weapon group",
    [...SPECIALIZED_WEAPON_PROFICIENCIES, ...OTHER_WEAPON_PROFICIENCIES]
  ),
  // "a language of your choice"
  "breakthrough--language-training": choice("language", "languages", "a language of your choice", [], 1, true)
});

/** Where one pick is saved in `system.proficiencyChoiceSelections`. */
function choiceId(source, rule, index = 0) {
  return `${proficiencyKey(source).replace(/[^a-z0-9]+/g, "-")}--${rule.key ?? `choice-${index + 1}`}`;
}

/** Build effective, deduplicated proficiencies with source attribution. */
export function collectActorProficiencies(actor) {
  const automatic = { weapons: new Map(), armor: new Map(), languages: new Map() };
  const sourceRows = [];
  const selections = actor.system.proficiencyChoiceSelections ?? {};
  const addSource = (name, text, stableSource, extraChoices = []) => {
    const grant = parseProficiencyGrants(text);
    grant.choices.push(...extraChoices);
    const entries = [];
    for (const kind of ["weapons", "armor", "languages"]) {
      for (const value of grant[kind]) {
        const canonical = canonicalProficiency(value, kind);
        const current = automatic[kind].get(canonical.key) ?? {
          name: canonical.name, kind, key: canonical.key, granted: true, sources: []
        };
        if (!current.sources.includes(name)) current.sources.push(name);
        automatic[kind].set(canonical.key, current);
        entries.push(canonical.name);
      }
    }
    const sourceChoices = grant.choices.map((rule, index) => {
      const id = choiceId(stableSource, rule, index);
      // One the rule doesn't offer (any more) is an open pick, not a made one.
      const offered = (value) => rule.allowCustom ||
        rule.options.some((option) => proficiencyKey(option) === canonicalProficiency(value, rule.kind).key);
      const selected = (Array.isArray(selections[id]) ? selections[id].slice(0, rule.count) : [])
        .map((value) => value && offered(value) ? value : "");
      for (const value of selected) {
        if (!value) continue;
        const canonical = canonicalProficiency(value, rule.kind);
        const current = automatic[canonical.kind].get(canonical.key) ?? {
          name: canonical.name, kind: canonical.kind, key: canonical.key, granted: true, sources: []
        };
        if (!current.sources.includes(name)) current.sources.push(name);
        automatic[canonical.kind].set(canonical.key, current);
      }
      const slots = Array.from({ length: rule.count }, (_, slotIndex) => ({
        index: slotIndex,
        value: selected[slotIndex] ?? "",
        options: rule.options.map((option) => ({
          value: option,
          label: option,
          selected: proficiencyKey(option) === proficiencyKey(selected[slotIndex])
        }))
      }));
      return {
        ...rule,
        id,
        slots,
        title: choiceTitle(rule),
        titleKey: choiceTitleKey(rule),
        complete: slots.every((slot) => Boolean(slot.value))
      };
    });
    if (entries.length || sourceChoices.length) {
      sourceRows.push({ name, entries: [...new Set(entries)], choices: sourceChoices });
    }
  };

  // Present on every sheet as a granted proficiency, so what the attack code
  // assumes and what the player reads are the same thing.
  for (const name of BASELINE_WEAPON_PROFICIENCIES) {
    const canonical = canonicalProficiency(name, "weapons");
    automatic.weapons.set(canonical.key, {
      name: canonical.name, kind: "weapons", key: canonical.key, granted: true, sources: []
    });
  }

  for (const item of actor.items ?? []) {
    if (item.type === "race") {
      // A Demon who took the clan's skill points gets no weapon.
      const granted = tookClanSkills(item.system)
        ? String(item.system.grantedProficiencies).replace(/You also gain proficiency in one common weapon or[^.]*\./i, "")
        : item.system.grantedProficiencies;
      addSource(item.name, granted, item.system.stableId || item.id || item.name);
      const variant = item.system.variants?.find((entry) => entry.key === item.system.selectedVariant);
      if (variant?.description) addSource(
        `${item.name} — ${variant.name}`,
        variant.description,
        `${item.system.stableId || item.id || item.name}--${variant.key}`
      );
      continue;
    }
    if (item.type === "breakthrough") {
      // Keyed by the copy, so a training taken twice has two separate picks.
      const training = TRAINING_CHOICES[item.system.stableId];
      const house = mixedHouse(item, actor.items);
      if (house) addSource(`${item.name} — ${house.name}`, house.description, item.id || item.name);
      if (training) {
        // "You must select a different weapon group each time."
        const taken = new Set([...actor.items].filter((other) => other.id !== item.id &&
          other.type === "breakthrough" && other.system.stableId === item.system.stableId)
          .flatMap((other) => selections[choiceId(other.id || other.name, training)] ?? [])
          .map((value) => proficiencyKey(value)));
        const own = (selections[choiceId(item.id || item.name, training)] ?? []).map((value) => proficiencyKey(value));
        addSource(item.name, "", item.id || item.name, [{
          ...training,
          options: training.options.filter((option) =>
            own.includes(proficiencyKey(option)) || !taken.has(proficiencyKey(option)))
        }]);
      }
      else if (/^breakthrough--.*-training$/.test(item.system.stableId ?? "")) {
        addSource(item.name, item.system.description, item.id || item.name);
      }
      continue;
    }
    // Armorsmith's Heart: "You also gain proficiency in Heavy Armor or Greatshields."
    if (item.type === "class" && item.system.abilitiesUnlocked >= 5 && /proficien/i.test(item.system.heart ?? "")) {
      addSource(item.name, item.system.heart, `${item.system.stableId || item.id || item.name}--heart`);
    }
    if (item.type !== "ability") continue;
    const source = item.getFlag?.("lyrian-chronicles", "featureSource");
    if (!source || !["race", "class"].includes(source.kind)) continue;
    const description = item.system.description ?? "";
    const benefits = item.system.benefits ?? "";
    const text = plainText(description) === plainText(benefits) ? description : `${description} ${benefits}`;
    addSource(
      `${source.sourceName} — ${item.name}`,
      text,
      item.system.stableId || source.stableId || item.id || item.name
    );
  }

  const groups = {};
  for (const kind of ["weapons", "armor", "languages"]) {
    const rows = [...automatic[kind].values()];
    const effective = new Set(rows.map((entry) => entry.key));
    for (const value of dedupeProficiencies(actor.system.proficiencies?.[kind] ?? [], kind)) {
      const canonical = canonicalProficiency(value, kind);
      if (effective.has(canonical.key)) continue;
      effective.add(canonical.key);
      rows.push({ ...canonical, kind, granted: false, sources: [] });
    }
    groups[kind] = rows;
  }

  // Somebody who has it already can't pick it again, so the list says so.
  for (const choice of sourceRows.flatMap((source) => source.choices)) {
    const owned = new Set((groups[choice.kind] ?? []).map((entry) => entry.key));
    for (const option of choice.slots.flatMap((slot) => slot.options)) {
      option.taken = !option.selected && owned.has(proficiencyKey(option.value));
    }
  }

  return { groups, sources: sourceRows };
}
