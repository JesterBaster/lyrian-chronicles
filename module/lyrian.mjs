import { CONDITIONS, conditionLabel } from "./rules/conditions.mjs";
import { applyHitTo, untilText } from "./documents/ability-use.mjs";
import { applyAbilityFromCard, initializeAbilityRequests, isRefunded } from "./documents/ability-cards.mjs";
import { CONSUMABLE_EFFECTS, boostRecord } from "./rules/consumable-effects.mjs";
import { isConsumable } from "./rules/consumables.mjs";
import { BUILD_VERSION, isStaleBuild } from "./build.mjs";
import { initializeShops, openShopWindow } from "./trade/shop-service.mjs";
import { attackOutcome, postResultCard } from "./rules/result-card.mjs";
import { hasStrayHouseAbilities, missingBreakthroughAbilities } from "./rules/breakthrough-effects.mjs";
import { missingKeyAbilities } from "./rules/key-ability-grants.mjs";
import { canBlockPetrified, isPetrified } from "./rules/conditions.mjs";
import { LYRIAN } from "./config.mjs";
import { LyrianCharacter, LyrianNPC } from "./data/actor.mjs";
import {
  LyrianKeyword,
  LyrianWeapon,
  LyrianArmor,
  LyrianAbility,
  LyrianClass,
  LyrianBreakthrough,
  LyrianRace,
  LyrianEquipment,
  LyrianMonsterAbility,
  LyrianGear,
  LyrianInjury
} from "./data/item.mjs";
import { LyrianActor } from "./documents/actor.mjs";
import { LyrianItem } from "./documents/item.mjs";
import { LyrianCombat, LyrianCombatant } from "./documents/combat.mjs";
import { LyrianActorSheet } from "./sheets/actor-sheet.mjs";
import { LyrianItemSheet } from "./sheets/item-sheet.mjs";
import { runMigrations, stampNewWorld } from "../migrations/migrate.mjs";
import { LyrianAPI } from "./api.mjs";
import { initializeTrading } from "./trade/trade-service.mjs";
import { seedSystemPacks, resetSystemPacks } from "./content/seed-packs.mjs";
import { runCharacterCreation } from "./apps/character-creation.mjs";
import { registerIntegrations } from "./integrations/index.mjs";
import { registerChatRefund } from "./chat-refund.mjs";
import { resolveDefence } from "./rules/defence-resolution.mjs";
import { coveredBySalvo, resolvedAttackFlagUpdate } from "./rules/resolved-attacks.mjs";
import { boundedDamage, legitimateAttackProfile } from "./rules/attack-verification.mjs";
import { actorHeaderNeedsRefresh } from "./rules/sheet-refresh.mjs";
import { normalizeHealingAmount } from "./rules/healing.mjs";
import { againstDowned, coverGuardBonus } from "./rules/damage.mjs";
import { isCollapsed } from "./rules/collapsible.mjs";
import { modEffectSummary } from "./rules/mod-effects.mjs";
import {
  actionLockWarningKey,
  initializeActionTransactions, noteActionAuthority,
  runExclusiveActorAction
} from "./rules/action-transactions.mjs";

const SYSTEM_ID = "lyrian-chronicles";

/* -------------------------------------------- */
/*  Initialisation                               */
/* -------------------------------------------- */

