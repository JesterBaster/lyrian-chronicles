import { LYRIAN } from "../config.mjs";
import { applyArmorMods } from "./mod-effects.mjs";

export function armorValues(system = {}) {
  const category = LYRIAN.armorCategories[system.category] ?? LYRIAN.armorCategories.clothing;
  return {
    category,
    isShield: !!category.isShield,
    guard: (category.guard ?? 0) + (system.guardBonus ?? 0),
    blockValue: (category.block ?? 0) + (system.blockBonus ?? 0),
    evasion: category.evasion ?? 0,
    initiative: category.initiative ?? 0
  };
}

/**
 * What one worn armour adds, after its installed Mods (Frame penalty relief,
 * "no guard bonus" and the like) and then any non-proficiency penalty.
 */
export function equippedArmorContribution(system = {}, mods = []) {
  const values = applyArmorMods(armorValues(system), mods);
  const penalty = system.proficient === false
    ? LYRIAN.nonProficientArmorPenalty
    : { guard: 0, evasion: 0 };
  return {
    ...values,
    guard: values.guard + (penalty.guard ?? 0),
    evasion: values.evasion + (penalty.evasion ?? 0)
  };
}

/**
 * Select the one body-armour and one shield contribution that can apply.
 * Later equipped items remain visible as conflicts instead of disappearing.
 */
export function equippedArmorSlots(items = []) {
  const slots = { armor: null, shield: null, conflicts: [] };
  for (const item of items) {
    if (item?.type !== "armor" || !item.system?.equipped) continue;
    const slot = armorValues(item.system).isShield ? "shield" : "armor";
    if (!slots[slot]) {
      slots[slot] = item;
    } else {
      slots.conflicts.push({ slot, active: slots[slot], item });
    }
  }
  return slots;
}

/**
 * The burden an armour should carry after its category changes, or null to
 * leave it alone. Burden is its own field so a GM can set an odd one, but a
 * new armour starts at its first category's burden and switching Light to
 * Heavy left it counting 1 instead of 3. It follows the category only while
 * it still holds the old category's value, so a hand-set burden is kept, and
 * never when the same update sets burden itself.
 */
export function armorBurdenForCategoryChange(system = {}, changes = {}) {
  const next = changes.category;
  if (next === undefined || next === system.category) return null;
  if (changes.burden !== undefined) return null;
  const from = LYRIAN.armorCategories[system.category] ?? LYRIAN.armorCategories.clothing;
  const to = LYRIAN.armorCategories[next];
  if (!to) return null;
  if ((system.burden ?? from.burden) !== from.burden) return null;
  return to.burden ?? 0;
}
