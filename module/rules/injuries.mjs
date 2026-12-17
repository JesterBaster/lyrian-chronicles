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
