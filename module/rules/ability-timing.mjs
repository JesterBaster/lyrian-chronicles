/**
 * When an official ability is used, where its printed cost alone doesn't say.
 * The compendium build and the 0.6.73 migration both read this.
 */

/** Always on, or a list of what a craft can do: there is nothing to use. */
const PASSIVE = new Set([
  "ability--amphibious", "ability--antennae", "ability--aquatic-fae", "ability--bear-shock",
  "ability--blue-soul", "ability--bulk-orders", "ability--chilling-cold", "ability--conduit",
  "ability--crimson-enmity", "ability--darkvision-passive", "ability--demonblood-regeneration", "ability--dense-frame",
  "ability--dimensional-armory-expansion", "ability--draconic-presence", "ability--eat-anything", "ability--elemental-mastery-dark",
  "ability--elemental-mastery-fire", "ability--elemental-mastery-frost", "ability--elemental-mastery-holy", "ability--elemental-mastery-lightning",
  "ability--elemental-mastery-wind", "ability--enduring-warmth", "ability--eternal-vigil", "ability--expertise-study-armorsmithing",
  "ability--expertise-study-artificing", "ability--expertise-study-blacksmithing", "ability--expertise-study-carpentry", "ability--fast-runner",
  "ability--feign-death", "ability--field-medic", "ability--forest-walker", "ability--freerunner",
  "ability--god-s-blessing", "ability--good-fortune", "ability--headless", "ability--hearthlight",
  "ability--heavy-trample", "ability--hibernate", "ability--hidden-wards", "ability--highly-sensitive-to-magic",
  "ability--hopping-zombie", "ability--horse-body", "ability--hover", "ability--hydromancer",
  "ability--instinct", "ability--last-rites", "ability--lightning-weapon-expert", "ability--loyalty",
  "ability--lucid-sleep", "ability--mana-eater", "ability--master-of-the-empty-sky", "ability--mercantile",
  "ability--mining-expertise", "ability--nightvision", "ability--overtime-again", "ability--own-mount",
  "ability--plaguebringer", "ability--plume-treading-art", "ability--prehensile-tail", "ability--preparedness",
  "ability--resistant-venom", "ability--rider-mount-as-one", "ability--ruminant-metabolism", "ability--ryujin-s-mastery",
  "ability--scent", "ability--scouting-ahead", "ability--scurry-away", "ability--solar-radiance",
  "ability--spider-climb", "ability--spirited-bravado", "ability--stoneskin", "ability--thermal-vision",
  "ability--thick-skull", "ability--tiny-pixie", "ability--tireless-undead", "ability--true-death",
  "ability--unerring-aim", "ability--until-my-voice-breaks", "ability--warm-together", "ability--weighing-the-heart",
  "ability--zhen-jiao", "ability--advanced-artificing", "ability--alchemeister-core-crafting", "ability--alchemist-core-crafting",
  "ability--armorsmith-basics", "ability--armorsmithing-expert", "ability--artificer-basics", "ability--blacksmith-core-crafting",
  "ability--carpenter-basics", "ability--culinary-basics", "ability--expert-farmer", "ability--farming-basics",
  "ability--forgemaster-core-crafting", "ability--timberwright-s-core-crafting", "ability--transmutation-basics", "ability--transmuter-tricks"
]);

/** Every key ability is a list of benefits, none of them used by itself. */
export function alwaysOn(stableId = "") {
  return stableId.startsWith("key-ability--") || PASSIVE.has(stableId);
}

/**
 * "0 RP, 1 Mana" and "X RP" are reactions as much as "1 RP" is: what counts is
 * that an RP cost is printed and no AP cost is.
 */
export function paidWithRp({ apCost, rpCost } = {}) {
  const printed = (value) => /^(?:-?\d+|X)/i.test(String(value ?? "").trim());
  return printed(rpCost) && !printed(apCost);
}

const plain = (html) => String(html ?? "").replace(/<[^>]*>|&nbsp;/g, " ").replace(/\s+/g, " ");

/**
 * What the timing of a copy made before 0.6.73 should be, or "" to leave it.
 * Only the "action" every one of them was given is corrected, so a timing
 * picked by hand stays, and so does an ability somebody gave an attack.
 */
export function correctedTiming(system = {}) {
  // None of the wrong ones had a cost filled in, so that was done by hand too.
  if (system.timing !== "action" || system.apCost > 0 || system.rpCost > 0) return "";
  if (alwaysOn(system.stableId)) return system.hasAttack || system.hasHealing ? "" : "passive";
  // Copies from before 0.6.50 wrote "X RP" as "-1 RP". A monster's cost is
  // only in its text.
  const text = plain(system.description);
  const printed = system.rawCost || (/^monster-/.test(system.stableId ?? "")
    ? `${text.match(/\bAP COST (?:\d+|X) AP/)?.[0] ?? ""} ${text.match(/\bRP COST (?:\d+|X) RP/)?.[0] ?? ""}` : "");
  return /(?:\d|\bX) RP\b/.test(printed) && !/(?:\d|\bX) AP\b/.test(printed) ? "reaction" : "";
}
