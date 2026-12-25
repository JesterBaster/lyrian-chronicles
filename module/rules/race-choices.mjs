import { LYRIAN } from "../config.mjs";
import { ELEMENTAL_MASTERIES } from "./breakthrough-effects.mjs";

/**
 * Picks a race asks for beyond its stats and house, saved on the Race item as
 * `system.choices.<key>`, the same shape breakthroughs and classes use.
 */
const RYUJIN_ELEMENTS = Object.freeze(["fire", "water", "frost", "wind", "lightning", "earth"]);
/** "+5 skill points in a skill relating to your demon clan": one skill. */
const CLAN_SKILL_POINTS = 5;
const CELESTIAL_DRAGON = "breakthrough--celestial-dragon-ryujin";

function traitsOf(system = {}) {
  return [...(system.relationships?.abilities ?? []), ...(system.relationships?.traits ?? [])];
}

function definitions(system = {}, items = []) {
  const out = [];
  // "You also gain proficiency in one common weapon or +5 skill points in a
  // skill relating to your demon clan."
  if (system.stableId === "primary-race--demon") {
    out.push({
      key: "clanPerk", label: "LYRIAN.Race.ClanPerk", count: 1, initial: "weapon",
      options: [["weapon", "LYRIAN.Race.ClanWeapon"], ["skills", "LYRIAN.Race.ClanSkills"]]
    });
    if (system.choices?.clanPerk?.[0] === "skills") {
      out.push({
        key: "clanSkill", label: "LYRIAN.Race.ClanSkill", count: 1,
        options: Object.entries(LYRIAN.skills).map(([key, def]) => [key, def.label])
      });
    }
  }
  // "one of Elemental Mastery of your choice"; Celestial Dragon: "may be Holy
  // or Dark as well".
  if (traitsOf(system).includes("ability--ryujin-s-mastery")) {
    const celestial = [...items].some((item) =>
      item.type === "breakthrough" && item.system?.stableId === CELESTIAL_DRAGON);
    out.push({
      key: "element", label: "LYRIAN.Breakthrough.ChooseElement", count: 1,
      options: [...RYUJIN_ELEMENTS, ...(celestial ? ["holy", "dark"] : [])]
        .map((key) => [key, ELEMENTAL_MASTERIES[key].name])
    });
  }
  return out;
}

function chosen(system, { key, count, initial = "", options }) {
  const saved = Array.isArray(system.choices?.[key]) ? system.choices[key] : [];
  const allowed = new Set(options.map(([value]) => value));
  return Array.from({ length: count }, (_, index) => allowed.has(saved[index]) ? saved[index] : initial);
}

/** The pickers one race shows. */
export function raceChoiceSlots(system = {}, items = []) {
  return definitions(system, items).flatMap((rule) => chosen(system, rule).map((value, index) => ({
    key: rule.key, index, count: rule.count, label: rule.label, value,
    options: rule.options.map(([option, label]) => ({ value: option, label, selected: option === value }))
  })));
}

/** Whether a Demon took the skill points instead of the weapon. */
export function tookClanSkills(system = {}) {
  return system.stableId === "primary-race--demon" && system.choices?.clanPerk?.[0] === "skills";
}

/** Skill points picked on the character's races, by skill. */
export function raceChoiceSkills(items = []) {
  const out = {};
  for (const item of items) {
    if (item.type !== "race") continue;
    const rule = definitions(item.system).find(({ key }) => key === "clanSkill");
    for (const value of rule ? chosen(item.system, rule) : []) if (value) out[value] = (out[value] ?? 0) + CLAN_SKILL_POINTS;
  }
  return out;
}

/** Elements picked on the character's races. */
export function raceChoiceElements(items = []) {
  return [...items].filter((item) => item.type === "race").flatMap((item) => {
    const rule = definitions(item.system, items).find(({ key }) => key === "element");
    return rule ? chosen(item.system, rule).filter(Boolean) : [];
  });
}