Hooks.once("init", function () {
  console.log("Lyrian Chronicles | Initialising system");

  game.lyrian = {
    LyrianActor,
    LyrianItem,
    config: LYRIAN,
    rollItemMacro,
    // Public surface for third-party modules. See module/api.mjs.
    api: LyrianAPI,
    seedSystemPacks,
    resetSystemPacks,
    runCharacterCreation
  };

  CONFIG.LYRIAN = LYRIAN;

  // Optional module integrations. Each waits on a hook only its module fires,
  // so this is inert on a table that has installed none of them.
  registerIntegrations();

  // Right-click an ability's card to refund that use.
  registerChatRefund();

  // Documents.
  CONFIG.Actor.documentClass = LyrianActor;
  CONFIG.Item.documentClass = LyrianItem;
  CONFIG.Combat.documentClass = LyrianCombat;
  CONFIG.Combatant.documentClass = LyrianCombatant;

  // Data models, keyed to the subtypes declared in system.json.
  CONFIG.Actor.dataModels = {
    character: LyrianCharacter,
    npc: LyrianNPC,
    monster: LyrianNPC
  };

  CONFIG.Item.dataModels = {
    keyword: LyrianKeyword,
    weapon: LyrianWeapon,
    armor: LyrianArmor,
    ability: LyrianAbility,
    class: LyrianClass,
    breakthrough: LyrianBreakthrough,
    race: LyrianRace,
    equipment: LyrianEquipment,
    monsterAbility: LyrianMonsterAbility,
    gear: LyrianGear,
    injury: LyrianInjury
  };

  // Initiative: 1d4 + Agility, adjusted by armour.
  CONFIG.Combat.initiative = {
    formula: "1d4 + @initiative.value",
    decimals: 0
  };

  // Custom conditions on top of the core set.
  // Core's own "Stunned" is only an icon, and would sit beside ours.
  const doubled = CONFIG.statusEffects.findIndex?.((status) => status.id === "stun") ?? -1;
  if (doubled >= 0) CONFIG.statusEffects.splice(doubled, 1);
  for (const status of LYRIAN.statusEffects) {
    if (!CONFIG.statusEffects.find((s) => s.id === status.id)) {
      CONFIG.statusEffects.push(status);
    }
  }

  registerSheets();
  registerHandlebarsHelpers();
  registerSettings();

  return preloadTemplates();
});

/* -------------------------------------------- */
/*  Live actor-sheet refresh                     */
/* -------------------------------------------- */

/**
 * ApplicationV2 sheets do not consistently repaint the persistent header
 * after a resource update arrives from a chat-card action. Refresh only that
 * part on every client that currently has the affected Actor sheet open.
 */
Hooks.on("updateActor", (actor, changes) => {
  if (!actorHeaderNeedsRefresh(changes)) return;
  const sheet = actor._sheet;
  if (!sheet?.rendered) return;
  void sheet.render({ parts: ["header"] });
});

/* -------------------------------------------- */

function registerSheets() {
  const { Actors, Items } = foundry.documents.collections;
  const { DocumentSheetConfig } = foundry.applications.apps;

  try {
    DocumentSheetConfig.unregisterSheet(Actor, "core", foundry.applications.sheets.ActorSheetV2);
    DocumentSheetConfig.unregisterSheet(Item, "core", foundry.applications.sheets.ItemSheetV2);
  } catch (err) {
    console.warn("Lyrian Chronicles | Could not unregister a core sheet", err);
  }

  Actors.registerSheet(SYSTEM_ID, LyrianActorSheet, {
    types: ["character", "npc", "monster"],
    makeDefault: true,
    label: "LYRIAN.SheetLabel.Actor"
  });

  Items.registerSheet(SYSTEM_ID, LyrianItemSheet, {
    makeDefault: true,
    label: "LYRIAN.SheetLabel.Item"
  });
}

/* -------------------------------------------- */

