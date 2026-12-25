import { LYRIAN } from "../config.mjs";

/**
 * What an owned breakthrough does to the character.
 *
 * Everything here is derived from the Breakthrough items on the sheet, so
 * buying one applies it and removing one takes it away again. Only permanent,
 * unconditional benefits are listed; the rest stay as text for the table.
 *
 * `choices` are picks the player makes per copy, saved on that copy as
 * `system.choices.<key>` (an array of `count` values). A pick not made yet
 * grants nothing.
 */
const MAIN = { key: "mainStat", label: "LYRIAN.Breakthrough.ChooseMain", count: 1 };
const SUB = { key: "subStat", label: "LYRIAN.Breakthrough.ChooseSub", count: 1 };
const SKILL = { key: "skill", label: "LYRIAN.Breakthrough.ChooseSkill", count: 1 };
const HOUSE = { key: "house", label: "LYRIAN.Breakthrough.ChooseHouse", count: 1 };
const ELEMENT = { key: "element", label: "LYRIAN.Breakthrough.ChooseElement", count: 1 };

export const BREAKTHROUGH_EFFECTS = Object.freeze({
  // "You gain a +1 bonus to Focus, Power, Agility or Toughness."
  "breakthrough--primary-stat-training": { choices: [MAIN] },
  // "+1 bonus to Fitness, Cunning, Reason, Awareness or Presence."
  "breakthrough--secondary-stat-training": { choices: [SUB] },
  // "+1 to any primary stat, +1 to any secondary stat and 5 skill points."
  "breakthrough--universal-training": { choices: [MAIN, SUB, { ...SKILL, count: 5 }] },
  // "a single skill point or two expertise points"
  "breakthrough--skill-training": { choices: [{ ...SKILL, expertise: true }] },
  // "You gain Elemental Mastery in an element of your choice."
  "breakthrough--elemental-affinity": { choices: [ELEMENT] },
  // "You choose another house to gain the benefit of."
  "breakthrough--mixed-house-demon": { choices: [HOUSE] },
  "breakthrough--wide-circuits-i": { mana: 1 },
  "breakthrough--wide-circuits-ii": { mana: 1 },
  "breakthrough--wide-circuits-iii": { mana: 1 },
  "breakthrough--wide-circuits-iv": { mana: 1 },
  // "Pact Cost: 1 Maximum Mana."
  "breakthrough--summon-contract-pipoltr-the-gardener": { mana: -1 },
  "breakthrough--on-the-draw": { initiative: 1 },
  "breakthrough--fast-movement-centaur": { speed: 5 },
  "breakthrough--organized-inventory": { burdenLimit: 1 },
  "breakthrough--organized-inventory-ii": { burdenLimit: 1 },
  "breakthrough--organized-inventory-iii": { burdenLimit: 1 },
  // "You may reduce the Burden cost of a single kit in your inventory by 2."
  "breakthrough--kit-expert": { kitBurden: 2 },
  // "You lose your extra arms racial ability. In exchange, you become Large
  // size and your max burden is increased by 2."
  "breakthrough--arachne-spiderfolk": { size: "large", burdenLimit: 2, losesAbility: "ability--extra-arms" },
  "breakthrough--large-specimen-nio-bullfolk-or-bearfolk": { size: "large" },
  "breakthrough--small-specimen-cowfolk": { size: "small" }
});

/** The Elemental Mastery abilities the rulebook data has, by element. */
export const ELEMENTAL_MASTERIES = Object.freeze({
  fire: { name: "Fire", documentId: "2d4fac11462aff85" },
  frost: { name: "Frost", documentId: "6c53b014be7029c6" },
  lightning: { name: "Lightning", documentId: "b492e3400016698d" },
  wind: { name: "Wind", documentId: "8a7fdedb73c3a3dd" },
  holy: { name: "Holy", documentId: "c1e1327b25878108" },
  dark: { name: "Dark", documentId: "db3a1cfcaac54ee6" },
  // The rulebook has these two only inside class abilities, not as an ability
  // of their own, so they are counted (rules/elements.mjs) but add no item.
  water: { name: "Water" },
  earth: { name: "Earth" }
});

/** Skill Training's other option; the player adds the two points by hand. */
export const EXPERTISE_CHOICE = "expertise";

export function breakthroughEffect(item) {
  return item?.type === "breakthrough" ? BREAKTHROUGH_EFFECTS[item.system?.stableId] ?? null : null;
}

function chosen(item, choice) {
  const saved = item.system?.choices?.[choice.key];
  const values = Array.isArray(saved) ? saved : [];
  return Array.from({ length: choice.count }, (_, index) => String(values[index] ?? ""));
}

/** Every bonus the character's breakthroughs add up to. */
export function breakthroughBonuses(items = []) {
  const out = {
    main: {}, sub: {}, skills: {}, mana: 0, initiative: 0, speed: 0, burdenLimit: 0, kitBurden: 0, size: ""
  };
  const buckets = {
    mainStat: [out.main, LYRIAN.mainStats], subStat: [out.sub, LYRIAN.subStats], skill: [out.skills, LYRIAN.skills]
  };
  for (const item of items ?? []) {
    const effect = breakthroughEffect(item);
    if (!effect) continue;
    for (const key of ["mana", "initiative", "speed", "burdenLimit", "kitBurden"]) out[key] += effect[key] ?? 0;
    if (effect.size) out.size = effect.size;
    for (const choice of effect.choices ?? []) {
      const [bucket, table] = buckets[choice.key] ?? [];
      if (!bucket) continue;
      for (const value of chosen(item, choice)) {
        if (Object.hasOwn(table, value)) bucket[value] = (bucket[value] ?? 0) + 1;
      }
    }
  }
  return out;
}

