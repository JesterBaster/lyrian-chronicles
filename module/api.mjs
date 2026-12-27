import { abilityEffect } from "./rules/ability-effects.mjs";
import { cheapestCost, missingFor } from "./documents/ability-use.mjs";
import { usedThisRound } from "./rules/ability-sections.mjs";
import { LYRIAN } from "./config.mjs";
import { parseMonsterAttackProfile } from "./rules/monster-attack.mjs";
import { evaluateItemRequirements } from "./rules/requirements.mjs";
import { availableUniversalAttacks } from "./rules/universal-attack.mjs";

/**
 * Public API for modules such as Automated Animations, Token Action HUD,
 * Sequencer and Dice So Nice.
 *
 * Everything here is a stability promise: names and payload shapes will not
 * change without a major version bump and a deprecation warning. Internals are
 * free to move around underneath.
 *
 * Reachable as `game.lyrian.api`.
 */
export const LyrianAPI = {
  version: "1.0",

  /* -------------------------------------------- */
  /*  Vocabulary                                   */
  /* -------------------------------------------- */

  /** Attack types a module can key animations to. */
  get attackTypes() {
    return Object.keys(LYRIAN.attackTypes);   // light, heavy, precise
  },

  /** Defensive reactions a defender can take. */
  get defenceReactions() {
    return Object.keys(LYRIAN.defenceReactions);   // none, dodge, block
  },

  get damageTypes() { return Object.keys(LYRIAN.damageTypes); },
  get weaponGroups() { return Object.keys(LYRIAN.weaponGroups); },
  get abilityKeywords() { return Object.keys(LYRIAN.abilityKeywords); },

  /* -------------------------------------------- */
  /*  Querying actors                              */
  /* -------------------------------------------- */

  /**
   * Everything a HUD needs to build a button bar, in one call.
   * @param {Actor} actor
   */
  getActionSet(actor) {
    if (!actor) return null;
    const weapons = actor.items.filter((i) => i.type === "weapon");
    const heldWeaponIds = new Set(
      (actor.system.equipment?.weapons ?? []).map((weapon) => weapon.id));
    const abilities = actor.items.filter((i) => ["ability", "monsterAbility"].includes(i.type));
    const universalAttacks = availableUniversalAttacks({
      actorType: actor.type,
      attackTypes: LYRIAN.attackTypes,
      apTotal: actor.system.ap.total,
      allowed: Boolean(actor.usesUniversalAttacks)
    });
    // With the stat block off its printed attacks are off too.
    const monsterAttacks = (actor.type === "npc" || actor.type === "monster") && actor.system.official?.enabled
      ? ["light", "heavy"].flatMap((type) => {
          const sourceProfile = actor.system.official?.[`${type}Attack`] ?? "";
          const profile = parseMonsterAttackProfile(sourceProfile);
          if (!profile) return [];
          const apCost = LYRIAN.attackTypes[type].ap;
          return [{
            type,
            sourceProfile,
            accuracy: profile.accuracy + (actor.statblockAccuracyShift ?? 0),
            damageFormula: profile.damageFormula,
            apCost,
            affordable: actor.system.ap.total >= apCost
          }];
        })
      : [];

    return {
      resources: {
        ap: { value: actor.system.ap.value, max: actor.system.ap.max, temp: actor.system.ap.temp },
        rp: { value: actor.system.rp.value, max: actor.system.rp.max, temp: actor.system.rp.temp },
        mana: { value: actor.system.mana.value, max: actor.system.mana.max, temp: actor.system.mana.temp },
        hp: { value: actor.system.hp.value, max: actor.system.hp.max, temp: actor.system.hp.temp }
      },
      attacks: weapons.map((w) => ({
        itemId: w.id,
        uuid: w.uuid,
        name: w.name,
        img: w.img,
        equipped: w.system.equipped,
        // Equipped says it is ready to hand; held says a hand is actually on it.
        held: heldWeaponIds.has(w.id),
        group: w.system.group,
        ranged: w.system.isRanged,
        range: w.system.range,
        types: Object.entries(LYRIAN.attackTypes).map(([key, profile]) => ({
          type: key,
          apCost: profile.ap,
          affordable: actor.system.ap.total >= profile.ap
        }))
      })),
      universalAttacks,
      monsterAttacks,
      abilities: abilities.map((a) => ({
        itemId: a.id,
        uuid: a.uuid,
        name: a.name,
        img: a.img,
        timing: a.system.timing,
        keywords: Array.from(a.system.keywords ?? []),
        cost: { ap: a.system.apCost, rp: a.system.rpCost, mana: a.system.manaCost },
        available: (a.system.isRapid || !usedThisRound(a, actor.items))
          && !(a.system.isSecretArt && actor.system.encounter?.secretArtUsed),
        affordable: !missingFor(actor, cheapestCost(a, abilityEffect(a)))
      })),
      skills: Object.keys(LYRIAN.skills).map((key) => ({
        key,
        label: game.i18n.localize(LYRIAN.skills[key].label),
        total: actor.system.skills?.[key]?.total ?? 0
      })),
      // The stat tables name the keys; the actor stores their values under
      // `stats` and `subStats`. Both are flattened here because a caller
      // rolling a check does not care which table a key came from.
      stats: [
        ...Object.keys(LYRIAN.mainStats).map((key) => ({
          key,
          label: game.i18n.localize(LYRIAN.mainStats[key]),
          main: true,
          total: actor.system.stats?.[key]?.total ?? 0
        })),
        ...Object.keys(LYRIAN.subStats).map((key) => ({
          key,
          label: game.i18n.localize(LYRIAN.subStats[key]),
          main: false,
          total: actor.system.subStats?.[key]?.total ?? 0
        }))
      ],
      artisan: Object.keys(LYRIAN.artisanSkills).map((key) => ({
        key,
        label: game.i18n.localize(LYRIAN.artisanSkills[key]),
        total: actor.system.artisan?.[key]?.total ?? 0
      })),
      gathering: Object.keys(LYRIAN.gatheringSkills).map((key) => ({
        key,
        label: game.i18n.localize(LYRIAN.gatheringSkills[key]),
        total: actor.system.gathering?.[key]?.total ?? 0
      })),
      // What a move costs and how far it goes, for a ruler or a HUD that wants
      // to say whether the token can still get there.
      movement: {
        speed: actor.system.movement?.total ?? 0,
        fly: actor.system.movement?.fly ?? 0,
        swim: actor.system.movement?.swim ?? 0
      },
      defences: {
        evasion: actor.system.evasion,
        dodgeEvasion: actor.system.dodgeEvasion,
        guard: actor.system.guard,
        blockGuard: actor.system.blockGuard,
        potency: actor.system.potency,
        save: actor.system.save
      }
    };
  },

  /* -------------------------------------------- */
  /*  Performing actions                           */
  /* -------------------------------------------- */

  /**
   * Roll an attack. Resolves to the same payload broadcast on `lyrianAttack`.
   * @param {Actor} actor
   * @param {string} itemId
   * @param {"light"|"heavy"|"precise"} attackType
   * @param {object} [options]
   * @param {boolean} [options.free]  Skip the AP cost.
   */
  async rollAttack(actor, itemId, attackType = "light", options = {}) {
    const item = actor?.items.get(itemId);
    if (!item) throw new Error(`Lyrian API: no item ${itemId} on ${actor?.name}`);
    return item.rollAttack(attackType, options);
  },

  async rollUniversalAttack(actor, attackType = "light", options = {}) {
    if (!actor?.usesUniversalAttacks || !actor?.rollUniversalAttack) {
      throw new Error(`Lyrian API: ${actor?.name ?? "actor"} cannot make a universal attack`);
    }
    return actor.rollUniversalAttack(attackType, options);
  },

  async rollMonsterAttack(actor, attackType = "light", options = {}) {
    if (!["npc", "monster"].includes(actor?.type) || !actor?.rollMonsterAttack) {
      throw new Error(`Lyrian API: ${actor?.name ?? "actor"} has no monster attack profile`);
    }
    return actor.rollMonsterAttack(attackType, options);
  },

  async useAbility(actor, itemId, options = {}) {
    const item = actor?.items.get(itemId);
    if (!item) throw new Error(`Lyrian API: no item ${itemId} on ${actor?.name}`);
    return item.rollAbility(options);
  },

  async evaluateRequirements(actor, itemId, options = {}) {
    const item = actor?.items.get(itemId);
    if (!item) throw new Error(`Lyrian API: no item ${itemId} on ${actor?.name}`);
    return evaluateItemRequirements(actor, item, options);
  },

  async rollSkill(actor, skillKey, options = {}) {
    return actor.rollSkill(skillKey, options);
  },

  async applyDamage(actor, amount, options = {}) {
    return actor.applyDamage(amount, options);
  },

  async applyHealing(actor, amount) {
    return actor.applyHealing(amount);
  },

  /* -------------------------------------------- */
  /*  Reading a chat card                          */
  /* -------------------------------------------- */

  /**
   * Pull the structured attack payload back off a ChatMessage.
   * Returns null for messages this system did not create.
   * @param {ChatMessage} message
   */
  getAttackData(message) {
    return message?.flags?.["lyrian-chronicles"]?.attack ?? null;
  },

  /** Pull the stable crafting result payload off a ChatMessage. */
  getCraftData(message) {
    return message?.flags?.["lyrian-chronicles"]?.craft ?? null;
  },

  /** True if this message is a Lyrian attack card. */
  isAttackCard(message) {
    return !!this.getAttackData(message);
  }
};

/* -------------------------------------------- */

/**
 * Hooks fired for modules to listen on.
 *
 * `lyrianAttack`   (data)                  after an attack resolves
 * `lyrianDamage`   (actor, result, data)   after damage is applied
 * `lyrianHealing`  (actor, amount)         after healing is applied
 * `lyrianDowned`   (actor)                 when an actor drops to 0 HP
 * `lyrianTurnStart`(actor)                 when AP refreshes on a turn
 * `lyrianCraft`    (data)                  after a craft attempt resolves
 *
 * The attack payload shape, stable across releases:
 * {
 *   actorUuid, itemUuid, itemName, sourceUuid, sourceKind, attackType, damageType,
 *   accuracy: { total, formula, natural, isCrit } | null,
 *   damage:   { total, formula, maximised } | null,
 *   keywords: string[],
 *   pierce:   { pinpoint, half, full },
 *   targets:  [{ actorUuid, tokenUuid, name, evasion, guard, hit }]
 * }
 */
export const LYRIAN_HOOKS = {
  attack: "lyrianAttack",
  damage: "lyrianDamage",
  healing: "lyrianHealing",
  downed: "lyrianDowned",
  turnStart: "lyrianTurnStart",
  craft: "lyrianCraft"
};
