/**
 * The manual bonus fields a sheet offers, for anything the system does not
 * work out itself: a Mod that needs a judgement call, a blessing, a GM ruling.
 *
 * Values are read from the actor's stored data, not its derived data. An
 * Active Effect adds to these same fields while the actor is prepared, so
 * showing the prepared value would write the effect back into the field the
 * next time the sheet saves, and it would count twice from then on.
 */
export const BONUS_FIELDS = Object.freeze([
  { path: "hp.maxBonus", label: "LYRIAN.Bonus.MaxHP" },
  { path: "mana.maxBonus", label: "LYRIAN.Bonus.MaxMana" },
  { path: "ap.bonus", label: "LYRIAN.Bonus.MaxAP" },
  { path: "rp.bonus", label: "LYRIAN.Bonus.MaxRP" },
  { path: "defences.guardBonus", label: "LYRIAN.Defence.Guard" },
  { path: "defences.blockBonus", label: "LYRIAN.Defence.Block" },
  { path: "defences.evasionBonus", label: "LYRIAN.Defence.Evasion" },
  { path: "defences.accuracyBonus", label: "LYRIAN.UI.Accuracy" },
  { path: "defences.potencyBonus", label: "LYRIAN.Defence.Potency" },
  { path: "defences.saveBonus", label: "LYRIAN.Defence.Save" },
  { path: "initiative.bonus", label: "LYRIAN.Defence.Initiative" },
  { path: "movement.bonus", label: "LYRIAN.Defence.Speed" }
]);

/**
 * One row per bonus field, ready for a template.
 * @param {object} source  The actor's stored system data.
 * @returns {{name: string, label: string, value: number}[]}
 */
export function bonusFieldRows(source = {}) {
  return BONUS_FIELDS.map(({ path, label }) => {
    const value = path.split(".").reduce((node, key) => node?.[key], source);
    return { name: `system.${path}`, label, value: Number(value) || 0 };
  });
}
