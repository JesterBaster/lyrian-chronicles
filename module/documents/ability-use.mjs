import { LYRIAN } from "../config.mjs";
import {
  abilityEffect, abilityStrike, abilityWeapons, effectsAt, hasTargetPart, normalizeUse, repeats, strikeCount, typeCost, withOptions
} from "../rules/ability-effects.mjs";
import { isCriticalHit } from "../rules/ability-attack.mjs";
import { renderAttackCard } from "../rules/attack-card.mjs";
import { CONDITIONS, conditionLabel } from "../rules/conditions.mjs";
import { consumableEffect } from "../rules/consumable-effects.mjs";
import { resolveDamageType } from "../rules/damage-types.mjs";
import { postResultCard } from "../rules/result-card.mjs";

/**
 * Carrying out what rules/ability-effects-table.mjs says an ability does.
 *
 * The user's side (their own healing, points, effects) happens at once. What
 * it does to others waits on a card, because only their owner or the GM may
 * change them.
 */

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));

const plain = (html) => String(html ?? "").replace(/<[^>]*>|&nbsp;/g, " ").replace(/\s+/g, " ");

/** A formula's total, rounded down. Plain numbers skip the dice. */
async function total(formula, data, options) {
  if (formula === undefined || formula === null || formula === "") return 0;
  if (Number.isFinite(Number(formula))) return Math.floor(Number(formula));
  return Math.floor((await new Roll(String(formula), data).evaluate(options)).total);
}

const rollDataFor = (item, use) => ({ ...item.getRollData(), x: use.x });

/* -------------------------------------------- */
/*  Asking                                       */
/* -------------------------------------------- */

/**
 * Everything the player has to choose for one use, in one window: which
 * attack, which element, how much X, and which paid extras.
 * @returns {Promise<object|null>} The use, or null when cancelled.
 */
