import { breakthroughNeedsChoice } from "./breakthrough-effects.mjs";
import { classPassiveRows } from "./class-passives.mjs";
import { collectActorProficiencies } from "./proficiencies.mjs";
import { raceChoiceSlots } from "./race-choices.mjs";

/**
 * What a character still has to pick, for the list shown when the wizard is
 * done.
 * @returns {{name: string, kind: "skills"|"stat"|"choice"|"proficiency", level?: number}[]}
 */
export function openChoices(actor) {
  const out = [];
  for (const item of actor?.items ?? []) {
    if (item.type === "race" && raceChoiceSlots(item.system, actor.items).some((slot) => !slot.value)) {
      out.push({ name: item.name, kind: "choice" });
    }
    if (item.type === "breakthrough" && breakthroughNeedsChoice(item)) out.push({ name: item.name, kind: "choice" });
    if (item.type !== "class") continue;
    for (const row of classPassiveRows(item)) {
      if (row.complete) continue;
      const kind = /^(?:key\d|skills\d|craft)/.test(row.key) ? "skills" : ["heart", "soul"].includes(row.key) ? "stat" : "choice";
      out.push({ name: item.name, kind, level: row.level });
    }
  }
  for (const source of collectActorProficiencies(actor).sources) {
    if (source.choices.some((choice) => !choice.complete)) out.push({ name: source.name, kind: "proficiency" });
  }
  return out;
}
