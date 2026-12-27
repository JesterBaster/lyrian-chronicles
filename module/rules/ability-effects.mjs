import { naturalCrit } from "./monster-traits.mjs";
import { collectWorshipBenefits } from "./worship.mjs";
import { LYRIAN } from "../config.mjs";
import { ABILITY_EFFECTS } from "./ability-effects-table.mjs";
import { MAX_ABILITY_ATTACKS, abilityAttackCount } from "./ability-attack.mjs";
import { printedAttack } from "./monster-attack.mjs";
import { isUnarmedProficient } from "./proficiencies.mjs";
import { universalAttackProfile } from "./universal-attack.mjs";

/**
 * What using an ability does, from the table of rulebook abilities.
 *
 * Read by ID when it is used rather than stored on the item, so abilities
 * characters already own work too. An attack or heal set up by hand on the item
 * wins, and `system.automate` switches the table off for one item.
 */
export function abilityEffect(item) {
  const system = item?.system ?? {};
  if (system.hasAttack || system.hasHealing || system.automate === false) return null;
  return rulebookEffect(item);
}

/** The table's entry, whether or not this copy uses it. */
export function rulebookEffect(item) {
  const id = item?.system?.stableId ?? "";
  return Object.hasOwn(ABILITY_EFFECTS, id) ? ABILITY_EFFECTS[id] : null;
}

const has = (item, keyword) => Array.from(item?.system?.keywords ?? [])
  .some((key) => String(key).replace(/[^a-z]/gi, "").toLowerCase() === keyword);

/**
 * The damage types an ability can deal in these hands. "If you have an element
 * mastered, you may change the damage to that element", and the Divine keyword:
 * "this ability's damage type becomes your chosen divine's damage type instead
 * of Holy".
 */
export function damageTypeOptions(item, effect, actor) {
  const { damageType = "weapon", mastered = false } = effect?.attack ?? {};
  const own = [damageType].flat();
  const types = mastered ? [...own, ...actor?.system?.elements ?? []] : own;
  return [...new Set(types.map((type) => divineType(item, actor, type)))]
    .filter((type) => type === "weapon" || LYRIAN.damageTypes[type]);
}

function divineType(item, actor, type) {
  if (type !== "holy" || !has(item, "divine")) return type;
  const { active, damageType } = collectWorshipBenefits(actor);
  const key = active ? String(damageType).toLowerCase() : "";
  return LYRIAN.damageTypes[key] ? key : type;
}

/** The type of the damage an ability deals without an attack. */
export const plainDamageType = (item, effect, actor) => divineType(item, actor, effect?.damage?.type);

/** "The first time each combat you use an ability with this keyword, the mana cost is reduced by 1." */
export function circuitReady(item, actor, inCombat) {
  return Boolean(inCombat && has(item, "circuit") && !actor?.system?.encounter?.circuitUsed);
}

/** Whether what it does to others only helps them, so nobody has to defend. */
export function isHelpful(effect) {
  if (!effect || effect.attack || effect.damage || effect.save || !hasTargetPart(effect)) return false;
  if (effect.helpful) return true;
  return (effect.effects ?? []).filter((entry) => entry.who === "target").every((entry) =>
    (!entry.condition || HELPFUL.has(entry.condition)) && !entry.caps
    && Object.values(entry.changes ?? {}).every((change) => !String(change).trim().startsWith("-")));
}
const HELPFUL = new Set(["regrowth", "immovable", "hiding"]);

const whole = (value, max) => Math.min(max, Math.max(0, Math.floor(Number(value) || 0)));

/** How far Haste and the like can lift a pool over its maximum. */
const MOST_OVER = 6;

