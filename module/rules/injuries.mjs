import { LYRIAN } from "../config.mjs";

/** The stats an injury can lower, in the order they are listed. */
export const INJURY_STATS = ["ap", "rp", "speed", "evasion", "accuracy"];

/** The table entry for an injury, by its key. */
export function injuryEntry(key) {
  return Object.values(LYRIAN.injuryTable).find((entry) => entry.key === key) ?? null;
}

/**
 * What a character's injuries take off their stats, from the injury table.
 *
 * The table always listed them (Head: 1 less AP, Leg: 10 less movement and so
 * on) but nothing read it, so an injury was only a name on the sheet. A
 * suppressed injury is carried but not suffered: the rules let you suffer only
 * one of the injuries you took from being downed.
 * @param {Iterable<object>} items
 * @returns {{ap:number, rp:number, speed:number, evasion:number, accuracy:number}}
 */
export function injuryPenalties(items = []) {
  const totals = Object.fromEntries(INJURY_STATS.map((key) => [key, 0]));
  for (const item of items ?? []) {
    if (item?.type !== "injury" || item.system?.suppressed) continue;
    const changes = injuryEntry(item.system?.injuryKey)?.changes ?? {};
    for (const [key, value] of Object.entries(changes)) {
      if (key in totals) totals[key] += Number(value) || 0;
    }
  }
  return totals;
}

/** The changes one injury makes, as [{key, value}] for display. */
export function injuryChangeList(key) {
  const changes = injuryEntry(key)?.changes ?? {};
  return INJURY_STATS
    .filter((stat) => changes[stat])
    .map((stat) => ({ key: stat, value: changes[stat] }));
}

/** Whether the character suffers an injury (carried and not suppressed). */
export function hasActiveInjury(items = [], key = "") {
  for (const item of items ?? []) {
    if (item?.type === "injury" && !item.system?.suppressed && item.system?.injuryKey === key) return true;
  }
  return false;
}

/**
 * Which hands a weapon is held in, for the broken-hand injuries: "Your main
 * hand becomes broken. You immediately drop whatever you are holding in your
 * main hand after taking an action with the object you are wielding." A
 * two-handed weapon is held in both.
 * @returns {{main:boolean, off:boolean}}
 */
export function weaponHands(weapon, equipment = {}) {
  const id = weapon?.id;
  const twoHanded = weapon?.system?.hands === "two";
  const main = Boolean(id && (equipment?.mainHand?.id === id));
  const off = Boolean(id && (equipment?.offHand?.id === id));
  return { main: main || (twoHanded && off), off: off || (twoHanded && main) };
}

/** The broken hand that makes a character drop this weapon, or "". */
export function injuredHandDrop(weapon, equipment = {}, items = []) {
  const hands = weaponHands(weapon, equipment);
  if (hands.main && hasActiveInjury(items, "mainHand")) return "mainHand";
  if (hands.off && hasActiveInjury(items, "offHand")) return "offHand";
  return "";
}