export async function askUse(item, effect) {
  const escape = foundry.utils.escapeHTML;
  const actor = item.actor;
  const attack = effect?.attack;
  const types = attack?.types ?? [];
  const damageTypes = Array.isArray(attack?.damageType) && !attack.each ? attack.damageType : [];
  const needsX = JSON.stringify(effect ?? {}).includes("@x");
  const listed = (item.system.variableCosts ?? []).filter((pool) => !(pool in typeCost(effect, types[0])));
  // A monster's cost is only in its text.
  const pools = listed.length || !needsX ? listed : [/MANA COST\s*X\b/i.test(plain(item.system.description)) ? "mana" : "ap"];
  const least = String(attack?.count ?? "").includes("@x") ? 1 : 0;
  const options = effect?.options ?? [];
  const weapons = abilityWeapons(effect, actor);
  // Otherwise three punches come out of a gunner's Burst Fire unannounced.
  if (attack?.with === "weapon" && !weapons.length && actor.type === "character") {
    ui.notifications.info(t("LYRIAN.Ability.NoWeapon", { name: item.name }));
  }
  const blank = { ...normalizeUse(effect, {}, actor), variable: {} };
  const { DialogV2 } = foundry.applications.api;
  if ((types.length < 2 && weapons.length < 2 && !effect?.pay && damageTypes.length < 2 && !pools.length && !options.length)
    || typeof DialogV2?.prompt !== "function") return blank;

  const names = { ap: "LYRIAN.Resource.AP", rp: "LYRIAN.Resource.RP", mana: "LYRIAN.Resource.Mana" };
  const select = (name, label, rows) => `<label>${t(label)} <select name="${name}">${rows
    .map(([value, text]) => `<option value="${value}">${escape(text)}</option>`).join("")}</select></label>`;
  const costOf = (cost = {}) => Object.entries(cost).filter(([, amount]) => amount)
    .map(([pool, amount]) => `${amount} ${t(names[pool])}`).join(", ");
  const parts = [];
  if (types.length > 1) {
    parts.push(select("type", "LYRIAN.UI.AttackType", types.map((type) => {
      const cost = typeCost(effect, type);
      const [pool] = Object.keys(cost);
      return [type, `${t(LYRIAN.attackTypes[type].label)}${pool ? ` (${cost[pool]} ${t(names[pool])})` : ""}`];
    })));
  }
  if (weapons.length > 1) parts.push(select("weapon", "LYRIAN.Ability.WithWeapon", weapons.map((weapon) => [weapon.id, weapon.name])));
  if (damageTypes.length > 1) {
    parts.push(select("damageType", "LYRIAN.UI.DamageType", damageTypes.map((type) =>
      [type, t(LYRIAN.damageTypes[type]?.label ?? "LYRIAN.Damage.Physical")])));
  }
  if (effect?.pay) parts.push(select("pay", "LYRIAN.Ability.PayWith", effect.pay.map((cost, index) => [index, costOf(cost)])));
  if (pools.length) {
    parts.push(`<p>${t("LYRIAN.UI.VariableCost")}</p>`);
    for (const pool of pools) {
      const { value = 0, temp = 0 } = actor.system[pool] ?? {};
      const max = Math.max(least, Math.min(effect?.maxX ?? Infinity, value + (temp || 0)));
      parts.push(`<label>${t(names[pool])} <input type="number" name="x-${pool}" value="${Math.min(1, max)}" min="${least}" max="${max}" step="1" /></label>`);
    }
  }
  options.forEach((option, index) => {
    const label = `${escape(option.label)}${costOf(option.cost) ? ` (${costOf(option.cost)})` : ""}`;
    parts.push(option.repeat
      ? `<label>${label} <input type="number" name="option-${index}" value="0" min="0" max="${repeats(option)}" step="1" /></label>`
      : `<label class="lyr-check"><input type="checkbox" name="option-${index}" /> ${label}</label>`);
  });

  const picked = await DialogV2.prompt({
    classes: ["lyrian"],
    window: { title: item.name },
    position: { width: 420 },
    content: `<div class="lyrian lyr-use-dialog">${parts.join("")}</div>`,
    ok: {
      label: t("LYRIAN.Action.Use"),
      callback: (event, button) => {
        const field = (name) => button.form.elements[name];
        const amount = (name) => Math.max(0, Math.floor(Number(field(name)?.value) || 0));
        return {
          type: field("type")?.value, weapon: field("weapon")?.value ?? "", pay: Number(field("pay")?.value) || 0, damageType: field("damageType")?.value,
          variable: Object.fromEntries(pools.map((pool) => [pool, amount(`x-${pool}`)])),
          options: options.flatMap((option, index) => (option.repeat
            ? Array(Math.min(repeats(option), amount(`option-${index}`))).fill(index) : field(`option-${index}`)?.checked ? [index] : []))
        };
      }
    },
    rejectClose: false
  }).catch(() => null);
  if (!picked) return null;
  const x = Object.values(picked.variable).reduce((sum, value) => sum + value, 0);
  if (x < least) {
    ui.notifications.warn(t("LYRIAN.Ability.NeedsX", { name: item.name }));
    return null;
  }
  if (x > (effect?.maxX ?? Infinity)) {
    ui.notifications.warn(t("LYRIAN.Ability.TooMuchX", { name: item.name, max: effect.maxX }));
    return null;
  }
  return { ...normalizeUse(effect, { ...picked, x }, actor), variable: picked.variable };
}

/* -------------------------------------------- */
/*  Lasting effects                              */
/* -------------------------------------------- */

function signed(value) {
  return value > 0 ? `+${value}` : String(value);
}

/** "Slowed", "Stagger 2", "Power +1". */
function effectName(entry, value, changes) {
  const parts = entry.condition ? [value ? `${t(conditionLabel(entry.condition))} ${value}` : t(conditionLabel(entry.condition))] : [];
  for (const [key, cap] of Object.entries(entry.caps ?? {})) parts.push(t(`LYRIAN.Consumable.Cap.${key}`, { value: cap }));
  for (const [key, amount] of Object.entries(changes)) {
    if (amount) parts.push(t(`LYRIAN.Consumable.Change.${key}`, { value: signed(amount) }));
  }
  return parts.join(", ");
}

