/**
 * What a monster's traits change about conditions, attacks and damage, by the
 * trait's rulebook ID.
 */
const TRAITS = Object.freeze({
  // "You are immune to Burning."
  "monster-ability--fire-type-ii": { immune: ["burning"] },
  "monster-ability--water-type-ii": { immune: ["soaked"] },
  // "Immune to Knockbacks and cannot be knocked prone."
  "monster-ability--steady-stance": { immune: ["prone"] },
  // "Immune to Daze and non-magical Stun effects."
  "monster-ability--thicc-skull": { immune: ["dazed"] },
  // "Immune to any status effects that would cause you to lose AP or otherwise
  // prevent you from acting."
  "monster-ability--superboss-resistance": { immune: ["dazed", "stunned", "shaken", "weakened", "petrified"] },
  // "Immune to all mind-affecting effects."
  "monster-ability--mindless": { mind: true },
  // "Your attacks deal fire damage."
  "monster-ability--creature-of-fire": { damageType: "fire" },
  "monster-ability--sub-zero-body": { damageType: "frost" },
  // "You land a critical hit when you roll 18 or higher."
  "monster-ability--keen-ii": { crit: 18 }
});
/** Traits that change how much damage gets through, which the table works out. */
const DAMAGE = /(?:half|double|50% more|less)\s+(?:from|damage)|half damage|double damage|damage reduction|\bDR\b|bonus true damage/i;

const traitsOf = (actor) => Array.from(actor?.items ?? []).filter((item) => item.type === "monsterAbility");
const rulesOf = (item) => TRAITS[item.system?.stableId] ?? null;
const plain = (html) => String(html ?? "").replace(/<[^>]*>|&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** Whether an ability is Mind Affecting. A monster's keywords are in its text. */
function mindAffecting(source) {
  return /mind[- ]affecting/i.test(`${source?.system?.rawKeywords ?? ""} ${Array.from(source?.system?.keywords ?? []).join(" ")} ${plain(source?.system?.description)}`);
}

/** The trait that makes somebody immune to a condition, by name, or "". */
export function immunity(actor, condition, source = null) {
  return traitsOf(actor).find((item) => rulesOf(item)?.immune?.includes(condition)
    || (rulesOf(item)?.mind && source && mindAffecting(source)))?.name ?? "";
}

/** The type of a monster's own attacks: what the GM picked, or what its trait says. */
export function naturalDamageType(actor) {
  const picked = actor?.system?.universalDamageType || "physical";
  if (picked !== "physical") return picked;
  return traitsOf(actor).map(rulesOf).find((rules) => rules?.damageType)?.damageType ?? "physical";
}

/** The roll its attacks crit on. */
export function naturalCrit(actor) {
  return Math.min(20, ...traitsOf(actor).map((item) => rulesOf(item)?.crit ?? 20));
}

/** Traits to remember when it is hit, for the attack's card. */
export function damageTraits(actor) {
  return traitsOf(actor).filter((item) => item.system.timing === "passive" && DAMAGE.test(plain(item.system.description)))
    .map((item) => ({ name: item.name, text: plain(item.system.description) }));
}
