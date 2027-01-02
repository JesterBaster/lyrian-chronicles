import { conditionLabel } from "../rules/conditions.mjs";
import { abilityCost, abilityEffect, circuitReady, plainDamageType } from "../rules/ability-effects.mjs";
import { askUse, cheapestCost, missingFor, poisonNotes, useAutomated, weaponStillHeld } from "./ability-use.mjs";
import { isConsumable } from "../rules/consumables.mjs";
import { CONSUMABLE_EFFECTS } from "../rules/consumable-effects.mjs";
import { usedThisRound } from "../rules/ability-sections.mjs";
import { attackPinpoint } from "../rules/attack-verification.mjs";
import { LYRIAN } from "../config.mjs";
import { renderAttackCard, salvoId } from "../rules/attack-card.mjs";
import {
  actionLockWarningKey,
  runExclusiveActorAction
} from "../rules/action-transactions.mjs";
import { confirmItemRequirements, requirementText } from "../rules/requirements.mjs";
import { schemaVersionForCreation } from "../rules/schema-versioning.mjs";
import { requireActorActionPermission } from "../rules/action-permissions.mjs";
import { isHybridBreakthrough } from "../rules/hybrid-race.mjs";
import {
  abilityAttackCount,
  abilityWeaponAttackContext,
  isCriticalHit
} from "../rules/ability-attack.mjs";
import { abilityRefused, abilitySucceeded } from "../rules/ability-result.mjs";
import { spentSummary, REFUND_FLAG, refundRecord, refundWindow } from "../rules/ability-refund.mjs";
import { isHeldWeapon } from "../rules/weapon-slots.mjs";
import { applyChatMode, currentChatMode, prepareItemChatContent } from "../rules/chat-content.mjs";
import { itemChatKeywords, itemChatStats } from "../rules/item-summary.mjs";
import { dualWieldFollowUp, dualWieldHands } from "../rules/dual-wield.mjs";
import { resolveDamageType } from "../rules/damage-types.mjs";
import { buildHealingPayload } from "../rules/healing.mjs";
import { armorBurdenForCategoryChange } from "../rules/armor.mjs";

/** One use, several cards: the others point to the one a refund is written on. */
async function linkToRefund(messages = []) {
  const [first, ...others] = messages;
  if (!first?.id) return;
  for (const message of others) {
    try {
      await message?.setFlag?.("lyrian-chronicles", "refundCard", first.id);
    } catch (error) {
      console.warn("Lyrian Chronicles | could not link a card to its refund", error);
    }
  }
}

/** What an ability's card can do to others, and its buttons. */
function abilityPart(item, { rolled, targets = [] }) {
  const effect = abilityEffect(item);
  const others = (part) => part && !part.when && part.who !== "self";
  const { damage } = effect;
  return {
    // Scatter rolls for each target when it is applied.
    damage: damage ? rolled.damage || (damage.scatter ? damage.formula.replace(/@(\w)(\w*)/g, (_, a, b) => a.toUpperCase() + b) : 0) : 0,
    damageType: damage ? game.i18n.localize(LYRIAN.damageTypes[plainDamageType(item, effect, item.actor)]?.label ?? "") : "",
    names: targets.map((uuid) => globalThis.fromUuidSync?.(uuid)?.name).filter(Boolean).join(", "),
    fullPierce: Boolean(damage?.fullPierce), halfPierce: Boolean(damage?.halfPierce), trueDamage: Boolean(damage?.trueDamage),
    heal: others(effect.heal) ? rolled.heal : 0,
    tempHp: others(effect.tempHp) ? rolled.tempHp : 0,
    save: Boolean(effect.save && !effect.attack),
    canBlock: Boolean(damage && !damage.trueDamage && !damage.fullPierce)
  };
}

/** The buttons a thrown flask's card shows. */
function throwOptions(key) {
  const { damage = 0, type = "", fullPierce = false, condition = "", value = 0, later = false } = CONSUMABLE_EFFECTS[key]?.throw ?? {};
  return {
    damage, later, canBlock: damage > 0 && !fullPierce,
    type: type ? game.i18n.localize(LYRIAN.damageTypes[type]?.label ?? type) : "",
    pierce: fullPierce,
    condition: condition ? `${game.i18n.localize(conditionLabel(condition))}${value ? ` ${value}` : ""}` : ""
  };
}

/**
 * The Item document. Weapons and abilities know how to roll themselves.
 */