function registerSettings() {
  game.settings.register(SYSTEM_ID, "autoApplyGuard", {
    name: "LYRIAN.Settings.AutoApplyGuard.Name",
    hint: "LYRIAN.Settings.AutoApplyGuard.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(SYSTEM_ID, "announceExpSpending", {
    name: "LYRIAN.Settings.AnnounceExpSpending.Name",
    hint: "LYRIAN.Settings.AnnounceExpSpending.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(SYSTEM_ID, "craftingConsumesMaterials", {
    name: "LYRIAN.Settings.CraftingConsumesMaterials.Name",
    hint: "LYRIAN.Settings.CraftingConsumesMaterials.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(SYSTEM_ID, "startingClim", {
    name: "LYRIAN.Settings.StartingClim.Name",
    hint: "LYRIAN.Settings.StartingClim.Hint",
    scope: "world",
    config: true,
    type: Number,
    default: LYRIAN.progression.startingClim
  });

  game.settings.register(SYSTEM_ID, "craftingPlayerProjects", {
    name: "LYRIAN.Settings.CraftingPlayerProjects.Name",
    hint: "LYRIAN.Settings.CraftingPlayerProjects.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(SYSTEM_ID, "contentSeedVersion", {
    scope: "world",
    config: false,
    type: String,
    default: ""
  });

  game.settings.register(SYSTEM_ID, "autoSeedContent", {
    name: "LYRIAN.Settings.AutoSeed.Name",
    hint: "LYRIAN.Settings.AutoSeed.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  // Tracks the last version whose migrations have run in this world.
  game.settings.register(SYSTEM_ID, "lastMigration", {
    scope: "world",
    config: false,
    type: String,
    default: ""
  });

  game.settings.register(SYSTEM_ID, "enforceOncePerRound", {
    name: "LYRIAN.Settings.OncePerRound.Name",
    hint: "LYRIAN.Settings.OncePerRound.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
}

/* -------------------------------------------- */

async function preloadTemplates() {
  const paths = [
    "actor/header",
    "actor/tab-main",
    "actor/tab-skills",
    "actor/tab-proficiencies",
    "actor/tab-abilities",
    "actor/tab-inventory",
    "actor/tab-crafting",
    "actor/tab-progression",
    "actor/tab-biography",
    "actor/tab-setup",
    "apps/character-creation",
    "item/header",
    "item/body",
    "item/description",
    "chat/attack-card",
    "chat/check-card",
    "chat/craft-card",
    "chat/healing-card",
    "chat/item-card",
    "chat/result-card",
    "chat/shop-card",
    "chat/trade-card",
    "apps/shop",
    "apps/trade-offer",
    "apps/trade-review"
  ].map((p) => `systems/${SYSTEM_ID}/templates/${p}.hbs`);

  return foundry.applications.handlebars.loadTemplates(paths);
}

/* -------------------------------------------- */

function registerHandlebarsHelpers() {
  Handlebars.registerHelper("lyrianSigned", (value) => {
    const n = Number(value) || 0;
    return n >= 0 ? `+${n}` : `${n}`;
  });

  Handlebars.registerHelper("lyrianLocalizeKey", (table, key) => {
    const entry = CONFIG.LYRIAN[table]?.[key];
    const label = typeof entry === "string" ? entry : entry?.label;
    return label ? game.i18n.localize(label) : key;
  });

  // Emits the `open` attribute, so a section renders already folded rather
  // than flashing open and snapping shut once a render hook runs.
  Handlebars.registerHelper("lyrianSectionOpen", (scope, id) => {
    const state = game.user?.getFlag(SYSTEM_ID, "collapsedSections") ?? {};
    return isCollapsed(state, scope, id) ? "" : "open";
  });

  if (!Handlebars.helpers.array) {
    Handlebars.registerHelper("array", (...args) => args.slice(0, -1));
  }
  if (!Handlebars.helpers.concat) {
    Handlebars.registerHelper("concat", (...args) => args.slice(0, -1).join(""));
  }
  if (!Handlebars.helpers.eq) {
    Handlebars.registerHelper("eq", (a, b) => a === b);
  }
  if (!Handlebars.helpers.lt) {
    Handlebars.registerHelper("lt", (a, b) => a < b);
  }

  Handlebars.registerHelper("lyrianPercent", (value, max) => {
    const v = Number(value) || 0;
    const m = Number(max) || 1;
    return Math.clamp(Math.round((v / m) * 100), 0, 100);
  });

  Handlebars.registerHelper("lyrianInstalledMods", (mods, targetId) =>
    Array.from(mods ?? []).filter((mod) =>
      mod.getFlag("lyrian-chronicles", "installedMod")?.targetItemId === targetId));

  Handlebars.registerHelper("lyrianModSlot", (mod) =>
    mod?.getFlag("lyrian-chronicles", "installedMod")?.slot ?? "");

  // What the system applies for an installed Mod on its own, or "" if nothing.
  Handlebars.registerHelper("lyrianModEffect", (mod) =>
    modEffectSummary(mod, (key) => game.i18n.localize(key)));
}

/* -------------------------------------------- */
/*  Chat card interactivity                      */
/* -------------------------------------------- */

Hooks.on("renderChatMessageHTML", (message, html) => {
  html.querySelectorAll("[data-lyrian-action]").forEach((button) => {
    button.addEventListener("click", (event) => onChatAction(event, message));
  });
});

/**
 * A condition put on or taken off with the token's status icons is the same
 * condition: the icon and what it does stay together. One with an X needs a
 * number, so its icon alone only marks it, as does one that changes none.
 */
Hooks.on("createActiveEffect", (effect, options, userId) => {
  const actor = effect.parent;
  if (userId !== game.user.id || !actor?.addCondition) return;
  for (const id of effect.statuses ?? []) {
    const rules = CONDITIONS[id];
    if (!(rules?.changes || rules?.half || rules?.caps || rules?.tick) || rules.x || (actor.system.boosts ?? []).some((boost) => boost.condition === id)) continue;
    actor.addCondition(id).catch((error) => console.error("Lyrian Chronicles | condition", error));
  }
});
Hooks.on("deleteActiveEffect", (effect, options, userId) => {
  const actor = effect.parent;
  if (userId !== game.user.id || !actor?.endBoosts) return;
  for (const id of effect.statuses ?? []) {
    if (!(actor.system.boosts ?? []).some((boost) => boost.condition === id)) continue;
    actor.endBoosts("", { condition: id }).catch((error) => console.error("Lyrian Chronicles | condition", error));
  }
});

/**
 * Apply a rolled healing amount to every controlled token.
 *
 * The amount comes from the message flags rather than the rendered card, so a
 * client cannot inflate it by editing the HTML. Ownership is still checked per
 * actor, and applyHealing itself caps at maximum HP.
 */
async function applyHealingFromCard(healing, messageId) {
  const amount = normalizeHealingAmount(healing.total);
  if (!amount) return;

  // Two tokens of one linked character are still one person to heal.
  const targets = [...new Map(canvas.tokens.controlled.filter((token) => token.actor)
    .map((token) => [token.actor.uuid, token])).values()];
  if (!targets.length) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoTargetSelected"));
  }

  for (const token of targets) {
    const actor = token.actor;
    if (!game.user.isGM && !actor.isOwner) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", { name: actor.name }));
      continue;
    }
    // Once per creature per card, recorded on the creature like an attack is.
    const action = await runExclusiveActorAction(actor, async () => {
      const resolved = actor.getFlag(SYSTEM_ID, "resolvedAttacks") ?? {};
      if (resolved[messageId]) return { duplicate: true };
      await actor.update(resolvedAttackFlagUpdate({
        systemId: SYSTEM_ID, resolved, messageId, value: { healing: amount, at: Date.now() }
      }));
      const before = actor.system.hp.value;
      return { recovered: Math.max(0, await actor.applyHealing(amount) - before) };
    });
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
      continue;
    }
    if (action.value?.duplicate) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.HealingResolved", { name: actor.name }));
      continue;
    }
    await postResultCard({ actor, outcome: "healed", source: healing.itemName ?? "", amount: action.value?.recovered ?? 0 });
  }
}

