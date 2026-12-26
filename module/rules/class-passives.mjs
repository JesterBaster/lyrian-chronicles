import { LYRIAN } from "../config.mjs";
import { ELEMENTAL_MASTERIES, EXPERTISE_CHOICE } from "./breakthrough-effects.mjs";

/**
 * What a class gives besides its abilities.
 *
 * Rulebook: "The second, fourth and sixth abilities are instead passive
 * increases to your stats or skills." A class prints them as its skills, heart
 * and soul lines (levels 3, 5 and 7), and its key ability can hold more (level
 * 1, or on mastering it). What the player picks is saved on the class as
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
  culinary: ["artisan", "culinarian"],
  foraging: ["gathering", "foraging"],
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

/** The skills a line of rules text lets points go into, as picker options. */
function skillOptions(list) {
  const any = /\bany non[- ]crafting\b/i.test(list);
  // "any Reason, Awareness or Presence category skill"
  const category = /\bcategory skills?\b/i.test(list);
  const main = Object.entries(LYRIAN.skills)
    .filter(([key, def]) => any || names(list, category ? def.stat : wordsOf(key)))
    .map(([key, def]) => [`skills.${key}`, def.label]);
  const craft = any ? [] : Object.entries(CRAFT_SKILLS).filter(([word]) => names(list, word))
    .map(([, [group, key]]) => [`${group}.${key}`,
      group === "artisan" ? LYRIAN.artisanSkills[key] : LYRIAN.gatheringSkills[key]]);
  const options = [...main, ...craft];
  // "You can exchange any skill point for 2 expertise points." Gathering skills
  // "have no possible expertises".
  if (main.length || craft.some(([value]) => value.startsWith("artisan."))) options.push([EXPERTISE_CHOICE, "LYRIAN.Breakthrough.ExpertiseOption"]);
  return options;
}

/** Each pool of skill points a line gives, with what it can be spent on. */
export function skillGroups(text) {
  const groups = [];
  // "+5 skill points in Alchemy. You also gain 5 skill points to spend in ...",
  // "+5 skill points in Roguecraft and +5 skill points to spend in ..."
  for (const part of plain(text).split(/(?=You also gain)|\band (?=\+?\d+ skill points)/i)) {
    // Also "+5 to Deception, ...", "+5 skill in Stealth", "5 points in one of".
    const match = part.match(/\+?(\d+)(?: skill(?: points?)?\b| points? in one of\b| (?=to\b))\s*([^.]*)/i);
    if (!match) continue;
    const options = skillOptions(match[2]);
    if (options.length) groups.push({ count: Math.min(10, Number(match[1])), options });
  }
  return groups;
}

const ANY = Object.keys(ELEMENTAL_MASTERIES);

/**
 * What key abilities give at class level 1, by the ability's stable ID. The
 * proficiencies in them are read from the ability itself.
 *
 * `skills` are pools of points the player spends; `mastery` an element picked
 * on mastering the class; the rest is always on.
 */