/** Racial abilities the character gave up for a breakthrough. */
export function abilitiesLostToBreakthroughs(items = []) {
  return new Set([...items ?? []].map((item) => breakthroughEffect(item)?.losesAbility).filter(Boolean));
}

/** The houses a Demon could take besides their own. */
function otherHouses(items = []) {
  return [...items].filter((item) => item.type === "race").flatMap((race) =>
    (race.system.variants ?? []).filter((variant) => variant.key !== race.system.selectedVariant && variant.key !== "none")
      .map((variant) => ({ ...variant, links: race.system.relationships?._links ?? [] })));
}

/** The house a Mixed House breakthrough picked, with its race's links. */
export function mixedHouse(item, items = []) {
  const key = item?.type === "breakthrough" && breakthroughEffect(item)?.choices?.includes(HOUSE)
    ? chosen(item, HOUSE)[0] : "";
  return key ? otherHouses(items).find((variant) => variant.key === key) ?? null : null;
}

/** Abilities one breakthrough teaches: its own link, or the element or house chosen. */
export function breakthroughAbilityGrants(item, items = []) {
  if (item?.type !== "breakthrough") return [];
  const relationships = item.system?.relationships ?? {};
  const grants = [];
  const linked = relationships._links?.find((link) => link.stableId === relationships.granted_ability);
  if (linked?.uuid) grants.push({ stableId: linked.stableId, uuid: linked.uuid });
  const house = mixedHouse(item, items);
  const houseLink = house?.links.find((link) => link.stableId === house.abilityStableId);
  if (houseLink?.uuid) grants.push({ stableId: houseLink.stableId, uuid: houseLink.uuid });
  for (const choice of breakthroughEffect(item)?.choices ?? []) {
    if (choice.key !== "element") continue;
    for (const value of chosen(item, choice)) {
      const mastery = Object.hasOwn(ELEMENTAL_MASTERIES, value) ? ELEMENTAL_MASTERIES[value] : null;
      if (mastery?.documentId) {
        grants.push({
          stableId: `ability--elemental-mastery-${value}`,
          uuid: `Compendium.lyrian-chronicles.player-abilities.Item.${mastery.documentId}`
        });
      }
    }
  }
  return grants;
}

/** Whether a character still holds abilities of houses they don't belong to. */
export function hasStrayHouseAbilities(items = []) {
  const list = [...items];
  return list.filter((item) => item.type === "race").some((race) => {
    const strays = new Set((race.system.variants ?? [])
      .filter((variant) => variant.key !== race.system.selectedVariant).map((variant) => variant.abilityStableId));
    return list.some((item) => {
      const source = item.type === "ability" ? item.getFlag?.("lyrian-chronicles", "featureSource") : null;
      return source?.sourceItemId === race.id && strays.has(source.stableId);
    });
  });
}

/** Whether a breakthrough's ability is not on the character yet. */
export function missingBreakthroughAbilities(items = []) {
  const list = [...items];
  const known = new Set(list.filter((item) => item.type === "ability").map((item) => item.system.stableId));
  return list.some((item) => breakthroughAbilityGrants(item, list).some((grant) => !known.has(grant.stableId)));
}

/**
 * The pickers to show for one breakthrough, with option labels as keys.
 * An element another copy already took is left out: "choosing a different
 * element each time".
 */
export function breakthroughChoiceSlots(item, items = []) {
  const effect = breakthroughEffect(item);
  if (!effect?.choices) return [];
  const taken = new Set([...items].filter((other) => other.id !== item.id)
    .flatMap((other) => other.type === "breakthrough" ? other.system?.choices?.element ?? [] : [])
    .filter(Boolean));
  const optionsFor = (choice) => {
    if (choice.key === "mainStat") return Object.entries(LYRIAN.mainStats);
    if (choice.key === "subStat") return Object.entries(LYRIAN.subStats);
    if (choice.key === "house") return otherHouses(items).map(({ key, name }) => [key, name]);
    if (choice.key === "element") {
      return Object.entries(ELEMENTAL_MASTERIES).filter(([key]) => !taken.has(key)).map(([key, { name }]) => [key, name]);
    }
    const skills = Object.entries(LYRIAN.skills).map(([key, def]) => [key, def.label]);
    return choice.expertise ? [...skills, [EXPERTISE_CHOICE, "LYRIAN.Breakthrough.ExpertiseOption"]] : skills;
  };
  return effect.choices.flatMap((choice) => chosen(item, choice).map((value, index) => ({
    key: choice.key,
    index,
    count: choice.count,
    label: choice.label,
    value,
    options: optionsFor(choice).map(([key, label]) => ({ value: key, label, selected: key === value }))
  })));
}

/** Whether a breakthrough still waits for the player to pick something. */
export function breakthroughNeedsChoice(item) {
  return (breakthroughEffect(item)?.choices ?? []).some((choice) => chosen(item, choice).some((value) => !value));
}