/** The choices made on one use, with anything impossible taken out. */
export function normalizeUse(effect, use = {}, actor = null, item = null) {
  const attack = effect?.attack;
  const types = attack?.types ?? [];
  const damageTypes = damageTypeOptions(item, effect, actor);
  // X and the extras are paid for, so never more than somebody can have.
  const purse = Object.fromEntries(["ap", "rp", "mana"].map((key) => {
    const { max = 0, uncapped = 0, value = 0, temp = 0 } = actor?.system?.[key] ?? {};
    // What the card says was paid counts too: Haste can lift AP for a moment.
    return [key, actor ? Math.max(max, uncapped, value, whole(use?.paid?.[key], Math.max(max, uncapped) + MOST_OVER)) + temp : Infinity];
  }));
  const pools = Math.min(effect?.maxX ?? Infinity, purse.ap + purse.rp + purse.mana);
  return {
    type: types.includes(use?.type) ? use.type : types[0] ?? "",
    damageType: damageTypes.includes(use?.damageType) ? use.damageType : damageTypes[0],
    weapon: String(use?.weapon ?? ""),
    x: whole(use?.x, pools),
    pay: effect?.pay?.[use?.pay] ? Number(use.pay) : 0,
    // Once each, unless it may be bought again.
    options: Array.from(use?.options ?? []).map(Number)
      .filter((index) => Number.isInteger(index) && effect?.options?.[index])
      .filter((index, place, all) => {
        const before = all.slice(0, place).filter((other) => other === index).length;
        if (before >= repeats(effect.options[index])) return false;
        const cost = Object.entries(effect.options[index].cost ?? {}).filter(([, amount]) => amount > 0);
        if (cost.some(([pool, amount]) => amount > purse[pool])) return false;
        for (const [pool, amount] of cost) purse[pool] -= amount;
        return true;
      })
  };
}

const chosen = (effect, use) => (use.options ?? []).map((index) => effect.options[index]);
/** How often a paid extra may be bought in one use. */
export const repeats = (option) => (option?.repeat ? option.max ?? 20 : 1);
const plus = (...parts) => parts.filter((part) => part !== undefined && part !== null && part !== "" && part !== 0 && part !== "0")
  .map((part, index) => (index ? `(${part})` : String(part))).join(" + ");

/** What the paid extras add to a formula. */
export function withOptions(effect, use, formula, key) {
  return plus(formula, ...chosen(effect, use).map((option) => option[key]));
}

/** What the chosen attack type sets the cost to: "Light (0 AP), Heavy (1 AP)". */
export function typeCost(effect, type) {
  const attack = effect?.attack;
  if (attack?.costs) return attack.costs[type] ?? {};
  return attack?.costByType && LYRIAN.attackTypes[type] ? { ap: LYRIAN.attackTypes[type].ap } : {};
}

/** What one use costs, by pool, before the X the player adds. */
export function abilityCost(item, effect, use, { circuit = false } = {}) {
  const { apCost = 0, rpCost = 0, manaCost = 0 } = item.system;
  const cost = { ap: apCost, rp: rpCost, mana: manaCost };
  Object.assign(cost, typeCost(effect, use.type));
  // "You can use either AP or RP for the cost of this ability."
  if (effect?.pay) {
    Object.assign(cost, { ap: 0, rp: 0 });
    for (const [pool, amount] of Object.entries(effect.pay[use.pay ?? 0])) cost[pool] += amount;
  }
  for (const option of effect ? chosen(effect, use) : []) {
    for (const pool of Object.keys(cost)) cost[pool] += Number(option.cost?.[pool]) || 0;
  }
  if (circuit) cost.mana -= 1;
  return Object.fromEntries(Object.entries(cost).map(([pool, amount]) => [pool, Math.max(0, amount)]));
}

/** How many strikes, before the formula in it is worked out. */
export function strikeCount(total) {
  return Math.min(MAX_ABILITY_ATTACKS, abilityAttackCount(total));
}

/**
 * The held weapons a strike can be made with. Gauntlets "count as unarmed
 * attacks for the purposes of Unarmed Strike"; a bite or a pistol's butt has
 * none.
 */