/**
 * What a thrown flask does to those it hit: the tokens targeted when it was
 * used, or the ones selected now. The numbers come from the rules table, never
 * from the card.
 */
async function applyConsumableFromCard({ key = "", name = "", targets = [], actorUuid = "" }, defence, messageId) {
  const effect = CONSUMABLE_EFFECTS[key]?.throw;
  if (!effect) return;
  // Whoever ends their turn in the fire now, not everyone it was thrown at.
  const tokens = targets.length && !effect.later ? (await Promise.all(targets.map((uuid) => fromUuid(uuid)))).filter(Boolean)
    : canvas.tokens.controlled.map((token) => token.document);
  const actors = [...new Map(tokens.filter((token) => token.actor).map((token) => [token.actor.uuid, token.actor])).values()];
  if (!actors.length) return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoTargetSelected"));

  const block = defence === "block" && effect.damage && !effect.fullPierce;
  for (const actor of actors) {
    if (!game.user.isGM && !actor.isOwner) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", { name: actor.name }));
      continue;
    }
    const action = await runExclusiveActorAction(actor, async () => {
      const resolved = actor.getFlag(SYSTEM_ID, "resolvedAttacks") ?? {};
      // Fire and webs catch the same creature again on a later turn.
      if (!effect.later && resolved[messageId]) return { duplicate: true };
      if (block && !(await actor.spendResources({ rp: 1 }))) return { cancelled: true };
      await actor.update(resolvedAttackFlagUpdate({
        systemId: SYSTEM_ID, resolved, messageId, value: { consumable: key, at: Date.now() }
      }));
      const result = effect.damage
        ? await actor.applyDamage(effect.damage, { defence: block ? "block" : "none", fullPierce: Boolean(effect.fullPierce), fallenLater: true })
        : null;
      // "If the damage is reduced to 0, then the effect is negated."
      const takesHold = !effect.damage || !effect.ifDamaged || result.dealt > 0;
      const notes = [];
      if (effect.condition && takesHold) {
        const source = actorUuid ? await fromUuid(actorUuid) : null;
        const until = effect.until ?? "manual";
        const held = await actor.addCondition(effect.condition, { value: effect.value ?? 0, until, source, from: name });
        if (held) {
          notes.push(game.i18n.format("LYRIAN.Ability.EffectLine", {
            effect: `${game.i18n.localize(conditionLabel(effect.condition))}${effect.value ? ` ${effect.value}` : ""}`,
            when: untilText({ until: effect.condition === "dazed" ? "nextTurnEnd" : until, sourceName: source?.name })
          }));
        }
      }
      if (effect.lasting && takesHold) {
        await actor.addBoost(boostRecord({ key, name, lasting: effect.lasting }));
        notes.push(game.i18n.localize("LYRIAN.Consumable.StaysOn"));
      }
      await postResultCard({
        actor, outcome: block ? "blocked" : "hit", source: name, amount: result ? result.dealt : null,
        absorbed: result?.absorbed ?? 0, guard: result?.guardUsed ?? 0, rpCost: block ? 1 : 0, note: notes.join(" · ")
      });
      if (result?.fallen) await postResultCard({ actor, ...result.fallen });
      return { resolved: true };
    });
    if (!action.started) ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    else if (action.value?.duplicate) ui.notifications.warn(game.i18n.format("LYRIAN.Warn.AttackResolved", { name: actor.name }));
  }
}