export const KEY_ABILITIES = Object.freeze({
  "key-ability--acolyte-s-journey": { skills: ["+5 skill points in the Religion skill"], mastery: ANY },
  "key-ability--cultivator-s-journey": { skills: ["+5 skill points to spend in Appraise, Athletics, Deception, Perception, Insight, Medicine, Intimidation, Stealth or Common Knowledge"] },
  "key-ability--idol-s-journey": { skills: ["+5 skill points in Art"] },
  "key-ability--mage-s-journey": { skills: ["+5 skill points in the Magic skill"], elements: ["arcane"] },
  "key-ability--maid-training": { skills: ["5 skill points to spend in Athletics, Stealth, Roguecraft, Medicine, Common Knowledge, Linguistics, Appraise, History, Perception, Insight, Survival or Intimidation"] },
  "key-ability--manifestor-s-journey": { skills: ["+5 skill points to spend in Athletics, Perception, History, Magic, Intimidation or Common Knowledge"] },
  "key-ability--martial-artist-s-journey": { skills: ["+5 skill points to spend in Athletics, Perception, Insight, Medicine, Intimidation or a relevant Expert Knowledge skill (By DM approval)"] },
  "key-ability--medic-s-journey": { skills: ["+5 skill points to spend in Medicine"] },
  "key-ability--mime-s-journey": { skills: ["+5 skill points to spend in Art"] },
  "key-ability--mounted-basics": { skills: ["5 skill points in Riding"] },
  "key-ability--peddler-of-wares": { skills: ["+5 skill points in Riding"], burden: 1 },
  "key-ability--pierrot-s-journey": { skills: ["+5 skill points to spend in Art"] },
  "key-ability--ranger-s-journey": { skills: ["5 points in one of the following: Appraise, Athletics, Stealth, Medicine, Perception, Survival, Animal Husbandry or Common Knowledge"] },
  "key-ability--rogue-s-journey": { skills: ["+5 skill points in Roguecraft and +5 skill points to spend in Athletics, Stealth, Deception, Perception, Insight, Negotiation, Intimidation or a relevant Expert Knowledge skill (By DM Approval)"] },
  "key-ability--sorcerer-s-journey": { skills: ["+5 skill points in Magic"], elements: ["arcane"], mastery: ANY },
  "key-ability--studied-healer": { skills: ["+5 skill points in the Religion skill"] },

  "key-ability--fighter-s-journey": { hp: 5 },
  "key-ability--expanded-circuits": { mana: 2 },
  "key-ability--angelic-presence": { subStats: { presence: 1 } },
  // "+1 Vampire Lord bonus to Presence"
  "key-ability--lord-s-dominion": { subStats: { presence: 1 } },
  "key-ability--gunslinger-s-agility": { initiative: 1 },
  // "+1 Burden that must be spent on an artifice"
  "key-ability--advanced-artificing": { artificeBurden: 1 },

  "key-ability--wind-master": { elements: ["wind"] },
  "key-ability--ice-cold": { elements: ["frost"] },
  "key-ability--soul-absorption": { elements: ["dark"] },
  "key-ability--stygian-comprehension": { elements: ["dark"] },
  "key-ability--superconductor": { elements: ["lightning"] },
  "key-ability--controlled-blaze": { elements: ["fire"] },
  "key-ability--tremorsense": { elements: ["earth"] },
  "key-ability--spore-symbiote": { elements: ["earth"] },
  "key-ability--mage-of-the-tides": { elements: ["water"] },
  "key-ability--benevolence": { elements: ["holy"] },
  "key-ability--sanctioned-healer": { elements: ["holy"] }
});

const keyAbility = (system) => KEY_ABILITIES[system?.relationships?.key_ability] ?? {};

/** "You gain 5 Transmuter points. Pick one of the crafting disciplines" */
function transmuterPoints(text) {
  return Number(plain(text).match(/\b(\d+) Transmuter points\b/i)?.[1]) || 0;
}

function statOptions(text, table) {
  const line = plain(text).split(".")[0];
  if (!/\+1/.test(line)) return [];
  return Object.entries(table).filter(([key]) => names(line, key));
}

/** The picks one class offers, each from the level that grants it. */
export function classPassives(system = {}) {
  const key = keyAbility(system);
  const passives = skillGroups((key.skills ?? []).join(". ")).map((group, index) => ({
    key: `key${index}`, level: 1, label: "LYRIAN.Breakthrough.ChooseSkill", ...group
  }));
  // Culinary and Foraging came later than the rest, so they are saved apart:
  // numbering them in would move the picks characters already made.
  const added = (group) => group.options.every(([value]) => ["artisan.culinarian", "gathering.foraging", EXPERTISE_CHOICE].includes(value));
  const groups = skillGroups(system.skills);
  const pool = (key, group) => ({ key, level: PASSIVE_LEVELS.skills, label: "LYRIAN.Breakthrough.ChooseSkill", ...group });
  passives.push(...groups.filter(added).map((group) => pool("craft", group)),
    ...groups.filter((group) => !added(group)).map((group, index) => pool(`skills${index}`, group)));
  if (transmuterPoints(system.skills)) {
    passives.push({
      key: "discipline", level: PASSIVE_LEVELS.skills, label: "LYRIAN.Class.ChooseDiscipline", count: 1,
      options: Object.entries(LYRIAN.artisanSkills).map(([skill, label]) => [`transmuter.${skill}`, label])
    });
  }
  const heart = statOptions(system.heart, LYRIAN.subStats).map(([key, label]) => [`subStats.${key}`, label]);
  if (heart.length) {
    passives.push({ key: "heart", level: PASSIVE_LEVELS.heart, label: "LYRIAN.Breakthrough.ChooseSub", count: 1, options: heart });
  }
  const soul = statOptions(system.soul, LYRIAN.mainStats).map(([key, label]) => [`stats.${key}`, label]);
  if (soul.length) {
    passives.push({ key: "soul", level: PASSIVE_LEVELS.soul, label: "LYRIAN.Breakthrough.ChooseMain", count: 1, options: soul });
  }
  if (key.mastery) {
    passives.push({
      key: "element", level: LYRIAN.progression.maxClassLevel, label: "LYRIAN.Breakthrough.ChooseElement", count: 1,
      options: key.mastery.map((element) => [`elements.${element}`, ELEMENTAL_MASTERIES[element].name])
    });
  }
  return passives;
}