/** When a boost ends, in words. */
export function untilText(boost) {
  return t(`LYRIAN.Consumable.Until.${boost.until}`, { source: boost.sourceName || t("LYRIAN.Ability.TheUser") });
}

/** Give one lasting effect; returns the line for the card. With `tell`, only the line. */
async function giveEffect(actor, entry, { item, source, data }, { tell = false } = {}) {
  const value = await total(entry.value, data);
  const changes = {};
  for (const [key, formula] of Object.entries(entry.changes ?? {})) changes[key] = await total(formula, data);
  let held = tell;
  if (entry.condition && !tell) {
    held = await actor.addCondition(entry.condition, { value, until: entry.until, source, from: item.name });
  }
  if (!tell && (entry.caps || Object.values(changes).some(Boolean))) {
    held = await actor.addBoost({
      key: `${item.system.stableId || item.id}--${entry.index}`, name: item.name, img: item.img ?? "",
      until: entry.until, changes, ...(entry.caps ? { caps: entry.caps } : {}), source: source?.uuid ?? "", sourceName: source?.name ?? ""
    }) || held;
  }
  if (!held) return t("LYRIAN.Ability.NoChange", { effect: effectName(entry, CONDITIONS[entry.condition] ? value : 0, changes) });
  return t("LYRIAN.Ability.EffectLine", {
    effect: effectName(entry, CONDITIONS[entry.condition] ? value : 0, changes),
    when: untilText({ until: entry.condition === "dazed" ? "nextTurnEnd" : entry.until, sourceName: source?.name })
  });
}

/** Points gained now. AP may go over the maximum: it is gone next turn anyway. So may RP granted for one reaction. */
async function giveGain(actor, gain, data) {
  const lines = [];
  for (const pool of ["ap", "rp", "mana"]) {
    const amount = await total(gain[pool], data);
    if (amount <= 0) continue;
    const { value, max } = actor.system[pool];
    const after = pool === "ap" || gain.over ? value + amount : Math.max(value, Math.min(max, value + amount));
    if (after !== value) await actor.update({ [`system.${pool}.value`]: after });
    lines.push({ label: t(`LYRIAN.Resource.${pool === "mana" ? "Mana" : pool.toUpperCase()}`), value: `+${after - value}` });
  }
  return lines;
}

const tempBoost = (item, source, part) => ({
  key: `${item.system.stableId || item.id}--temp`, name: item.name, img: item.img ?? "", until: part.until, changes: {},
  source: source?.uuid ?? "", sourceName: source?.name ?? ""
});

/* -------------------------------------------- */
/*  Using                                        */
/* -------------------------------------------- */

/** What the user gets themselves, at once. */
async function applyToSelf(item, effect, use, data, rolled) {
  const actor = item.actor;
  const results = [];
  let fallen = null;
  const own = (part) => part && !part.when && part.who !== "target";
  if (effect.selfDamage) {
    const amount = await total(effect.selfDamage.formula, data);
    if (amount > 0) {
      const hit = await actor.applyDamage(amount, {
        trueDamage: Boolean(effect.selfDamage.trueDamage), fullPierce: Boolean(effect.selfDamage.fullPierce), fallenLater: true
      });
      results.push({ label: t("LYRIAN.UI.Damage"), value: hit.dealt });
      fallen = hit.fallen;
    }
  }
  if (own(effect.heal)) {
    const before = actor.system.hp.value;
    const after = await actor.applyHealing(rolled.heal);
    results.push({ label: t("LYRIAN.Consumable.Heals"), value: `${Math.max(0, after - before)} (${before} → ${after})` });
  }
  if (own(effect.tempHp)) {
    await actor.grantTempHp(rolled.tempHp, tempBoost(item, actor, effect.tempHp));
    results.push({ label: t("LYRIAN.Consumable.TempHp"), value: rolled.tempHp });
  }
  if (own(effect.gain)) results.push(...await giveGain(actor, effect.gain, data));
  for (const entry of effectsAt(effect, "self", ["use"])) {
    const line = await giveEffect(actor, entry, { item, source: actor, data });
    if (line) results.push({ label: t("LYRIAN.Ability.OnYou"), value: line });
  }
  return { results, fallen };
}