/**
 * A poisoned hit that dealt damage used up one of the poison's hits. Only for
 * somebody who may change the attacker's weapon; a defending player may not.
 */
async function usePoison(attack) {
  const uuid = attack?.weaponUuid ?? attack?.sourceUuid;
  const weapon = uuid ? await fromUuid(uuid) : null;
  const { name = "", hitsRemaining = 0 } = weapon?.system?.poison ?? {};
  if (weapon?.type !== "weapon" || !weapon.isOwner || !name || !(hitsRemaining > 0)) return;
  await weapon.update({
    "system.poison.hitsRemaining": hitsRemaining - 1, ...(hitsRemaining === 1 ? { "system.poison.name": "" } : {})
  });
}

/** "Longsword · Heavy Attack", for the card that answers it. */
function attackLabel(attack) {
  const type = LYRIAN.attackTypes[attack.attackType]?.label;
  return [attack.itemName, type ? game.i18n.localize(type) : ""].filter(Boolean).join(" · ");
}

/**
 * Resolve the defender's reaction and apply damage from an attack card.
 */
async function onChatAction(event, message) {
  event.preventDefault();
  const button = event.currentTarget;
  const action = button.dataset.lyrianAction;
  const flags = message.flags[SYSTEM_ID] ?? {};

  if (action === "applyHealing") return applyHealingFromCard(flags.healing ?? {}, message.id);
  if (action === "openShop") {
    return openShopWindow({ shop: await fromUuid(flags.shop ?? ""), actor: game.user.character });
  }
  // The cost went back, so what it paid for doesn't happen any more.
  if (["applyAbility", "applyHealing", "applyDamage"].includes(action) && isRefunded(message)) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Refund.CardRefunded"));
  }
  if (action === "applyAbility") return applyAbilityFromCard(message, button.dataset.defence);
  if (action === "applyConsumable") return applyConsumableFromCard(flags.consumable ?? {}, button.dataset.defence, message.id);
  if (action !== "applyDamage") return;

  const defence = ["none", "dodge", "block"].includes(button.dataset.defence)
    ? button.dataset.defence
    : "none";
  const attack = flags.attack ?? {};
  const targetIndex = button.dataset.targetIndex;
  const indexedTarget = targetIndex === undefined ? null : attack.targets?.[Number(targetIndex)];

  let defenders = [];
  if (indexedTarget) {
    // The token may be gone by now; a linked character is still there.
    const document = (indexedTarget.tokenUuid ? await fromUuid(indexedTarget.tokenUuid) : null)
      ?? (indexedTarget.actorUuid ? await fromUuid(indexedTarget.actorUuid) : null);
    const actor = document?.actor ?? document;
    // Cover is read off the token now, as the card's hit was: the card only
    // recorded the total Guard, not how much of it the cover gave.
    const cover = document?.actor ? (document.getFlag?.(SYSTEM_ID, "cover") ?? "none") : "none";
    if (actor) defenders = [{ actor, target: indexedTarget, cover }];
  } else {
    const attackerDocument = attack.actorUuid ? await fromUuid(attack.actorUuid) : null;
    const attacker = attackerDocument?.actor ?? attackerDocument;
    defenders = canvas.tokens.controlled
      .filter((token) => token.actor)
      .map((token) => {
        const cover = token.document?.getFlag(SYSTEM_ID, "cover") ?? "none";
        const values = token.actor.getDefencesAgainst({ cover, attacker });
        return {
          actor: token.actor,
          cover,
          target: {
            actorUuid: token.actor.uuid,
            tokenUuid: token.document.uuid,
            evasion: values.evasion,
            dodgeEvasion: values.dodgeEvasion,
            untargetable: values.untargetable,
            hit: !values.untargetable &&
              (attack.sureHit || values.downed || attack.accuracy?.total >= values.evasion)
          }
        };
      });
  }

  if (!defenders.length) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoTargetSelected"));
  }

  for (const { actor, target, cover } of defenders) {
    if (!game.user.isGM && !actor.isOwner) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", { name: actor.name }));
      continue;
    }

    const resolution = await runExclusiveActorAction(actor, async () => {
      // Re-read inside the active-GM lock. Another browser may have resolved
      // this card while this client was waiting for the authority response.
      const resolved = actor.getFlag(SYSTEM_ID, "resolvedAttacks") ?? {};
      if (resolved[message.id]) return { duplicate: true };

      // "All attacks against you automatically hit and you cannot take any actions."
      const petrified = isPetrified(actor);
      if (petrified && defence !== "none" && !(defence === "block" && canBlockPetrified(actor))) {
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.Petrified", { name: actor.name }));
        return { cancelled: true };
      }

      // Checked now, not when the card was rolled: the target may have gone
      // down since. Full cover still wins; a downed target behind it is unseen.
      const downed = againstDowned({
        downed: Boolean(actor.statuses?.has?.("downed")),
        sureHit: attack.sureHit,
        // Lockstep and Offstep always reach the base Evasion, also for somebody
        // selected after the roll. Full cover still wins.
        hit: target.hit || petrified || Boolean(actor.statuses?.has?.("offstep"))
          || Array.from(attack.keywords ?? []).some((key) => /^lockstep$/i.test(key))
      });
      const outcome = resolveDefence({
        defence,
        attackTotal: attack.accuracy?.total,
        sureHit: downed.sureHit,
        originalHit: downed.hit,
        untargetable: target.untargetable,
        dodgeEvasion: target.dodgeEvasion,
        evasion: target.evasion ?? null,
        lockOn: attack.keywords?.includes?.("lockOn"),
        trickAttack: attack.keywords?.includes?.("trickAttack")
      });
      // Salvo: the reaction paid for against one attack covers the others.
      if (coveredBySalvo({ resolved, salvo: attack.salvo, defence })) outcome.rpCost = 0;
      const verifiedAttack = outcome.hits
        ? await legitimateAttackProfile({ attack })
        : null;
      if (outcome.hits && !verifiedAttack && !game.user.isGM) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.AttackSourceUnverified"));
        return { cancelled: true };
      }

      if (outcome.rpCost && !(await actor.spendResources({ rp: outcome.rpCost }))) {
        return { cancelled: true };
      }

      // Store the claim on the defender and explicitly delete old keys.
      // Foundry merges flag objects, so setFlag alone cannot prune omitted entries.
      await actor.update(resolvedAttackFlagUpdate({
        systemId: SYSTEM_ID,
        resolved,
        messageId: message.id,
        value: { defence, at: Date.now(), ...(attack.salvo ? { salvo: attack.salvo } : {}) }
      }));

      if (!outcome.hits) {
        await postResultCard({
          actor, from: message, outcome: attackOutcome({ ...outcome, defence }), source: attackLabel(attack), rpCost: outcome.rpCost
        });
        return { resolved: true };
      }

      const claimedDamage = attack.damage?.total ?? flags.damage ?? 0;
      let damage = claimedDamage;
      let blockRoll = null;
      let pierce = {
        fullPierce: Boolean(flags.fullPierce),
        halfPierce: Boolean(flags.halfPierce),
        pinpoint: flags.pinpoint ?? 0
      };

      if (verifiedAttack) {
        const bounded = boundedDamage({ claimed: claimedDamage, ceiling: verifiedAttack.ceiling });
        damage = bounded.amount;
        pierce = verifiedAttack.pierce;
        // Honest, but the attacker's bonus ended before this was answered: a
        // GM's own card keeps its number, and otherwise the table is told.
        if (bounded.clamped && message.author?.isGM) damage = claimedDamage;
        else if (bounded.clamped) {
          ui.notifications.info(game.i18n.format("LYRIAN.Warn.DamageLowered", { claimed: claimedDamage, damage: bounded.amount }));
          console.warn("Lyrian Chronicles | Rejected forged attack damage", {
            messageId: message.id,
            actorUuid: attack.actorUuid,
            sourceUuid: attack.sourceUuid,
            claimed: claimedDamage,
            ceiling: verifiedAttack.ceiling
          });
        }

        // Blocking prevents a critical hit. Re-roll only the verified source formula.
        if (defence === "block" && attack.damage?.maximised) {
          blockRoll = await new Roll(verifiedAttack.formula, verifiedAttack.rollData).evaluate({ maximize: verifiedAttack.maximize });
          damage = blockRoll.total;
        }
      } else if (defence === "block" && attack.damage?.maximised && attack.damage.formula) {
        // GM-only compatibility fallback for cards whose source no longer resolves.
        const source = attack.sourceUuid ? await fromUuid(attack.sourceUuid) : null;
        const attacker = attack.actorUuid ? await fromUuid(attack.actorUuid) : null;
        const rollData = source?.getRollData?.() ?? attacker?.getRollData?.() ?? {};
        blockRoll = await new Roll(attack.damage.formula, rollData).evaluate();
        damage = blockRoll.total;
      }

      if (downed.fullPierce) pierce = { ...pierce, fullPierce: true };

      const result = await actor.applyDamage(damage, {
        defence,
        ...pierce,
        coverGuard: coverGuardBonus(LYRIAN.cover, cover),
        fallenLater: true
      });

      // Blocking a crit rolls fresh damage, and that roll decided how much the
      // blocker took. It was evaluated and thrown away: the table never saw the
      // dice, and a 3D dice module had nothing to animate because the message
      // carried no roll. Attaching it fixes both.
      await postResultCard({
        actor, from: message,
        outcome: attackOutcome({ ...outcome, defence }),
        source: attackLabel(attack),
        amount: result.dealt,
        absorbed: result.absorbed,
        guard: result.guardUsed,
        rpCost: outcome.rpCost,
        critBlocked: Boolean(blockRoll),
        rolls: blockRoll ? [blockRoll] : []
      });
      if (result.fallen) await postResultCard({ actor, from: message, ...result.fallen });
      if (result.dealt > 0) await usePoison(attack);
      // Conditions and the rest an ability's attack brings.
      if (attack.use) await applyHitTo(actor, attack, result.dealt, message);
      return { resolved: true };
    });

    if (!resolution.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(resolution.reason)));
      continue;
    }
    if (resolution.value?.duplicate) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.AttackResolved", { name: actor.name }));
      continue;
    }
    // Without a target the button is shared: the next defender needs it too.
    if (resolution.value?.resolved && indexedTarget) button.disabled = true;
  }
}

