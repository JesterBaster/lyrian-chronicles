import { LYRIAN } from "../config.mjs";
import { EXPERTISE_CHOICE } from "./breakthrough-effects.mjs";

/**
 * The passive increases of class levels 3, 5 and 7.
 *
 * Rulebook: "The second, fourth and sixth abilities are instead passive
 * increases to your stats or skills." A class prints them as its skills, heart
 * and soul lines. The player picks each one on the class; a pick is saved as
 * `system.choices.<key>` and counts while the class is at that level. Nothing
 * is applied before it is picked, because characters made before these were
 * worked out have the increase typed into their stats already.
 */
export const PASSIVE_LEVELS = Object.freeze({ skills: 3, heart: 5, soul: 7 });

const CRAFT_SKILLS = Object.freeze({
  blacksmithing: ["artisan", "blacksmith"],
  alchemy: ["artisan", "alchemist"],
  farming: ["artisan", "farmer"],
  carpentry: ["artisan", "carpenter"],
  armorsmithing: ["artisan", "armorsmith"],
  artificing: ["artisan", "artificer"],
  mining: ["gathering", "mining"],
  woodcutting: ["gathering", "woodcutting"],
  botany: ["gathering", "botany"],
  hunting: ["gathering", "hunting"],
  fishing: ["gathering", "fishing"]
});

function plain(text) {
  return String(text ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

const wordsOf = (key) => key.replace(/([A-Z])/g, " $1").toLowerCase();
const names = (text, word) => new RegExp(`\\b${word.replace(" ", "\\s+")}\\b`, "i").test(text);

function skillGroups(text) {
  const groups = [];
  // "+5 skill points in Alchemy. You also gain 5 skill points to spend in ..."
  for (const part of plain(text).split(/(?=You also gain)/i)) {
    const match = part.match(/gain \+?(\d+) skill points?\s*([^.]*)/i);
    if (!match) continue;
    const list = match[2];
    const any = /\bany non[- ]crafting\b/i.test(list);
    const main = Object.entries(LYRIAN.skills)
      .filter(([key]) => any || names(list, wordsOf(key)))
      .map(([key, def]) => [`skills.${key}`, def.label]);
    const craft = any ? [] : Object.entries(CRAFT_SKILLS).filter(([word]) => names(list, word))
      .map(([, [group, key]]) => [`${group}.${key}`,
        group === "artisan" ? LYRIAN.artisanSkills[key] : LYRIAN.gatheringSkills[key]]);
    const options = [...main, ...craft];
    if (!options.length) continue;
    if (main.length) options.push([EXPERTISE_CHOICE, "LYRIAN.Breakthrough.ExpertiseOption"]);
    groups.push({ count: Math.min(10, Number(match[1])), options });
  }
  return groups;
}

function statOptions(text, table) {
  const line = plain(text).split(".")[0];
  if (!/\+1/.test(line)) return [];
  return Object.entries(table).filter(([key]) => names(line, key));
}

/** The picks one class offers, each from the level that grants it. */
export function classPassives(system = {}) {
  const passives = skillGroups(system.skills).map((group, index) => ({
    key: `skills${index}`, level: PASSIVE_LEVELS.skills, label: "LYRIAN.Breakthrough.ChooseSkill", ...group
  }));
  const heart = statOptions(system.heart, LYRIAN.subStats).map(([key, label]) => [`subStats.${key}`, label]);
  if (heart.length) {
    passives.push({ key: "heart", level: PASSIVE_LEVELS.heart, label: "LYRIAN.Breakthrough.ChooseSub", count: 1, options: heart });
  }
  const soul = statOptions(system.soul, LYRIAN.mainStats).map(([key, label]) => [`stats.${key}`, label]);
  if (soul.length) {
    passives.push({ key: "soul", level: PASSIVE_LEVELS.soul, label: "LYRIAN.Breakthrough.ChooseMain", count: 1, options: soul });
  }
  return passives;
}

function chosen(item, passive) {
  const saved = item.system?.choices?.[passive.key];
  const values = Array.isArray(saved) ? saved : [];
  return Array.from({ length: passive.count }, (_, index) => String(values[index] ?? ""));
}

function active(item) {
  if (item?.type !== "class") return [];
  return classPassives(item.system).filter((passive) => passive.level <= (Number(item.system.abilitiesUnlocked) || 1));
}

/** Everything picked, as `{stats: {power: 1}, subStats: {}, skills: {}, artisan: {}, gathering: {}}`. */
export function classPassiveBonuses(items = []) {
  const out = { stats: {}, subStats: {}, skills: {}, artisan: {}, gathering: {} };
  for (const item of items ?? []) {
    for (const passive of active(item)) {
      const allowed = new Set(passive.options.map(([value]) => value));
      for (const value of chosen(item, passive)) {
        if (!allowed.has(value) || value === EXPERTISE_CHOICE) continue;
        const [group, key] = value.split(".");
        out[group][key] = (out[group][key] ?? 0) + 1;
      }
    }
  }
  return out;
}

/** The pickers to show on a class, grouped by the level that grants them. */
export function classPassiveRows(item) {
  return active(item).map((passive) => {
    const values = chosen(item, passive);
    return {
      key: passive.key,
      level: passive.level,
      complete: values.every(Boolean),
      slots: values.map((value, index) => ({
        key: passive.key,
        index,
        count: passive.count,
        label: passive.label,
        value,
        options: passive.options.map(([option, label]) => ({ value: option, label, selected: option === value }))
      }))
    };
  });
}

/** What reaching a level gives, in the class's own words, or "". */
export function classLevelText(system = {}, level = 1) {
  const key = Object.keys(PASSIVE_LEVELS).find((name) => PASSIVE_LEVELS[name] === level);
  return key ? plain(system[key]) : "";
}