/** A poison on the weapon, for the attack card: it takes hold only on damage. */
export function poisonNotes(weapon) {
  const { name = "", hitsRemaining = 0 } = weapon?.system?.poison ?? {};
  // None left of one that has a number of hits: only Isona has no limit.
  const limited = consumableEffect({ name })?.poison?.hits > 0;
  if (!name || (limited && !(hitsRemaining > 0))) return [];
  return [{ name, text: hitsRemaining > 0 ? t("LYRIAN.Consumable.PoisonHits", { hits: hitsRemaining }) : t("LYRIAN.Consumable.PoisonOn") }];
}

/** The weapon chosen for this use, or the main hand's. */
function strikeWeapon(effect, use, actor) {
  const weapons = abilityWeapons(effect, actor);
  return weapons.find((weapon) => weapon.id === use.weapon) ?? weapons[0] ?? null;
}

/** One strike and its card. */
async function rollStrike(item, effect, use, { data, targets, note, text, damageType }) {
  const actor = item.actor;
  const strike = abilityStrike({ item, actor, weapon: strikeWeapon(effect, use, actor), use });
  const sureHit = strike.keywords.has("sureHit");
  const attackRoll = sureHit ? null : await new Roll(`1d20 + ${strike.accuracyFormula}`, data).evaluate();
  const isCrit = !sureHit && isCriticalHit(attackRoll?.dice?.[0]?.total ?? 0, strike.critThreshold);
  const damageRoll = await new Roll(strike.formula, data).evaluate({ maximize: isCrit || strike.maximize });
  const type = damageType ?? (use.damageType === "weapon"
    ? strike.weapon?.system.damageType ?? resolveDamageType(actor.system.universalDamageType, LYRIAN.damageTypes)
    : use.damageType);
  const message = await renderAttackCard({
    actor, source: item, attackType: use.type, attackRoll, damageRoll, isCrit, sureHit,
    pinpoint: strike.pinpoint ? Math.max(0, actor.system.stats.focus.total) : 0,
    halfPierce: isCrit || strike.keywords.has("halfPierce"),
    fullPierce: strike.keywords.has("fullPierce"),
    damageType: type,
    weaponGroup: strike.weaponGroup,
    weaponUuid: strike.weapon?.uuid ?? null,
    ranged: strike.ranged,
    keywords: strike.keywords,
    modNotes: actor.modReminders?.("attack", { weapon: strike.weapon }) ?? [],
    poisonNotes: poisonNotes(strike.weapon),
    use: { type: use.type, x: use.x, options: use.options },
    targetTokens: targets, note, text
  });
  return { attackRoll, damageRoll, isCrit, message, weapon: strike.weapon };
}

/**
 * Use an automated ability that has been paid for.
 * @returns {Promise<object>} `attacks`, `message` (the first card) and the first strike's rolls.
 */