/* -------------------------------------------- */
/*  Hotbar macros                                */
/* -------------------------------------------- */

Hooks.on("createCombatant", (combatant) => {
  if (game.users.activeGM?.id === game.user.id) return combatant.parent?.welcome?.(combatant);
});

Hooks.on("deleteCombatant", (combatant) => {
  if (game.users.activeGM?.id === game.user.id) return combatant.parent?.farewell?.(combatant);
});

Hooks.on("hotbarDrop", (bar, data, slot) => {
  if (data.type !== "Item") return;
  createItemMacro(data, slot);
  return false;
});

for (const hook of ["createItem", "updateItem", "deleteItem"]) {
  // The user id is the last argument of all three hooks. Every connected
  // client receives them, so without this check the GM and the owning player
  // both reconciled the same change, created the same features twice, and an
  // observer's client tried writes it had no permission for.
  Hooks.on(hook, async (item, ...args) => {
    if (args.at(-1) !== game.user.id) return;
    // A character import swaps every item at once and syncs once at the end;
    // syncing per item would run on a half-replaced character.
    if (args.at(-2)?.lyrianCharacterImport) return;
    if (!item.actor || !["race", "class", "breakthrough"].includes(item.type)) return;
    try {
      await item.actor.syncProgressionFeatures();
    } catch (err) {
      // A hook handler's rejection has nobody to catch it, so a sync that
      // races a deletion surfaced as an uncaught error with a stack pointing
      // here rather than at what actually failed. Reconciliation is
      // best-effort and runs again on the next change; report and carry on.
      console.error(`Lyrian Chronicles | Progression sync failed for ${item.actor.name}`, err);
    }
  });
}