export class LyrianItem extends Item {
  /** @override Stamp newly created and imported Items with a monotonic schema revision. */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;
    options ??= {};
    this.updateSource({
      "system.schemaVersion": schemaVersionForCreation("Item", this.system?.schemaVersion)
    });
    // An imported character brings the hybrid breakthrough it was made with.
    if (this.actor && isHybridBreakthrough(this) && !options.lyrianCharacterCreation &&
        !options.lyrianCharacterImport && !options.lyrianAllowHybridOverride) {
      if (!user?.isGM) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Hybrid.CreationOnly"));
        return false;
      }
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("LYRIAN.Hybrid.OverrideTitle") },
        content: `<p>${game.i18n.localize("LYRIAN.Hybrid.OverridePrompt")}</p>`
      });
      if (!confirmed) return false;
      options.lyrianAllowHybridOverride = true;
    }
    return allowed;
  }

  /** @override Armour burden follows its category unless it was set by hand. */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate(changes, options, user);
    if (allowed === false) return false;
    if (this.type === "armor") {
      const system = foundry.utils.expandObject(changes).system ?? {};
      const burden = armorBurdenForCategoryChange(this.system, system);
      if (burden !== null) foundry.utils.setProperty(changes, "system.burden", burden);
    }
    return allowed;
  }

  /** @override */
  getRollData() {
    const data = { ...this.system };
    if (this.actor) Object.assign(data, this.actor.getRollData());
    return data;
  }

  /* -------------------------------------------- */
  /*  Weapon attacks                               */
  /* -------------------------------------------- */

  /**
   * Make a basic Light, Heavy or Precise attack with this weapon.
   * @param {string} attackType   "light" | "heavy" | "precise"
   * @param {object} [options]
   * @param {boolean} [options.free]  Skip the AP cost (opportunity attacks, dual wield).
   */
  async rollAttack(attackType = "light", options = {}) {
    if (this.type !== "weapon") return this.rollAbility(options);

    const actor = this.actor;
    if (!actor) return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoActor"));
    if (!requireActorActionPermission(actor)) return null;

    const action = await runExclusiveActorAction(actor, () =>
      this._rollWeaponAttack(attackType, options)
    );
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    // A broken hand drops the weapon once the attack is made.
    if (action.value) await actor._dropFromInjuredHand?.(this);
    return action.value;
  }

  async _rollWeaponAttack(attackType, options) {
    const actor = this.actor;

    const profile = LYRIAN.attackTypes[attackType];
    if (!profile) return;

    // Only a weapon in hand can swing. The sheet only ever offered held
    // weapons, but nothing here checked, so Token Action HUD and macros could
    // attack with a greatsword stowed in a pack, or one with no hand free.
    if (!isHeldWeapon(this, actor)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.WeaponNotHeld", { name: this.name }));
      return;
    }

    // Dual wielding grants one free light attack per turn, from the hand that
    // did not open the pair. Resolved before the cost is paid, and the turn
    // state is written whether or not this attack was the free one — a heavy
    // swing in between closes the window.
    const equipment = actor.system.equipment ?? {};
    const turn = actor.system.turn ?? {};
    // A swing nobody pays for (a macro, a reaction) is not the off-hand one and
    // leaves that allowance alone. A multi-attack has already priced it in.
    const dualWield = options.free && !options.prepaid
      ? { free: false, openerId: turn.dualWieldOpenerId ?? "", used: Boolean(turn.dualWieldUsed) }
      : dualWieldFollowUp({
        attackType,
        weaponId: this.id,
        ...dualWieldHands(equipment),
        openerId: turn.dualWieldOpenerId ?? "",
        used: Boolean(turn.dualWieldUsed)
      });
    // Pay AP unless the attack is free.
    const free = options.free || dualWield.free;
    if (!free) {
      const paid = await actor.spendResources({ ap: profile.ap });
      // Nothing happened, so the window is left exactly as it was.
      if (!paid) return;
    }

    if (dualWield.openerId !== (turn.dualWieldOpenerId ?? "")
      || dualWield.used !== Boolean(turn.dualWieldUsed)) {
      await actor.update({
        "system.turn.dualWieldOpenerId": dualWield.openerId,
        "system.turn.dualWieldUsed": dualWield.used
      });
    }

    const power = actor.system.stats.power.total;
    const accuracyBonus =
      (profile.accuracy === "doubleFocus"
        ? actor.system.accuracy.precise
        : actor.system.accuracy.standard)
      + (this.system.getAccuracyBonus?.(attackType) ?? this.system.accuracyBonus ?? 0);

    // Accuracy check.
    const attackRoll = await new Roll(`1d20 + ${accuracyBonus}`).evaluate();
    const natural = attackRoll.dice[0]?.total ?? 0;
    const critThreshold = this.system.effectiveCrit ?? 20;
    const isCrit = isCriticalHit(natural, critThreshold);

    // Damage. A critical hit deals maximum damage instead of rolling.
    const { formula, flat } = this.system.getDamageFormula(attackType, power);
    const damageFormula = flat ? `${formula} + ${flat}` : formula;
    const damageRoll = await new Roll(damageFormula).evaluate({ maximize: isCrit });

    // Precise attacks ignore Guard equal to the attacker's Focus.
    const pinpoint = profile.pinpoint ? actor.system.stats.focus.total : 0;

    await renderAttackCard({
      actor,
      source: this,
      attackType,
      attackRoll,
      damageRoll,
      isCrit,
      pinpoint,
      halfPierce: isCrit,
      damageType: resolveDamageType(this.system.damageType, LYRIAN.damageTypes),
      weaponGroup: this.system.group,
      ranged: !!this.system.isRanged,
      keywords: this.system.keywords,
      dualWield: dualWield.free,
      modNotes: actor.modReminders?.("attack", { weapon: this }) ?? [],
      poisonNotes: poisonNotes(this)
    });

    return { attackRoll, damageRoll, isCrit, dualWield: dualWield.free };
  }

  /* -------------------------------------------- */
  /*  Abilities                                    */
  /* -------------------------------------------- */

  /**
   * Use an ability: pay its costs, enforce the once-per-round rule,
   * and optionally roll an attached attack.
   */
  async rollAbility(options = {}) {
    if (this.type !== "ability" && this.type !== "monsterAbility") return this.postToChat();

    const actor = this.actor;
    if (!actor) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoActor"));
      return abilityRefused("no-actor");
    }
    if (!requireActorActionPermission(actor)) return abilityRefused("forbidden");
    // Always on: there is nothing to use.
    if (this.system.timing === "passive" && !this.system.hasAttack && !this.system.hasHealing) return this.postToChat();

    // Everything that asks the player comes before the lock. While they think,
    // others can still damage and heal them, and they can still Block.
    const prepared = await this._prepareUse(options);
    if (prepared.refused) return prepared.refused;

    const action = await runExclusiveActorAction(actor, () => this._rollAbility({ ...options, prepared }));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
      return abilityRefused(action.reason ?? "busy");
    }
    // An ability that strikes with the held weapon drops it from a broken
    // hand, the same as a basic attack.
    const weapon = action.value?.attacks?.find((strike) => strike?.weapon)?.weapon;
    if (weapon) await actor._dropFromInjuredHand?.(weapon);
    return action.value;
  }

  /**
   * Why this can't be used now, or "": already used, or an allowance spent.
   * Said aloud.
   */
  _refusal(effect) {
    const { actor, system: sys } = this;
    // Once per round, unless Rapid.
    if (game.settings.get("lyrian-chronicles", "enforceOncePerRound") && !sys.isRapid && usedThisRound(this, actor.items)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.AlreadyUsed", { name: this.name }));
      return "already-used";
    }

    // One Secret Art per encounter, except one whose own stance allows it again.
    const again = effect?.reuse && Array.from(actor.system.boosts ?? []).some((boost) => boost.key?.startsWith(`${sys.stableId}--`));
    if (sys.isSecretArt && actor.system.encounter?.secretArtUsed && !again) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.SecretArtSpent"));
      return "secret-art-spent";
    }

    // "You cannot use this ability if you have already made a dual wield
    // attack this turn." The turn's free off-hand swing and an ability with
    // this keyword are the same allowance, so each has to see the other —
    // otherwise a player takes both and attacks twice for free.
    if (sys.isDualWield && actor.system.turn?.dualWieldUsed && !(effect?.attack?.without ?? []).includes("dualWield")) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.DualWieldSpent", { name: this.name }));
      return "dual-wield-spent";
    }

    // A formula with a typing mistake would take the cost, throw, and leave no
    // card to give it back.
    const broken = [sys.hasAttack && sys.damageFormula, sys.hasHealing && sys.healingFormula]
      .find((formula) => formula && Roll.validate?.(formula) === false);
    if (broken) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.BadFormula", { name: this.name, formula: broken }));
      return "formula";
    }
    return "";
  }

  /**
   * Ask what has to be asked: requirements the sheet can't check, and which
   * attack, which extras, how much "X Mana". Only once nothing else can refuse
   * the use, and before anything is paid.
   * @returns {Promise<{refused?: object, use?: object}>}
   */
  async _prepareUse(options) {
    const { actor } = this;
    const effect = abilityEffect(this);
    const reason = this._refusal(effect);
    if (reason) return { refused: abilityRefused(reason) };
    // Not even the cheapest way to use it can be paid: say so before asking.
    if (!options.free) {
      const missing = missingFor(actor, cheapestCost(this, effect));
      if (missing) {
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotEnoughResources", { name: actor.name, cost: missing }));
        return { refused: abilityRefused("payment") };
      }
    }
    if (!options.ignoreRequirements || !game.user.isGM) {
      const allowed = await confirmItemRequirements(actor, this, options);
      if (!allowed) return { refused: abilityRefused("requirements") };
    }
    const use = effect || !options.free ? await askUse(this, effect) : null;
    if (!use && (effect || !options.free)) return { refused: abilityRefused("cancelled") };
    return { use };
  }

  async _rollAbility(options) {
    const actor = this.actor;
    const sys = this.system;
    const effect = abilityEffect(this);
    const { use, refused } = options.prepared ?? await this._prepareUse(options);
    if (refused) return refused;
    // Again, now that nothing can come in between.
    const reason = this._refusal(effect);
    if (reason) return abilityRefused(reason);
    // Put away while the window was open: not struck with something else.
    if (!weaponStillHeld(effect, use, actor)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Ability.WeaponGone", { name: this.name }));
      return abilityRefused("weapon-gone");
    }

    let spent = null;
    const circuit = !options.free && circuitReady(this, actor, Boolean(game.combat?.started));
    if (!options.free) {
      const cost = abilityCost(this, effect, use, { circuit });
      const paid = await actor.spendResources({
        ap: cost.ap + (use.variable.ap ?? 0),
        rp: cost.rp + (use.variable.rp ?? 0),
        mana: cost.mana + (use.variable.mana ?? 0)
      });
      if (!paid) return abilityRefused("payment");
      spent = paid;
    }
    if (circuit) await actor.update({ "system.encounter.circuitUsed": true });

    const enforceOncePerRound = game.settings.get("lyrian-chronicles", "enforceOncePerRound");
    // Each mark is only recorded as this use's when this use set it. All three
    // were refused above if already set, so here they are always fresh.
    const markedUsedThisRound = Boolean(enforceOncePerRound && !sys.isRapid);
    const markedDualWield = Boolean(sys.isDualWield && !actor.system.turn?.dualWieldUsed
      && !(effect?.attack?.without ?? []).includes("dualWield"));
    const markedSecretArt = Boolean(sys.isSecretArt && !actor.system.encounter?.secretArtUsed);

    const updates = {};
    if (markedUsedThisRound) updates["system.usedThisRound"] = true;
    if (Object.keys(updates).length) await this.update(updates);

    // "After using it, you cannot make another dual wield attack this turn."
    // Spent after payment, so a refused ability does not burn the allowance.
    if (markedDualWield) {
      await actor.update({ "system.turn.dualWieldUsed": true });
    }

    if (markedSecretArt) {
      await actor.update({ "system.encounter.secretArtUsed": true });
    }

    const record = (undo = null) => refundRecord({
      actorUuid: actor.uuid,
      itemUuid: this.uuid,
      itemName: this.name,
      spent,
      markedUsedThisRound,
      markedSecretArt,
      markedDualWield,
      markedCircuit: circuit,
      undo,
      window: refundWindow(game.combat)
    });

    // What the rulebook says it does, unless this copy is set up by hand.
    if (effect) {
      const outcome = await useAutomated(this, effect, use, { spent });
      await this._attachRefund(outcome.message, record(outcome.undo));
      await linkToRefund(outcome.messages);
      return abilitySucceeded(outcome);
    }

    // Healing is rolled alongside any attack rather than instead of it, so a
    // drain ability resolves both halves from a single activation.
    const healingRoll = (sys.hasHealing && sys.healingFormula)
      ? await new Roll(sys.healingFormula, this.getRollData()).evaluate()
      : null;

    if (!sys.hasAttack) {
      const message = healingRoll
        ? await this.postHealingCard(healingRoll)
        : await this.postToChat({ used: true, spent });
      await this._attachRefund(message, record());
      return abilitySucceeded({ healingRoll, message });
    }

    // One use, several strikes: the ability's cost was paid above, once, and
    // each strike rolls its own accuracy, crit and damage on its own card, so
    // a target can react to each and the damage check verifies each.
    const count = abilityAttackCount(sys.attackCount);
    const attacks = [];
    const salvo = salvoId(this);
    for (let strike = 0; strike < count; strike += 1) {
      attacks.push(await this._rollAbilityStrike(actor, sys, salvo));
    }

    if (healingRoll) await this.postHealingCard(healingRoll);

    // On the first card only: one use, one refund, however many strikes.
    const [first] = attacks;
    await this._attachRefund(first?.message, record());
    await linkToRefund(attacks.map((attack) => attack.message));

    // The first strike's fields keep their old names, for anything reading
    // them; `attacks` carries every strike.
    return abilitySucceeded({ ...first, attacks, healingRoll });
  }

  /**
   * Note on a use's card what it cost, so the card can give it back.
   *
   * Best-effort: a card that cannot carry the note simply offers no refund,
   * and the use itself has already happened either way.
   */
  async _attachRefund(message, record) {
    if (!record || typeof message?.setFlag !== "function") return;
    try {
      await message.setFlag("lyrian-chronicles", REFUND_FLAG, record);
    } catch (error) {
      console.warn("Lyrian Chronicles | could not record a refund on the card", error);
    }
  }

  /**
   * One strike of an ability's attack: accuracy, crit, damage and its card.
   * @returns {Promise<{attackRoll: Roll|null, damageRoll: Roll|null, isCrit: boolean, message: ChatMessage}>}
   */
  async _rollAbilityStrike(actor, sys, salvo = "") {
    const profile = LYRIAN.attackTypes[sys.attackType];
    const weaponContext = abilityWeaponAttackContext({
      ability: sys,
      weapon: actor.system.equipment?.weapons?.[0] ?? null,
      profile,
      accuracy: actor.system.accuracy
    });

    const sureHit = sys.keywords?.has("sureHit");
    const attackRoll = sureHit
      ? null
      : await new Roll(`1d20 + ${weaponContext.accuracyBonus}`).evaluate();
    const natural = attackRoll?.dice[0]?.total ?? 0;
    const isCrit = !sureHit && isCriticalHit(natural, weaponContext.critThreshold);

    // Use the equipped weapon's damage if the ability rides on a weapon strike.
    let damageFormula = sys.damageFormula;
    if (weaponContext.weapon) {
      const power = actor.system.stats.power.total;
      const { formula, flat } = weaponContext.weapon.system.getDamageFormula(sys.attackType, power, { basic: false });
      damageFormula = flat ? `${formula} + ${flat}` : formula;
    }

    const damageRoll = damageFormula
      ? await new Roll(damageFormula, this.getRollData()).evaluate({ maximize: isCrit })
      : null;

    const message = await renderAttackCard({
      actor,
      source: this,
      attackType: sys.attackType,
      attackRoll,
      damageRoll,
      isCrit,
      pinpoint: attackPinpoint({
        profile, sourceKeywords: sys.keywords, focus: actor.system.stats.focus.total
      }),
      halfPierce: isCrit || sys.keywords?.has("halfPierce"),
      fullPierce: sys.keywords?.has("fullPierce"),
      damageType: sys.damageType,
      weaponGroup: weaponContext.weaponGroup,
      weaponUuid: weaponContext.weapon?.uuid ?? null,
      ranged: weaponContext.ranged,
      sureHit,
      keywords: sys.keywords,
      salvo,
      modNotes: actor.modReminders?.("attack", { weapon: weaponContext.weapon }) ?? [],
      poisonNotes: poisonNotes(weaponContext.weapon)
    });

    return { attackRoll, damageRoll, isCrit, message, weapon: weaponContext.weapon };
  }

  /* -------------------------------------------- */
  /*  Chat output                                  */
  /* -------------------------------------------- */

  /** The rules text, ready for a card. */
  async chatText() {
    const { enrichedDescription } = await prepareItemChatContent({
      description: this.system.description, requirement: "",
      enrichHTML: (html, options) => foundry.applications.ux.TextEditor.implementation.enrichHTML(html, options),
      cleanHTML: (html) => foundry.utils.cleanHTML(html),
      enrichOptions: { relativeTo: this, rollData: this.getRollData() }
    });
    return enrichedDescription;
  }

  /**
   * Post a plain description card for items with no roll.
   *
   * Nothing is spent and nothing is rolled: this is the "show the table what
   * this is" path, so it carries the stat lines a reader would otherwise have
   * to open the sheet for.
   *
   * The card says at the top whether the item was used or only shown: the two
   * read the same otherwise, and the table has to know which one happened.
   *
   * @param {object} [options]
   * @param {boolean} [options.used]   Posted by a use, which has been paid for.
   * @param {object|null} [options.spent]  What the use cost, from spendResources.
   */
  async postToChat({ rollMode, used = false, spent = null, results = [], consumable = null, ability = null, note = "", rolls = [] } = {}) {
    if (!requireActorActionPermission(this.actor)) return null;
    const enrichHTML = (html, options) => foundry.applications.ux.TextEditor.implementation.enrichHTML(html, options);
    const enrichOptions = { relativeTo: this, rollData: this.getRollData() };
    const { enrichedDescription, enrichedRequirement } = await prepareItemChatContent({
      description: this.system.description,
      requirement: requirementText(this.system.requirements ?? this.system.requirement),
      enrichHTML,
      cleanHTML: (html) => foundry.utils.cleanHTML(html),
      enrichOptions
    });
    const localizeKey = (table, key) => {
      const entry = LYRIAN[table]?.[key];
      const label = typeof entry === "string" ? entry : entry?.label;
      return label ? game.i18n.localize(label) : key;
    };
    const content = await foundry.applications.handlebars.renderTemplate(
      "systems/lyrian-chronicles/templates/chat/item-card.hbs",
      {
        item: this,
        actor: this.actor,
        system: this.system,
        used,
        useLabel: game.i18n.format(used ? "LYRIAN.Result.Uses" : "LYRIAN.Result.Shows", {
          name: this.actor?.name ?? game.user.name
        }),
        spentLabel: used ? spentSummary(spent) : "",
        results,
        throwOptions: consumable ? throwOptions(consumable.key) : null,
        abilityPart: ability ? abilityPart(this, ability) : null,
        note,
        typeLabel: game.i18n.localize(`TYPES.Item.${this.type}`),
        // A used one is gone already, and what one weighs doesn't matter then.
        stats: used && isConsumable(this) ? [{
          label: game.i18n.localize("LYRIAN.Consumable.Left"), value: Math.max(0, (Number(this.system.quantity) || 1) - 1)
        }] : itemChatStats(this, { localize: (key) => game.i18n.localize(key), localizeKey }),
        keywords: itemChatKeywords(this, { localizeKey }),
        enrichedDescription,
        enrichedRequirement
      }
    );

    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content,
      ...(rolls.length ? { rolls } : {}),
      ...(consumable || ability ? { flags: { "lyrian-chronicles": { ...(consumable ? { consumable } : {}), ...(ability ? { ability } : {}) } } } : {})
    };
    // Honour the user's current whisper setting so a GM can show one player a
    // monster ability without the rest of the table reading it.
    applyChatMode(messageData, rollMode ?? currentChatMode());
    return ChatMessage.create(messageData);
  }

  /**
   * Post a healing result with an apply button.
   *
   * The amount is carried in the message flags rather than read back out of
   * the rendered card, so editing the HTML cannot inflate what gets applied.
   */
  async postHealingCard(roll) {
    const healing = buildHealingPayload({
      actorUuid: this.actor?.uuid,
      itemUuid: this.uuid,
      itemName: this.name,
      roll
    });
    const content = await foundry.applications.handlebars.renderTemplate(
      "systems/lyrian-chronicles/templates/chat/healing-card.hbs",
      {
        item: this,
        actor: this.actor,
        healing,
        tooltip: await roll.getTooltip()
      }
    );

    const message = await ChatMessage.create(applyChatMode({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content,
      rolls: [roll],
      flags: { "lyrian-chronicles": { healing } }
    }, currentChatMode()));
    Hooks.callAll("lyrianHealingRolled", healing);
    return message;
  }
}
