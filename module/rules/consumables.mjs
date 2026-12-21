const SYSTEM_ID = "lyrian-chronicles";

/** The official record a dropped item keeps of its compendium entry. */
function officialOf(item) {
  return item?.getFlag?.(SYSTEM_ID, "officialEquipment")
    ?? item?.flags?.[SYSTEM_ID]?.officialEquipment
    ?? null;
}

/**
 * Whether an owned item is something you use up: the rulebook's alchemy
 * consumables (potions, elixirs, flasks, poisons), each listing what it costs
 * to use ("1 AP", "0 AP, 2 Mana").
 */
export function isConsumable(item) {
  if (item?.type !== "gear") return false;
  const official = officialOf(item);
  return /alchemy/i.test(official?.category ?? "")
    || /\b(?:potion|elixir|flask|poison|salve)\b/i.test(official?.subType ?? "");
}

/**
 * Read an activation cost: "1 AP", "0 AP, 2 Mana", "1 AP, 3 Mana".
 * A bare number is AP. Anything unreadable ("-", "") costs nothing.
 * @returns {{ap:number, mana:number}}
 */
export function parseActivationCost(text = "") {
  const value = String(text ?? "");
  const ap = value.match(/(\d+)\s*AP\b/i) ?? value.match(/^\s*(\d+)\s*$/);
  const mana = value.match(/(\d+)\s*Mana\b/i);
  return { ap: ap ? Number(ap[1]) : 0, mana: mana ? Number(mana[1]) : 0 };
}

/** The activation cost text an owned consumable carries, if any. */
export function activationCostOf(item) {
  return String(officialOf(item)?.activationCost ?? "");
}
