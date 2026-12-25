import { classPassiveBonuses } from "./class-passives.mjs";
import { ELEMENTAL_MASTERIES } from "./breakthrough-effects.mjs";
import { raceChoiceElements } from "./race-choices.mjs";

const MASTERY = /^ability--elemental-mastery-([a-z]+)$/;
/** Traits that teach an element among other things. */
const TRAIT_ELEMENTS = Object.freeze({ "ability--chilling-cold": "frost" });

function elementOf(stableId) {
  return TRAIT_ELEMENTS[stableId] ?? String(stableId ?? "").match(MASTERY)?.[1] ?? "";
}

/**
 * Every element a character has mastered, from what they own: a race's trait or
 * pick, a breakthrough's pick, a class's key ability, or the ability itself.
 */
export function masteredElements(items = []) {
  const list = [...items];
  const out = new Set([...raceChoiceElements(list), ...classPassiveBonuses(list).elements]);
  for (const item of list) {
    if (item.type === "ability") out.add(elementOf(item.system.stableId));
    if (item.type === "race") {
      const { abilities = [], traits = [] } = item.system.relationships ?? {};
      for (const id of [...abilities, ...traits]) out.add(elementOf(id));
    }
    if (item.type === "breakthrough") {
      for (const value of item.system.choices?.element ?? []) if (ELEMENTAL_MASTERIES[value]) out.add(value);
    }
  }
  out.delete("");
  return [...out];
}

/** Their names, for the sheet. "Arcane" is not one an element pick offers. */
export function elementNames(keys = []) {
  return keys.map((key) => ELEMENTAL_MASTERIES[key]?.name ?? key.charAt(0).toUpperCase() + key.slice(1));
}
