import { LYRIAN } from "../config.mjs";

/**
 * What a character's race makes them, beyond its printed stat bonuses: the
 * size line of each race entry and the traits that are always on.
 *
 * Derived from the owned Race items, like their stat bonuses, so changing race
 * changes them. A size or speed typed on the Race item itself (homebrew) wins.
 */
const RACE_SIZES = Object.freeze({
  "ancestry--centaur": "large",
  "ancestry--lamiafolk": "large",
  "ancestry--pixie": "tiny",
  "ancestry--gnome": "small",
  "ancestry--mothfolk": "small",
  "ancestry--ratfolk": "small",
  "ancestry--willo-wisp": "small"
});

const RACIAL_TRAITS = Object.freeze({
  // "Your base movement speed is 25ft instead of 20ft."
  "ability--fast-runner": { speed: 25 },
  // "Your Toughness is reduced by 2 and your Agility is increased by 2."
  "ability--tiny-pixie": { main: { toughness: -2, agility: 2 } },
  // Nio: "+1 guard and +4 block, but also -2 evasion and dodge."
  "ability--stoneskin": { guard: 1, block: 4, evasion: -2 },
  // "Your max Burden is increased by 2."
  "ability--horse-body": { burdenLimit: 2 }
});

/** "You start with the Hydromancer class unlocked and at level 2." */
const STARTING_CLASS_TRAITS = Object.freeze({
  "ability--blue-soul": { stableId: "class--hydromancer", level: 2 },
  "ability--mining-expertise": { stableId: "class--miner", level: 1 },
  "ability--mercantile": { stableId: "class--merchant", level: 1 },
  "ability--lightning-weapon-expert": { stableId: "class--flash-star-blade-style", level: 1 }
});

function traitIds(system = {}) {
  const relationships = system.relationships ?? {};
  return new Set([...(relationships.abilities ?? []), ...(relationships.traits ?? [])]);
}

/** Primary first, so an ancestry's own line has the last word. */
function racesOf(items) {
  const races = [...items ?? []].filter((item) => item.type === "race");
  return [
    ...races.filter((item) => item.system.raceKind !== "ancestry"),
    ...races.filter((item) => item.system.raceKind === "ancestry")
  ];
}

export function racialTraits(items = []) {
  const out = { size: "", speed: 0, main: {}, burdenLimit: 0, guard: 0, block: 0, evasion: 0 };
  for (const race of racesOf(items)) {
    const { size, speed, stableId } = race.system;
    const own = size && size !== "medium" ? size : RACE_SIZES[stableId];
    if (own) out.size = own;
    if (Number(speed) && Number(speed) !== LYRIAN.baseSpeed) out.speed = Number(speed);
    for (const id of traitIds(race.system)) {
      const trait = RACIAL_TRAITS[id];
      if (!trait) continue;
      if (trait.speed) out.speed = Math.max(out.speed, trait.speed);
      for (const key of ["burdenLimit", "guard", "block", "evasion"]) out[key] += trait[key] ?? 0;
      for (const [key, value] of Object.entries(trait.main ?? {})) out.main[key] = (out.main[key] ?? 0) + value;
    }
  }
  return out;
}

/** The class a chosen house gives, read from its own line. */
export function houseStartingClass(variant = {}) {
  const match = String(variant?.description ?? "").match(/start with the ([\w' -]+?) class unlocked and at level (\d)/i);
  if (!match) return null;
  return { stableId: `class--${match[1].trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, level: Number(match[2]) };
}

/**
 * Classes a race starts with, already unlocked and at a level.
 * @param {{system: object, selectedVariant?: string}[]} races
 * @returns {{stableId: string, level: number}[]}
 */
export function startingClasses(races = []) {
  const found = new Map();
  const add = (entry) => {
    if (entry && !(found.get(entry.stableId)?.level >= entry.level)) found.set(entry.stableId, entry);
  };
  for (const race of races) {
    for (const id of traitIds(race.system)) add(STARTING_CLASS_TRAITS[id]);
    const key = race.selectedVariant ?? race.system.selectedVariant;
    add(houseStartingClass(race.system.variants?.find((variant) => variant.key === key)));
  }
  return [...found.values()];
}

/** "You may enter the Aetherie class without meeting its requirements and the cost for doing so is reduced by 100 exp." */
const CLASS_WAIVERS = Object.freeze({
  "ability--highly-sensitive-to-magic": { stableId: "class--aetherie", discount: 100 }
});

/** What a race waives for one class, or null. */
export function classWaiver(raceSystems = [], stableId = "") {
  return raceSystems.flatMap((system) => [...traitIds(system)]).map((id) => CLASS_WAIVERS[id])
    .find((waiver) => waiver?.stableId === stableId) ?? null;
}

/** The abilities a race itself teaches: its traits, and only the chosen house's. */
export function raceAbilityIds(system = {}, variantKey = system.selectedVariant) {
  const houses = houseAbilityIds(system);
  const chosen = system.variants?.find((variant) => variant.key === variantKey)?.abilityStableId;
  return [...traitIds(system)].filter((id) => /ability--/.test(id) && (!houses.has(id) || id === chosen));
}

/** Every house ability of a race; only the chosen house's is the character's. */
export function houseAbilityIds(system = {}) {
  return new Set((system.variants ?? []).map((variant) => variant.abilityStableId).filter(Boolean));
}