export async function useAutomated(item, effect, use, { spent = null } = {}) {
  const actor = item.actor;
  const data = rollDataFor(item, use);
  const roll = async (formula, key) => {
    const full = withOptions(effect, use, formula, key);
    return full ? new Roll(full, data).evaluate() : null;
  };
  const rolls = {
    heal: effect.heal && !effect.heal.when ? await roll(effect.heal.formula, "healBonus") : null,
    tempHp: effect.tempHp && !effect.tempHp.when ? await roll(effect.tempHp.formula) : null,
    damage: effect.damage && hasTargetPart(effect) ? await roll(effect.damage.formula, effect.attack ? undefined : "damageBonus") : null
  };
  const rolled = Object.fromEntries(Object.entries(rolls).map(([key, value]) => [key, Math.max(0, Math.floor(value?.total ?? 0))]));
  const { results, fallen } = await applyToSelf(item, effect, use, data, rolled);

  const cards = [];
  const forOthers = hasTargetPart(effect);
  if (!effect.attack || forOthers || results.length) {
    const targets = Array.from(game.user.targets ?? []).map((token) => token.document?.uuid).filter(Boolean);
    cards.push(await item.postToChat({
      used: true, spent, results, note: effect.note ?? "", rolls: Object.values(rolls).filter(Boolean),
      ability: forOthers ? {
        itemUuid: item.uuid, name: item.name, use: { type: use.type, x: use.x, options: use.options }, rolled, targets
      } : null
    }));
  }
  if (fallen) await postResultCard({ actor, ...fallen });

  const attacks = [];
  if (effect.attack) {
    const extra = (use.options ?? []).reduce((sum, index) => sum + (Number(effect.options[index].count) || 0), 0);
    const count = strikeCount(await total(effect.attack.count ?? 1, data) + extra);
    // "Scatter: roll a separate accuracy and damage check against each target."
    const scatter = Array.from(item.system.keywords ?? []).some((key) => /^scatter$/i.test(key));
    const tokens = Array.from(game.user.targets ?? []).filter((token) => token.actor);
    const groups = scatter && tokens.length > 1 ? tokens.map((token) => [token]) : [null];
    // "7 light attacks, doing Arcane, Fire, Water ... respectively".
    const each = effect.attack.each ? [...effect.attack.damageType, ...(use.options ?? []).flatMap((index) => effect.options[index].damageTypes ?? [])] : [];
    const text = cards.length ? "" : await item.chatText();
    for (let strike = 0; strike < count; strike += 1) {
      for (const targets of groups) {
        attacks.push(await rollStrike(item, effect, use, {
          data, targets, text, damageType: each[strike], note: cards.length || strike ? "" : effect.note ?? ""
        }));
      }
    }
  }
  const [first] = attacks;
  return { ...first, attacks, message: cards[0] ?? first?.message ?? null, healingRoll: rolls.heal };
}

/* -------------------------------------------- */
/*  On others                                    */
/* -------------------------------------------- */

/** The item, its effect and the choices behind a card, or null if they can't be found. */
export async function cardAbility({ itemUuid, use }) {
  const item = itemUuid ? await fromUuid(itemUuid) : null;
  const effect = item?.actor && ["ability", "monsterAbility"].includes(item.type) ? abilityEffect(item) : null;
  if (!effect) return null;
  const choices = normalizeUse(effect, use, item.actor);
  return { item, effect, use: choices, source: item.actor, data: rollDataFor(item, choices) };
}

/** A card's number, never above what the ability can roll. */
async function bounded(claimed, formula, data) {
  const most = await total(formula, data, { maximize: true });
  return Math.max(0, Math.min(Math.floor(Number(claimed) || 0), most));
}

/** "A save is 2d10+Toughness." Returns whether it was failed. */
async function failsSave(actor, save, data) {
  const dc = await total(save.dc ?? "@potency", data);
  const roll = await actor.rollSave({ potency: dc });
  return !roll || roll.total < dc;
}

/**
 * What an ability's own card does to one creature.
 * @returns {Promise<void>}
 */