export function abilityWeapons(effect, actor) {
  const held = Array.from(actor.system.equipment?.weapons ?? []);
  if (effect?.attack?.with === "weapon") return held;
  if (effect?.attack?.with !== "unarmed" || effect.attack.natural) return [];
  return held.filter((weapon) => ["gauntlet", "unarmed"].includes(weapon.system?.group));
}

/**
 * One strike of an automated ability: its accuracy, damage and crit range.
 *
 * Both the roll and the check of a card's damage come here, so they can't
 * disagree about what the ability may do.
 */
export function abilityStrike({ item, actor, weapon = null, use = {} }) {
  const effect = abilityEffect(item);
  const spec = effect?.attack;
  const profile = LYRIAN.attackTypes[use.type];
  if (!spec || !profile) return null;
  const system = actor.system;
  const power = Number(system.stats?.power?.total) || 0;
  const precise = profile.accuracy === "doubleFocus";
  const accuracy = Number(precise ? system.accuracy?.precise : system.accuracy?.standard) || 0;
  const held = spec.with === "spell" ? null : weapon;
  const strike = {
    type: use.type, profile, weapon: held, critThreshold: 20, weaponGroup: null, ranged: null, accuracy, formula: "",
    keywords: new Set([...item.system.keywords ?? [], ...spec.keywords ?? []]),
    maximize: Boolean(spec.maximize), crit: Boolean(spec.crit), pinpoint: false
  };
  const printed = actor.type === "character" ? null : printedAttack(system, use.type);
  const damageBonus = Number(system.boost?.damage) || 0;
  const without = new Set(spec.without ?? []);
  for (const key of without) strike.keywords.delete(key);
  strike.pinpoint = !without.has("pinpoint") && Boolean(profile.pinpoint || strike.keywords.has("pinpoint"));

  if (held) {
    const { formula, flat } = held.system.getDamageFormula(spec.damageAs ?? use.type, power, { basic: false });
    strike.formula = plus(formula, flat);
    strike.accuracy += held.system.getAccuracyBonus?.(use.type, { basic: false }) ?? 0;
    strike.critThreshold = held.system.effectiveCrit ?? 20;
    strike.weaponGroup = held.system.group ?? null;
    strike.ranged = Boolean(held.system.isRanged);
  } else if (printed) {
    strike.formula = printed.damageFormula;
    strike.critThreshold = naturalCrit(actor);
  }
  else if (spec.with === "spell" || actor.type !== "character") {
    strike.formula = plus(profile.damage, power * profile.powerMultiplier + damageBonus);
  } else {
    strike.weaponGroup = "unarmed";
    strike.ranged = false;
    strike.formula = universalAttackProfile({
      attackType: use.type, attackTypes: LYRIAN.attackTypes, power, unarmedProficient: isUnarmedProficient(system), damageBonus
    }).damageFormula;
  }
  if (spec.damage) strike.formula = spec.damage;
  if (spec.multiply) strike.formula = `(${strike.formula}) * ${spec.multiply}`;
  strike.formula = withOptions(effect, use, plus(strike.formula, spec.damageBonus), "damageBonus") || "0";
  strike.accuracyFormula = withOptions(effect, use, plus(String(strike.accuracy), spec.accuracyBonus), "accuracyBonus") || "0";
  return strike;
}

/** Whether using it does something to others that their own card has to apply. */
export function hasTargetPart(effect) {
  const others = (part) => part && part.who !== "self" && !part.when;
  return Boolean(others(effect.heal) || others(effect.tempHp) || others(effect.gain) ||
    (effect.damage && !(effect.attack && effect.damage.when === "failedSave")) ||
    (effect.effects ?? []).some((entry) => entry.who === "target" && (entry.when === "use" || (entry.when === "failedSave" && !effect.attack)))) || Boolean(effect.save && !effect.attack);
}

/** The lasting effects of one moment. */
export function effectsAt(effect, who, whens) {
  return (effect?.effects ?? []).map((entry, index) => ({ ...entry, index }))
    .filter((entry) => entry.who === who && whens.includes(entry.when));
}
