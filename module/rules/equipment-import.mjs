import { collectActorProficiencies, coversProficiency, isWeaponKind } from "./proficiencies.mjs";

const WEAPON_GROUPS = Object.freeze([
  // "Both swords are treated as Light Swords."
  [/polaris pair/i, "lightSword"],
  [/\bcannon\b/i, "cannon"],
  [/\bchainsaw\b/i, "chainsaw"],
  // "Exists in Musket, Pistol, Shotgun and Sniper Rifle variants": the first,
  // until the weapon's group is changed to the one that was built.
  [/refractor gun/i, "musket"],
  [/saboteur thread dagger/i, "threadDagger"],
  [/set of missiles/i, "missiles"],
  [/smith['’]s hammer/i, "smithHammer"],
  [/giant scissors/i, "scissors"],
  [/heavy blade/i, "heavyBlade"],
  [/light sword/i, "lightSword"],
  [/small weapons?/i, "small"],
  [/bludgeoning weapon/i, "bludgeoning"],
  [/dueling weapon/i, "dueling"],
  [/sniper rifle/i, "sniper"],
  [/shepherd['’]s sling|\bsling\b/i, "sling"],
  [/power gauntlets?|\bgauntlets?\b/i, "gauntlet"],
  [/twinblade/i, "twinblade"],
  [/longsword/i, "longsword"],
  [/crossbow/i, "crossbow"],
  [/shotgun/i, "shotgun"],
  [/pickaxe/i, "pickaxe"],
  [/polearm/i, "polearm"],
  [/katana/i, "katana"],
  [/pistol|stun gun/i, "pistol"],
  // Melee, with no group of its own: the one whose property changes no numbers.
  [/shock stick/i, "small"],
  [/musket/i, "musket"],
  [/scythe/i, "scythe"],
  [/\bstaff\b/i, "staff"],
  [/\bwand\b/i, "wand"],
  [/\blance\b/i, "lance"],
  [/\bwhip\b/i, "whip"],
  [/\bsickle\b/i, "sickle"],
  [/\bhori\b/i, "hori"],
  [/\bbow\b/i, "bow"],
  [/\baxe\b/i, "axe"],
  [/\bthrown\b/i, "thrown"]
]);

const WEAPON_PROFICIENCIES = Object.freeze({
  small: "Small Weapons",
  polearm: "Polearm",
  lightSword: "Light Swords",
  longsword: "Longsword",
  dueling: "Dueling Weapons",
  axe: "Axe",
  bludgeoning: "Bludgeoning Weapons",
  katana: "Katana",
  heavyBlade: "Heavy Blades",
  twinblade: "Twinblade",
  thrown: "Thrown Weapons",
  missiles: "Set of Missiles",
  bow: "Bow",
  crossbow: "Crossbow",
  musket: "Musket",
  sling: "Sling",
  pistol: "Pistol",
  shotgun: "Shotgun",
  sniper: "Sniper Rifle",
  threadDagger: "Saboteur Thread Daggers",
  lance: "Lance",
  whip: "Whip",
  gauntlet: "Gauntlets",
  wand: "Wands",
  staff: "Staves",
  scythe: "Scythe",
  scissors: "Giant Scissors",
  pickaxe: "Pickaxe",
  hori: "Hori",
  sickle: "Sickle",
  smithHammer: "Smith's Hammer",
  cannon: "Cannons",
  chainsaw: "Artifice Chainsaws",
  unarmed: "Unarmed"
});

const ARMOR_PROFICIENCIES = Object.freeze({
  light: "Light Armor",
  medium: "Medium Armor",
  heavy: "Heavy Armor",
  shield: "Shields",
  greatshield: "Greatshields"
});

function numberFrom(value) {
  const match = String(value ?? "").replaceAll(",", "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function commonSystem(system) {
  return {
    description: system.description ?? "",
    source: system.source ?? "",
    sourceUrl: system.sourceUrl ?? "",
    sourceHash: system.sourceHash ?? "",
    rulebookVersion: system.rulebookVersion ?? "",
    stableId: system.stableId ?? "",
    relationships: system.relationships ?? {}
  };
}

function flagsWithReference(data) {
  const flags = structuredClone(data.flags ?? {});
  flags["lyrian-chronicles"] ??= {};
  flags["lyrian-chronicles"].officialEquipment = {
    sourceItemId: data._id ?? "",
    // The stock name, which Item-specific Mods are listed against. A crafted
    // "Bob's Bow" is still a Bow (Two-Handed) when it comes to fitting Recurve.
    sourceName: data.name ?? "",
    category: data.system?.category ?? "",
    subType: data.system?.subType ?? "",
    cost: data.system?.cost ?? "",
    burden: data.system?.burden ?? "",
    // What it costs to use ("1 AP", "0 AP, 2 Mana"). Gear has no field for it.
    activationCost: data.system?.activationCost ?? ""
  };
  return flags;
}

function hasProficiency(values, expected) {
  if (!expected) return true;
  return coversProficiency(values, expected);
}

/**
 * The proficiency a weapon or armour item needs, or null when it needs none
 * (clothing) or none is listed for it (improvised weapons).
 */
const SHARED_WEAPONS = Object.freeze({
  // "A long stick that can easily be used by anyone proficient in any melee weapon."
  "shock stick": { name: "Any melee weapon", melee: true },
  // "used by anyone proficient in Muskets, Pistols, Shotguns or Sniper Rifles"
  "stun gun": { name: "Musket / Pistol / Shotgun / Sniper Rifle", any: ["Musket", "Pistol", "Shotgun", "Sniper Rifle"] }
});

export function requiredProficiency(item) {
  const official = item?.getFlag?.("lyrian-chronicles", "officialEquipment")
    ?? item?.flags?.["lyrian-chronicles"]?.officialEquipment;
  const shared = item?.type === "weapon" ? SHARED_WEAPONS[String(official?.sourceName ?? "").toLowerCase()] : null;
  if (shared) return { kind: "weapons", ...shared };

  const name = item?.type === "weapon" ? WEAPON_PROFICIENCIES[item.system?.group]
    : item?.type === "armor" ? ARMOR_PROFICIENCIES[item.system?.category]
      : null;
  return name ? { kind: item.type === "weapon" ? "weapons" : "armor", name } : null;
}

/**
 * Mark a character's weapons and armour proficient from the proficiencies the
 * character has right now. The item's own Proficient box can only add to that,
 * so learning a proficiency, or losing it, shows on the gear straight away.
 *
 * This is derived data, set again on every prepare. It is read from the saved
 * box each time, never from an earlier result.
 */
export function applyOwnedProficiencies(actor) {
  // Battlemaster: "You are considered proficient with every melee weapon you
  // wield (This does not count as being proficient for class requirements)."
  const allMelee = Array.from(actor?.items ?? []).some((item) => item.type === "class" &&
    item.system.relationships?.key_ability === "key-ability--arms-mastery");
  let groups = null;
  for (const item of actor?.items ?? []) {
    if (item.type !== "weapon" && item.type !== "armor") continue;
    const saved = item._source?.system?.proficient ?? item.system.proficient;
    item.system.proficientByCharacter = false;
    item.system.proficient = saved !== false;
    const needed = requiredProficiency(item);
    if (!needed) continue;
    groups ??= collectActorProficiencies(actor).groups;
    const owned = groups[needed.kind].map((entry) => entry.name);
    // Everyone's baseline Unarmed is not a melee weapon they trained with.
    const trained = groups[needed.kind].filter((entry) => !entry.granted || entry.sources.length).map((entry) => entry.name);
    const shared = needed.any?.some((name) => hasProficiency(owned, name))
      || (needed.melee && trained.some((name) => isWeaponKind(name, { melee: true })));
    if (!shared && !hasProficiency(owned, needed.name) && !(allMelee && needed.kind === "weapons" &&
      (needed.melee || isWeaponKind(needed.name, { melee: true })))) continue;
    item.system.proficientByCharacter = true;
    item.system.proficient = true;
  }
}

function weaponGroup(name) {
  return WEAPON_GROUPS.find(([pattern]) => pattern.test(name))?.[1] ?? "improvised";
}

function armorCategory(name) {
  if (/^armor \(clothing\)$/i.test(name)) return "clothing";
  if (/^armor \(light\)$/i.test(name)) return "light";
  if (/^armor \(medium\)$/i.test(name)) return "medium";
  if (/^armor \(heavy\)$/i.test(name)) return "heavy";
  if (/^shield \(great\)$/i.test(name)) return "greatshield";
  if (/^shield$/i.test(name)) return "shield";
  return null;
}

/** Musket (Two-Handed) in the rulebook. */
const MUSKET = Object.freeze({ burden: 2, cost: 1000 });

/** Groups with no one-handed version, for entries whose name doesn't say. */
const TWO_HANDED_ONLY = new Set(["cannon", "chainsaw", "musket"]);

/** True when an official reference entry represents an equippable weapon. */
export function isOfficialWeapon(data) {
  const { subType = "", category = "" } = data?.system ?? {};
  // A silencer or a scope goes on a weapon; it isn't one.
  if (/attachment/i.test(subType)) return false;
  // The relics are weapons too, whatever their sub type says.
  return /weapon/i.test(subType) || /^(?:Divine Arms|Astra Relic)$/i.test(category);
}

/**
 * Convert a generic official compendium entry into the sheet's automated type.
 * Unknown and consumable entries become Gear so they remain lossless and usable.
 */
export function convertOfficialEquipment(data, proficiencies = {}) {
  if (data?.type !== "equipment") return null;
  const system = data.system ?? {};
  const base = {
    name: data.name,
    img: data.img,
    flags: flagsWithReference(data)
  };
  // "Original Weapon + 1000": built from a gun, a musket until its group says
  // otherwise, so it weighs and costs what the musket does as well.
  const original = /original weapon/i.test(`${system.burden} ${system.cost}`);
  const burden = original ? MUSKET.burden : numberFrom(system.burden);
  const value = numberFrom(system.cost) + (original ? MUSKET.cost : 0);
  const armor = armorCategory(data.name ?? "");

  if (armor) {
    return {
      ...base,
      type: "armor",
      system: {
        ...commonSystem(system),
        category: armor,
        equipped: Boolean(system.equipped),
        proficient: Boolean(proficiencies.assumeProficient)
          || armor === "clothing"
          || hasProficiency(proficiencies.armor ?? [], ARMOR_PROFICIENCIES[armor]),
        guardBonus: 0,
        blockBonus: 0,
        burden,
        value,
        modification: ""
      }
    };
  }

  if (isOfficialWeapon(data)) {
    const group = weaponGroup(data.name ?? "");
    return {
      ...base,
      type: "weapon",
      system: {
        ...commonSystem(system),
        group,
        hands: /two-handed/i.test(data.name ?? "") || TWO_HANDED_ONLY.has(group) ? "two" : "one",
        // "Attacks with this weapon deal Arcane damage."
        damageType: /refractor gun/i.test(data.name ?? "") ? "arcane"
          : /^(?:shock stick|stun gun)$/i.test(data.name ?? "") ? "lightning" : "physical",
        equipped: Boolean(system.equipped),
        proficient: Boolean(proficiencies.assumeProficient)
          || hasProficiency(proficiencies.weapons ?? [], WEAPON_PROFICIENCIES[group]),
        offHand: false,
        accuracyBonus: 0,
        damageBonus: 0,
        critThreshold: 20,
        rangeOverride: 0,
        burden,
        value,
        enchantment: "",
        poison: { name: "", hitsRemaining: 0 }
      }
    };
  }

  return {
    ...base,
    type: "gear",
    system: {
      ...commonSystem(system),
      quantity: numberFrom(system.quantity) || 1,
      burden,
      value,
      combatItem: burden > 0,
      isKit: /\bkit\b/i.test(system.subType ?? "") || /treated as a kit for burden/i.test(system.description ?? ""),
      materialType: /Crafting|Material|Mod/i.test(`${system.category} ${system.subType}`)
        ? system.craftingType || system.subType || ""
        : "",
      units: /\bunits\b/i.test(system.unitCost ?? "") ? numberFrom(system.unitCost) : 0
    }
  };
}