export async function applyAbilityTo(actor, ability, rolled = {}, defence = "none") {
  const { item, effect, use, source, data } = ability;
  const forTarget = (part) => part && !part.when && part.who !== "self";
  const failed = effect.save && !effect.attack ? await failsSave(actor, effect.save, data) : null;
  const notes = [];
  let result = null;

  if (effect.damage && !(effect.attack && effect.damage.when === "failedSave")) {
    const most = await bounded(rolled.damage, withOptions(effect, use, effect.damage.formula, effect.attack ? undefined : "damageBonus"), data);
    const amount = effect.damage.when !== "failedSave" || failed ? most : effect.save?.half ? Math.floor(most / 2) : 0;
    if (amount > 0) {
      result = await actor.applyDamage(amount, {
        defence, trueDamage: Boolean(effect.damage.trueDamage), fullPierce: Boolean(effect.damage.fullPierce), halfPierce: Boolean(effect.damage.halfPierce),
        fallenLater: true
      });
    }
  }
  let healed = null;
  if (forTarget(effect.heal)) {
    const before = actor.system.hp.value;
    healed = Math.max(0, await actor.applyHealing(
      await bounded(rolled.heal, withOptions(effect, use, effect.heal.formula, "healBonus"), data)) - before);
  }
  if (forTarget(effect.tempHp)) {
    const amount = await bounded(rolled.tempHp, effect.tempHp.formula, data);
    await actor.grantTempHp(amount, tempBoost(item, source, effect.tempHp));
    notes.push(`${t("LYRIAN.Consumable.TempHp")}: ${amount}`);
  }
  if (forTarget(effect.gain)) notes.push(...(await giveGain(actor, effect.gain, data)).map((line) => `${line.label} ${line.value}`));
  for (const entry of effectsAt(effect, "target", failed ? ["use", "failedSave"] : ["use"])) {
    if (entry.when === "failedSave" && effect.attack) continue;
    const line = await giveEffect(actor, entry, { item, source, data });
    if (line) notes.push(line);
  }
  await postResultCard({
    actor, source: item.name, note: notes.join(" · "),
    outcome: result ? (defence === "block" ? "blocked" : "hit") : healed !== null ? "healed" : failed === false ? "resisted" : "affected",
    amount: result?.dealt ?? healed, absorbed: result?.absorbed ?? 0, guard: result?.guardUsed ?? 0, rpCost: defence === "block" ? 1 : 0
  });
  if (result?.fallen) await postResultCard({ actor, ...result.fallen });
}

/** What an ability's attack does to somebody it hit, after its damage. */
export async function applyHitTo(actor, attack, dealt) {
  const ability = await cardAbility({ itemUuid: attack?.sourceUuid, use: { ...attack?.use, type: attack?.attackType } });
  if (!ability?.effect.attack) return;
  const { item, effect, source, data } = ability;
  const moments = dealt > 0 ? ["hit", "damage"] : ["hit"];
  const notes = [];
  let result = null;

  if (effect.save && moments.includes(effect.save.when ?? "hit") && await failsSave(actor, effect.save, data)) {
    moments.push("failedSave");
    if (effect.damage?.when === "failedSave") {
      result = await actor.applyDamage(Math.max(0, await total(effect.damage.formula, data)), {
        trueDamage: Boolean(effect.damage.trueDamage), fullPierce: Boolean(effect.damage.fullPierce), halfPierce: Boolean(effect.damage.halfPierce),
        fallenLater: true
      });
    }
  }
  for (const entry of effectsAt(effect, "target", moments)) {
    const line = await giveEffect(actor, entry, { item, source, data });
    if (line) notes.push(line);
  }
  // The attacker's own share. A defending player may not change the attacker,
  // so then the card only says it.
  const mine = game.user.isGM || source.isOwner;
  const share = [];
  const parts = (who) => ["heal", "tempHp"].filter((key) => effect[key]?.when && moments.includes(effect[key].when)
    && (effect[key].who === who || effect[key].who === "both"));
  const give = async (creature, key) => {
    const amount = Math.max(0, await total(effect[key].formula, data));
    if (creature && key === "heal") await creature.applyHealing(amount);
    else if (creature) await creature.grantTempHp(amount, tempBoost(item, source, effect.tempHp));
    return `${t(key === "heal" ? "LYRIAN.Consumable.Heals" : "LYRIAN.Consumable.TempHp")}: ${amount}`;
  };
  for (const key of parts("target")) notes.push(await give(actor, key));
  const selfEffects = effectsAt(effect, "self", moments);
  for (const key of parts("self")) share.push(await give(mine ? source : null, key));
  for (const entry of selfEffects) share.push(await giveEffect(source, entry, { item, source, data }, { tell: !mine }));
  if (share.length && !mine) share.unshift(t("LYRIAN.Ability.AskGm", { name: source.name }));

  if (notes.length || result) {
    await postResultCard({
      actor, outcome: result ? "hit" : "affected", source: item.name, amount: result?.dealt ?? null,
      absorbed: result?.absorbed ?? 0, guard: result?.guardUsed ?? 0, note: notes.join(" · ")
    });
  }
  if (result?.fallen) await postResultCard({ actor, ...result.fallen });
  if (share.length) await postResultCard({ actor: source, outcome: "affected", source: item.name, note: share.join(" · ") });
}