function chosen(item, passive) {
  const saved = item.system?.choices?.[passive.key];
  const values = Array.isArray(saved) ? saved : [];
  const allowed = new Set(passive.options.map(([value]) => value));
  return Array.from({ length: passive.count }, (_, index) => allowed.has(values[index]) ? values[index] : "");
}

function active(item) {
  if (item?.type !== "class") return [];
  return classPassives(item.system).filter((passive) => passive.level <= (Number(item.system.abilitiesUnlocked) || 1));
}

/**
 * Everything the classes add up to: the picks, `{stats: {power: 1}, subStats,
 * skills, artisan, gathering, transmuter}`, and what their key abilities give
 * by themselves.
 */
export function classPassiveBonuses(items = []) {
  const out = {
    stats: {}, subStats: {}, skills: {}, artisan: {}, gathering: {}, transmuter: {},
    hp: 0, mana: 0, burden: 0, artificeBurden: 0, initiative: 0, elements: []
  };
  const add = (group, key, value = 1) => { out[group][key] = (out[group][key] ?? 0) + value; };
  let original = 0;
  for (const item of items ?? []) {
    if (item?.type !== "class") continue;
    const key = keyAbility(item.system);
    for (const name of ["hp", "mana", "burden", "artificeBurden", "initiative"]) out[name] += key[name] ?? 0;
    for (const [stat, value] of Object.entries(key.subStats ?? {})) add("subStats", stat, value);
    out.elements.push(...key.elements ?? []);
    for (const passive of active(item)) {
      for (const value of chosen(item, passive)) {
        if (!value || value === EXPERTISE_CHOICE) continue;
        const [group, name] = value.split(".");
        if (group === "elements") out.elements.push(name);
        else add(group, name, group === "transmuter" ? transmuterPoints(item.system.skills) : 1);
      }
      // Alkahest: "you gain an additional 5 points in your original discipline"
      if (passive.key === "discipline") {
        original += Number(plain(item.system.skills).match(/additional (\d+) points in your original/i)?.[1]) || 0;
      }
    }
  }
  if (original) {
    const smallest = Object.entries(out.transmuter).sort(([, first], [, second]) => first - second)[0];
    if (smallest && Object.keys(out.transmuter).length > 1) add("transmuter", smallest[0], original);
  }
  return out;
}

/** A pool of points as rows of a name and a number, instead of a list per point. */
function pickedPool({ options, count }, values) {
  const left = count - values.filter(Boolean).length;
  const picked = [...new Set(values.filter(Boolean))].map((value) => ({
    value,
    label: options.find(([option]) => option === value)?.[1] ?? value,
    points: values.filter((entry) => entry === value).length
  }));
  return {
    left, picked,
    more: left ? options.filter(([value]) => !values.includes(value)).map(([value, label]) => ({ value, label })) : []
  };
}

/** A pool's saved points, without any the class doesn't offer (any more). */
export function poolPoints(item, key) {
  const passive = classPassives(item.system).find((entry) => entry.key === key);
  const offered = new Set((passive?.options ?? []).map(([value]) => value));
  return Array.from(item.system.choices?.[key] ?? []).filter((value) => offered.has(value));
}

/**
 * A pool after putting points into one skill or taking them out.
 * @param {string[]} saved   One entry per point spent.
 * @param {number} count     How many points the pool has.
 * @param {string} value     The skill.
 * @param {number} delta     Points to add; negative takes away. Never past either end.
 * @returns {string[]} Always `count` long, spent points first.
 */
export function withPoolPoints(saved, count, value, delta) {
  const values = Array.from(saved ?? []).filter(Boolean).slice(0, count);
  for (let added = 0; added < delta && values.length < count; added += 1) values.push(value);
  for (let taken = 0; taken < -delta && values.includes(value); taken += 1) values.splice(values.lastIndexOf(value), 1);
  return [...values, ...Array(count - values.length).fill("")];
}

/** The pickers to show on a class, grouped by the level that grants them. */
export function classPassiveRows(item) {
  return active(item).map((passive) => {
    const values = chosen(item, passive);
    return {
      key: passive.key,
      level: passive.level,
      count: passive.count,
      // A pool of points: what they went into, and what else they could.
      pool: passive.count > 1 ? pickedPool(passive, values) : null,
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