async function createItemMacro(data, slot) {
  const item = await Item.implementation.fromDropData(data);
  if (!item?.parent) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.MacroOwnedOnly"));
  }

  const command = `game.lyrian.rollItemMacro("${item.uuid}");`;
  let macro = game.macros.find((m) => m.name === item.name && m.command === command);
  if (!macro) {
    macro = await Macro.create({
      name: item.name,
      type: "script",
      img: item.img,
      command,
      flags: { [SYSTEM_ID]: { itemMacro: true } }
    });
  }
  game.user.assignHotbarMacro(macro, slot);
}

async function rollItemMacro(itemUuid) {
  const item = await fromUuid(itemUuid);
  if (!item) return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.MacroMissing"));
  if (item.type === "weapon") return item.rollAttack("light");
  if (item.type === "ability" || item.type === "monsterAbility") return item.rollAbility();
  if (item.actor && isConsumable(item)) return item.actor.useConsumable(item.id);
  return item.postToChat();
}

/* -------------------------------------------- */

Hooks.once("ready", async function () {
  console.log("Lyrian Chronicles | Ready");
  initializeActionTransactions({
    socket: game.socket,
    users: () => game.users,
    user: () => game.user,
    resolveUuid: (uuid) => fromUuid(uuid)
  });
  Hooks.on("userConnected", () => noteActionAuthority());
  initializeTrading();
  initializeShops();
  initializeAbilityRequests();
  if (isStaleBuild(game.system.version)) {
    const text = game.i18n.format("LYRIAN.Warn.StaleBuild", { running: BUILD_VERSION, installed: game.system.version });
    console.error(`Lyrian Chronicles | ${text}`);
    ui.notifications.error(text, { permanent: true });
  }

  // Refresh the official source documents first. Migrations can then hydrate
  // older owned race items from the current compendium schema.
  //
  // The two are isolated on purpose. Seeding refreshes content; migrations
  // repair schema. seedSystemPacks throws outright when the content index is
  // missing, and that rejection used to escape the hook — so the world was
  // left un-migrated with nothing but a console trace to explain why.
  // Decided before anything is written: a character made while the packs fill
  // would otherwise make a new world look like an old one to be migrated.
  // One GM does all of this. Two at once re-locked each other's packs half
  // way, made the same entries twice and converted the same equipment twice.
  // Nor one whose browser runs older files: it would mark work done that it
  // doesn't know about.
  let prepared = false;
  const prepareWorld = async () => {
    if (prepared || game.users.activeGM?.id !== game.user.id || isStaleBuild(game.system.version)) return;
    prepared = true;
    await stampNewWorld(SYSTEM_ID, game.system.version);
    if (game.settings.get(SYSTEM_ID, "autoSeedContent")) {
      try {
        await seedSystemPacks();
      } catch (err) {
        console.error("Lyrian Chronicles | Seeding compendium content failed", err);
        ui.notifications.error(game.i18n.localize("LYRIAN.Seed.Failed"), { permanent: true });
      }
    }

    try {
      await runMigrations(SYSTEM_ID, game.system.version);
    } catch (err) {
      // Each migration already reports its own failure and stops. This catches
      // anything that goes wrong around the loop rather than inside it.
      console.error("Lyrian Chronicles | Migration run failed", err);
      ui.notifications.error(game.i18n.localize("LYRIAN.Migration.Interrupted"), { permanent: true });
    }
  };
  await prepareWorld();
  // The GM who should have done it may leave before it is done. What is done
  // already is skipped.
  Hooks.on("userConnected", (user, connected) => { if (!connected) return prepareWorld(); });

  // Breakthroughs and classes taken before they gave their abilities, and
  // Demons given every house's: catch up once.
  if (game.users.activeGM?.id === game.user.id) {
    for (const actor of game.actors) {
      if (actor.type !== "character" || !(
        missingBreakthroughAbilities(actor.items) || missingKeyAbilities(actor.items) || hasStrayHouseAbilities(actor.items))) continue;
      try {
        await actor.syncProgressionFeatures();
      } catch (err) {
        console.error(`Lyrian Chronicles | Progression sync failed for ${actor.name}`, err);
      }
    }
  }
});
