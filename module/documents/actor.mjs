import { immunity, naturalCrit, naturalDamageType } from "../rules/monster-traits.mjs";
import { CONDITIONS, conditionLabel } from "../rules/conditions.mjs";
import {
  advanceBoosts, boostRecord, consumableEffect, consumableKey, endBoosts, outranks, strongestConditions, withBoost
} from "../rules/consumable-effects.mjs";
import { isHeldWeapon } from "../rules/weapon-slots.mjs";
import { postResultCard } from "../rules/result-card.mjs";
import { houseAbilityIds, houseStartingClass, startingClasses } from "../rules/race-traits.mjs";
import { dualWieldApSaved } from "../rules/dual-wield.mjs";
import { abilitiesLostToBreakthroughs, breakthroughAbilityGrants, mixedHouse } from "../rules/breakthrough-effects.mjs";
import { keyAbilityGrant } from "../rules/key-ability-grants.mjs";
import { LYRIAN } from "../config.mjs";
import { printedAttack } from "../rules/monster-attack.mjs";
import { isCriticalHit } from "../rules/ability-attack.mjs";
import { universalAttackProfile } from "../rules/universal-attack.mjs";
import { renderAttackCard } from "../rules/attack-card.mjs";
import {
  actionLockWarningKey,
  queueActorTransaction,
  runExclusiveActorAction
} from "../rules/action-transactions.mjs";
import {
  nonNegativeInteger,
  normalizeResourceCosts,
  positiveInteger
} from "../rules/numeric-input.mjs";
import {
  classExpCost,
  classFeatureGrants,
  creationClim,
  featureSourceKey,
  indexGeneratedFeatures
} from "../rules/progression.mjs";
import {
  formatSkillCapViolation,
  skillCapViolations,
  importCapBaseline
} from "../rules/skill-caps.mjs";
import { skyboundTrialBlocksSpend, skyboundTrialViolation } from "../rules/skybound-trial.mjs";
import { schemaVersionForCreation } from "../rules/schema-versioning.mjs";
import { requireActorActionPermission } from "../rules/action-permissions.mjs";
import { activationCostOf, isConsumable, parseActivationCost } from "../rules/consumables.mjs";
import { hasActiveInjury, injuredHandDrop } from "../rules/injuries.mjs";
import { isUnarmedProficient } from "../rules/proficiencies.mjs";
import { downedTransition, guardForDamage } from "../rules/damage.mjs";
import { healedHp } from "../rules/healing.mjs";
import { buildCheckPayload, namedCheckTitle } from "../rules/check-card.mjs";
import { initiativeTargets } from "../rules/initiative.mjs";
import {
  expandAttackPlan,
  multiAttackCost,
  normalizeAttackCounts
} from "../rules/multi-attack.mjs";
import {
  buildCraftPayload,
  matchingCraftExpertise,
  normalizeCraftProject,
  planCraftMaterials,
  ALCHEMY_BATCH,
  isAlchemyOutput,
  resolveCraftOutput
} from "../rules/crafting.mjs";
import {
  artificeCSlots,
  cSlotOverflow,
  cSlotsFromMaterials,
  installedModFlag,
  isArtificeHost,
  isCompatibleModTarget,
  modCSlotCost,
  sharedExclusiveSlot
} from "../rules/mod-installation.mjs";
import { modReminders } from "../rules/mod-effects.mjs";
import {
  CRAFT_ACTIONS,
  applyCraftAction,
  canUseCraftAction,
  craftStatus,
  installCraftMod
} from "../rules/crafting-session.mjs";
import { craftValue } from "../rules/craft-value.mjs";
import { convertOfficialEquipment } from "../rules/equipment-import.mjs";
import { resolveDamageType } from "../rules/damage-types.mjs";
import { applyChatMode, currentChatMode } from "../rules/chat-content.mjs";

/**
 * The Actor document for Lyrian Chronicles.
 * Rolls live here so macros can call them: actor.rollSkill("stealth")
 */
/**
 * Fill in the schema's defaults on item data built by hand. An armour forged
 * from scratch is `{ type: "armor", system: {} }`; Foundry would make it light
 * armour on creation, but until then it has no category, and every Universal
 * Armor Mod checks the category before it fits.
 */
function withSchemaDefaults(data) {
  const schema = globalThis.CONFIG?.Item?.dataModels?.[data.type]?.schema;
  if (typeof schema?.getInitialValue !== "function") return data;
  try {
    return {
      ...data,
      system: foundry.utils.mergeObject(schema.getInitialValue(), data.system ?? {}, { inplace: false })
    };
  } catch {
    return data;
  }
}

/** Of the conditions that hold RP down, the one that holds it lowest. */
const tightest = (boosts) => boosts.filter((boost) => CONDITIONS[boost.condition]?.caps)
  .sort((a, b) => CONDITIONS[a.condition].caps.rp - CONDITIONS[b.condition].caps.rp)[0] ?? null;

export class LyrianActor extends Actor {
  /** @type {Promise<void>|null} Prevent concurrent feature synchronization. */
  #progressionSync = null;
  #progressionSyncAgain = false;

  /** @override */
  prepareData() {
    super.prepareData();
  }

  /** @override Stamp newly created and imported Actors with a monotonic schema revision. */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;
    const clim = creationClim(this.type, data);
    this.updateSource({
      "system.schemaVersion": schemaVersionForCreation("Actor", this.system?.schemaVersion),
      ...(clim === null ? {} : { "system.clim": clim }),
      // A character's token is the character. Left to Foundry's default it is a
      // separate copy, and damage on the map never reaches the sheet. One from
      // a compendium carries the old default, which nobody chose.
      ...(this.type === "character"
        && (data?.prototypeToken?.actorLink === undefined || options?.fromCompendium)
        ? { "prototypeToken.actorLink": true } : {})
    });
    // Healthy and rested, not at the fixed numbers an empty sheet starts from.
    const full = Object.fromEntries(["hp", "mana", "ap", "rp"]
      .filter((key) => data?.system?.[key]?.value === undefined && this.system?.[key]?.max > 0)
      .map((key) => [`system.${key}.value`, this.system[key].max]));
    if (Object.keys(full).length) this.updateSource(full);
    return allowed;
  }

  /** @override Enforce character skill and expertise caps for every update source. */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate(changes, options, user);
    if (allowed === false || this.type !== "character") return allowed;

    // An imported character replaces this one outright, so it is checked
    // against itself: its own Spirit Core and race, not the caps of the
    // character it replaces (which refused re-importing a lower-EXP backup).
    // The Skybound hold is about spending EXP here, and an import spends none.
    const imported = options?.lyrianCharacterImport;
    const baseline = imported ? importCapBaseline(changes, imported) : this.system;
    // Covers every route EXP is spent by, including a GM typing it in.
    const held = imported ? null : skyboundTrialViolation(this.system, changes);
    if (held) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.SkyboundTrial", {
        name: this.name, limit: held.limit
      }));
      return this.#refuseUpdate();
    }

    // The creation wizard is about to replace the race, so it says how many
    // points each skill is given once it is done.
    const granted = options?.lyrianSkillPoints;
    const violations = skillCapViolations(!granted ? baseline : {
      ...baseline,
      skills: Object.fromEntries(Object.entries(baseline.skills ?? {})
        .map(([key, skill]) => [key, { ...skill, points: granted[key] ?? 0 }]))
    }, changes);
    if (!violations.length) return allowed;

    const gmOverride = Boolean(user?.isGM && options?.lyrianAllowSkillCapOverride);
    if (gmOverride) return allowed;

    const labels = {
      expertise: game.i18n.localize("LYRIAN.SkillCap.Expertise"),
      groups: {
        skills: game.i18n.localize("LYRIAN.SkillCap.Main"),
        artisan: game.i18n.localize("LYRIAN.SkillCap.Artisan"),
        gathering: game.i18n.localize("LYRIAN.SkillCap.Gathering")
      },
      skills: {
        skills: Object.fromEntries(Object.entries(LYRIAN.skills).map(([key, definition]) => [
          key, game.i18n.localize(definition.label)
        ])),
        artisan: Object.fromEntries(Object.entries(LYRIAN.artisanSkills).map(([key, label]) => [
          key, game.i18n.localize(label)
        ])),
        gathering: Object.fromEntries(Object.entries(LYRIAN.gatheringSkills).map(([key, label]) => [
          key, game.i18n.localize(label)
        ]))
      }
    };
    const rows = violations.map((violation) =>
      `<li>${formatSkillCapViolation(violation, labels)}</li>`).join("");

    if (!user?.isGM) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.SkillCap.Blocked"));
      return this.#refuseUpdate();
    }

    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("LYRIAN.SkillCap.OverrideTitle") },
      content: `<p>${game.i18n.localize("LYRIAN.SkillCap.OverridePrompt")}</p><ul>${rows}</ul>`
    });
    if (!confirmed) return this.#refuseUpdate();
    options.lyrianAllowSkillCapOverride = true;
    return allowed;
  }

  /**
   * Refuse an update and redraw the open sheets. A refused change is never
   * saved, so nothing re-renders on its own: the field kept showing the value
   * that was turned away (a rank of 16 over a cap of 15), and every later edit
   * on the sheet sent it again and was refused with the same warning.
   * @returns {false}
   */
  #refuseUpdate() {
    setTimeout(() => {
      for (const app of Object.values(this.apps ?? {})) {
        if (app?.rendered) app.render();
      }
    }, 0);
    return false;
  }

  /* -------------------------------------------- */
  /*  Roll data for formulas                       */
  /* -------------------------------------------- */

  /** @override */
  getRollData() {
    const data = { ...this.system };

    // Shorthands so a GM can write @power or @focus in a formula field.
    for (const [key, stat] of Object.entries(this.system.stats ?? {})) {
      data[key] = stat.total ?? stat.value;
    }
    for (const [key, stat] of Object.entries(this.system.subStats ?? {})) {
      data[key] = stat.total ?? stat.value;
    }

    data.guard = this.system.guard;
    data.evasion = this.system.evasion;
    data.potency = this.system.potency;
    data.spiritCore = this.system.spiritCore ?? 0;

    return data;
  }

  /* -------------------------------------------- */
  /*  Compendium progression                      */
  /* -------------------------------------------- */

  /** Synchronize race traits and unlocked class abilities from compendium links. */
  async syncProgressionFeatures() {
    // A call during a pass may be about a change that pass already read past
    // (an item created, then deleted again), so it earns one more pass.
    if (this.#progressionSync) {
      this.#progressionSyncAgain = true;
      return this.#progressionSync;
    }
    this.#progressionSync = (async () => {
      do {
        this.#progressionSyncAgain = false;
        await this.#syncProgressionFeatures();
      } while (this.#progressionSyncAgain);
    })();
    try {
      return await this.#progressionSync;
    } finally {
      this.#progressionSync = null;
    }
  }

  /** Execute one serialized synchronization pass. */
  async #syncProgressionFeatures() {
    if (this.type !== "character") return;

    const expected = new Map();
    const addExpected = (sourceItem, grant, kind) => {
      const link = sourceItem.system.relationships?._links?.find(
        (entry) => entry.stableId === grant.stableId
      );
      if (!link?.uuid) return;
      expected.set(featureSourceKey({ sourceItemId: sourceItem.id, stableId: grant.stableId }), {
        ...grant,
        kind,
        sourceItemId: sourceItem.id,
        sourceName: sourceItem.name,
        uuid: link.uuid
      });
    };

    const races = this.items.filter((item) => item.type === "race");
    const lost = abilitiesLostToBreakthroughs(this.items);
    for (const race of races) {
      const relationships = race.system.relationships ?? {};
      const houses = houseAbilityIds(race.system);
      for (const stableId of [...(relationships.abilities ?? []), ...(relationships.traits ?? [])]) {
        // A Demon's list names every house; the chosen one is added below.
        if (lost.has(stableId) || houses.has(stableId)) continue;
        addExpected(race, { stableId, role: "Racial Trait", requiredLevel: 0 }, "race");
      }
      const variant = race.system.variants?.find(
        (choice) => choice.key === race.system.selectedVariant
      );
      if (variant?.abilityStableId) {
        addExpected(race, {
          stableId: variant.abilityStableId,
          role: variant.name || "House Trait",
          requiredLevel: 0
        }, "race");
      }
    }

    for (const classItem of this.items.filter((item) => item.type === "class")) {
      for (const grant of classFeatureGrants(classItem.system, classItem.system.abilitiesUnlocked)) {
        addExpected(classItem, grant, "class");
      }
    }

    // The ability a key ability names ("Jump" for the Dragoon). Once, however
    // many classes or races give it.
    for (const classItem of this.items.filter((item) => item.type === "class")) {
      const grant = keyAbilityGrant(classItem.system);
      if (!grant || [...expected.values()].some((entry) => entry.stableId === grant.stableId)) continue;
      expected.set(featureSourceKey({ sourceItemId: classItem.id, stableId: grant.stableId }), {
        ...grant,
        role: "Key Ability",
        requiredLevel: 1,
        kind: "class",
        sourceItemId: classItem.id,
        sourceName: classItem.name
      });
    }

    // Last, so a breakthrough never adds a second copy of an ability the
    // character's race, class or another breakthrough already gives.
    for (const breakthrough of this.items.filter((item) => item.type === "breakthrough")) {
      for (const { stableId, uuid } of breakthroughAbilityGrants(breakthrough, this.items)) {
        if ([...expected.values()].some((grant) => grant.stableId === stableId)) continue;
        expected.set(featureSourceKey({ sourceItemId: breakthrough.id, stableId }), {
          stableId,
          uuid,
          role: "Breakthrough",
          requiredLevel: 0,
          kind: "breakthrough",
          sourceItemId: breakthrough.id,
          sourceName: breakthrough.name
        });
      }
    }

    const generated = this.items.filter(
      (item) => item.type === "ability" && item.getFlag("lyrian-chronicles", "featureSource")
    );
    const { byKey: generatedByKey, duplicates } = indexGeneratedFeatures(generated);
    const duplicateIds = new Set(duplicates.map((item) => item.id));

    const create = [];
    const update = [];
    const released = [];
    const moved = new Set();
    for (const [key, grant] of expected) {
      if (generatedByKey.has(key)) continue;

      // An ability whose source has gone (a race the wizard replaced, one of
      // two classes that give it) passes to the new one, with whatever the
      // player changed on it, instead of being swapped for a fresh copy.
      const orphan = generated.find((item) => {
        const source = item.getFlag("lyrian-chronicles", "featureSource");
        return source.stableId === grant.stableId && !moved.has(item.id) &&
          !duplicateIds.has(item.id) && !expected.has(featureSourceKey(source));
      });
      if (orphan) moved.add(orphan.id);
      const owned = orphan ?? this.items.find(
        (item) => item.type === "ability" && item.system.stableId === grant.stableId &&
          !item.getFlag("lyrian-chronicles", "featureSource")
      );
      // Added by hand, so it stays the player's: taking it over would delete
      // it along with a breakthrough that was refused or changed.
      if (owned && !orphan && grant.kind === "breakthrough") continue;
      const featureSource = {
        kind: grant.kind,
        sourceItemId: grant.sourceItemId,
        sourceName: grant.sourceName,
        stableId: grant.stableId,
        requiredLevel: grant.requiredLevel,
        role: grant.role,
        // Was on the sheet before this source: it stays when the source goes.
        ...(owned && (!orphan || orphan.getFlag("lyrian-chronicles", "featureSource").adopted) ? { adopted: true } : {})
      };
      if (owned) {
        update.push({
          _id: owned.id,
          "flags.lyrian-chronicles.featureSource": featureSource,
          "system.classStep": grant.requiredLevel
        });
        continue;
      }

      const source = await fromUuid(grant.uuid);
      if (!source) continue;
      const data = source.toObject();
      delete data._id;
      foundry.utils.setProperty(data, "flags.lyrian-chronicles.featureSource", featureSource);
      data.system.classStep = grant.requiredLevel;
      create.push(data);
    }

    const remove = generated.filter((item) => {
      const source = item.getFlag("lyrian-chronicles", "featureSource");
      if (moved.has(item.id)) return false;
      return duplicateIds.has(item.id) || !expected.has(featureSourceKey(source));
    });
    // Re-checked against the collection rather than trusted from the scan
    // above: several awaits have happened since (fromUuid reaches a pack), and
    // deleting a class cascades, so a feature listed here may already be gone.
    // deleteEmbeddedDocuments throws on an id it cannot find, and one missing
    // id rejects the whole call — taking the update and create passes with it.
    for (const item of remove) {
      if (!duplicateIds.has(item.id) && this.items.has(item.id)
        && item.getFlag("lyrian-chronicles", "featureSource")?.adopted) released.push(item);
    }
    for (const item of released) await item.unsetFlag("lyrian-chronicles", "featureSource");
    const kept = new Set(released.map((item) => item.id));
    const removeIds = remove.map((item) => item.id).filter((id) => !kept.has(id)).filter((id) => this.items.has(id));
    if (removeIds.length) await this.deleteEmbeddedDocuments("Item", removeIds);
    if (update.length) await this.updateEmbeddedDocuments("Item", update);
    if (create.length) await this.createEmbeddedDocuments("Item", create);

    const primary = races.find((item) => item.system.raceKind === "primary");
    const ancestry = races.find((item) => item.system.raceKind === "ancestry");
    const hybrid = primary?.getFlag("lyrian-chronicles", "hybridRace");
    const variant = primary?.system.variants?.find(
      (choice) => choice.key === primary.system.selectedVariant
    );
    const details = {
      race: hybrid?.displayName ?? primary?.name ?? "",
      subrace: ancestry?.name ?? variant?.name ?? ""
    };
    // A race typed by hand, with no Race item behind it, is left alone.
    if (!races.length) return;
    if (this.system.details.race !== details.race || this.system.details.subrace !== details.subrace) {
      await this.update({
        "system.details.race": details.race,
        "system.details.subrace": details.subrace
      });
    }
  }

  /** Every class the races and houses on the sheet start with. */
  #startingClasses() {
    const wanted = startingClasses(this.items.filter((item) => item.type === "race"));
    for (const item of this.items) {
      const extra = houseStartingClass(mixedHouse(item, this.items));
      if (extra) wanted.push(extra);
    }
    return wanted;
  }

  /**
   * Take back free classes of a race or house the character no longer has.
   * One taken further since is kept: those levels were paid for.
   * @returns {Promise<string[]>} Names of the classes removed.
   */
  async revokeStartingClasses() {
    const wanted = new Set(this.#startingClasses().map(({ stableId }) => stableId));
    const stray = this.items.filter((item) => {
      const free = item.type === "class" ? Number(item.getFlag?.("lyrian-chronicles", "racialClass")) || 0 : 0;
      return free > 0 && !wanted.has(item.system.stableId) && item.system.abilitiesUnlocked <= free;
    });
    if (stray.length) await this.deleteEmbeddedDocuments("Item", stray.map((item) => item.id));
    return stray.map((item) => item.name);
  }

  /**
   * Add the classes a race starts with ("You start with the Miner class
   * unlocked and at level 1"), free, unless the character has them.
   * @param {object} [options]
   * @param {boolean} [options.creationPick]  Mark them as the wizard's.
   * @returns {Promise<string[]>} Names of the classes added.
   */
  async grantStartingClasses({ creationPick = false } = {}) {
    const wanted = this.#startingClasses();
    const missing = wanted.filter(({ stableId }) =>
      !this.items.some((item) => item.type === "class" && item.system.stableId === stableId));
    if (!missing.length) return [];
    const pack = game.packs.get("lyrian-chronicles.classes");
    const index = await pack?.getIndex({ fields: ["system.stableId"] }) ?? [];
    const data = [];
    for (const { stableId, level } of missing) {
      const entry = [...index].find((candidate) => candidate.system?.stableId === stableId);
      const source = entry ? await pack.getDocument(entry._id) : null;
      if (!source) continue;
      const item = source.toObject();
      delete item._id;
      item.system.abilitiesUnlocked = level;
      item.system.freeExp = classExpCost(item.system, level);
      item.flags ??= {};
      item.flags["lyrian-chronicles"] = {
        ...item.flags["lyrian-chronicles"], racialClass: level, ...(creationPick ? { creationPick: true } : {})
      };
      data.push(item);
    }
    if (data.length) await this.createEmbeddedDocuments("Item", data);
    return data.map((item) => item.name);
  }

  /* -------------------------------------------- */
  /*  Skills                                       */
  /* -------------------------------------------- */

  /**
   * Roll a main skill: d20 + sub stat + ranks + expertise (if applied).
   * @param {string} skillKey
   * @param {object} [options]
   * @param {boolean} [options.useExpertise]
   * @param {number}  [options.dc]
   */
  async rollSkill(skillKey, options = {}) {
    const skill = this.system.skills?.[skillKey];
    if (!skill) return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.UnknownSkill", { skill: skillKey }));

    const { bonus, suffix } = this._resolveExpertise(skill, options);
    const label = game.i18n.localize(LYRIAN.skills[skillKey].label);

    return this._rollCheck({
      formula: `1d20 + ${bonus}`,
      flavour: namedCheckTitle(label, suffix),
      dc: options.dc
    });
  }

  /** Roll an artisan crafting check: d10 + skill + expertise. */
  async rollArtisan(skillKey, options = {}) {
    const skill = this.system.artisan?.[skillKey];
    if (!skill) return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.UnknownArtisan", { skill: skillKey }));

    const { bonus, suffix } = this._resolveExpertise(skill, options);
    return this._rollCheck({
      formula: `1d10 + ${bonus}`,
      flavour: game.i18n.format("LYRIAN.Roll.CraftingCheck", {
        skill: `${game.i18n.localize(LYRIAN.artisanSkills[skillKey])}${suffix}`
      }),
      dc: options.dc,
      createMessage: options.createMessage
    });
  }

  /**
   * Work out which expertise, if any, applies to this roll.
   *
   * A skill can hold several expertises, and only the character knows which
   * one covers the situation — so the sheet offers each as its own button and
   * passes an index. Nothing is applied unless one is chosen.
   *
   * @param {object} skill
   * @param {object} options
   * @param {number} [options.expertiseIndex]  Which expertise to apply.
   * @param {boolean} [options.useBest]        Apply the highest instead.
   */
  _resolveExpertise(skill, options = {}) {
    const list = skill.expertises ?? [];
    let chosen = null;

    if (Number.isInteger(options.expertiseIndex)) chosen = list[options.expertiseIndex];
    else if (Number.isInteger(options.freeIndex)) chosen = skill.free?.[options.freeIndex];
    else if (options.useBest) chosen = skill.bestExpertise;

    if (!chosen) return { bonus: skill.total, suffix: "" };

    const name = chosen.name?.trim();
    return {
      bonus: chosen.total ?? skill.total + chosen.rank,
      suffix: name ? ` (${name})` : ""
    };
  }

  /** Roll a gathering strike: d10 + gathering skill. */
  async rollGathering(skillKey, options = {}) {
    const skill = this.system.gathering?.[skillKey];
    if (!skill) return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.UnknownGathering", { skill: skillKey }));
    return this._rollCheck({
      formula: `1d10 + ${skill.total + (options.bonus ?? 0)}`,
      flavour: game.i18n.format("LYRIAN.Roll.GatheringCheck", {
        skill: game.i18n.localize(LYRIAN.gatheringSkills[skillKey])
      })
    });
  }

  /**
   * Attempt one free-form crafting project under the shared actor action lock.
   * Materials are consumed before the check and are never restored on failure.
   */
  async attemptCraft(projectIndex) {
    if (this.type !== "character" || !requireActorActionPermission(this)) return null;
    const action = await runExclusiveActorAction(this, () => this._attemptCraft(projectIndex));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  async _attemptCraft(projectIndex) {
    // Kept so an old macro or module calling attemptCraft still does something
    // sensible: take one Basic Craft, which is what a single "attempt" was.
    return this._craftAction(projectIndex, "basicCraft");
  }

  /**
   * Take one crafting action on a project.
   *
   * A craft is worked at over several actions rather than settled by one roll,
   * so this advances the session and leaves it open. Materials are spent on the
   * first action: the rules lose them on a failed craft, and a craft that is
   * never finished is a craft that failed.
   *
   * @param {number} projectIndex
   * @param {string} actionKey   A key of CRAFT_ACTIONS.
   */
  async craftAction(projectIndex, actionKey, manual = {}) {
    if (this.type !== "character" || !requireActorActionPermission(this)) return null;
    const action = await runExclusiveActorAction(this, () =>
      this._craftAction(projectIndex, actionKey, manual));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  /** Read a project by index, or warn and return null. */
  _craftProject(projectIndex) {
    const index = Number(projectIndex);
    const projects = Array.from(
      this.system.crafting?.projects ?? [],
      (project) => normalizeCraftProject(project)
    );
    const project = projects[index];
    if (!project) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftProjectMissing"));
      return null;
    }
    return { index, projects, project };
  }

  async _craftAction(projectIndex, actionKey, manual = {}) {
    const found = this._craftProject(projectIndex);
    if (!found) return null;
    const { index, projects, project } = found;

    if (project.completed) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftCompleted", { name: project.name }));
      return null;
    }
    if (!LYRIAN.artisanSkills[project.skill]) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.UnknownArtisan", { skill: project.skill }));
      return null;
    }

    const allowed = canUseCraftAction(project, actionKey, manual);
    if (!allowed.ok) {
      ui.notifications.warn(game.i18n.localize(`LYRIAN.Craft.Refused.${allowed.reason}`));
      return null;
    }

    // A craft has to know what it makes before anything is spent on it, or a
    // successful craft would end with nothing to create and its materials gone.
    if (!project.diceSpent) {
      const base = project.outputUuid ? await fromUuid(project.outputUuid) : null;
      const outputPlan = (project.outputUuid && !base?.toObject)
        ? { ok: false }
        : resolveCraftOutput({ project, base, fallbackName: project.name });
      if (!outputPlan.ok) {
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftNoOutput", {
          name: project.name || game.i18n.localize("LYRIAN.Craft.UnnamedOutput")
        }));
        return null;
      }
    }

    // Materials go in as the craft begins, and are not returned.
    const consumesMaterials = game.settings.get("lyrian-chronicles", "craftingConsumesMaterials");
    let spent = [];
    // An artifice gets its C mod slots from the artifice parts it is made of,
    // read before they are used up.
    // Only lines that are actually paid for count: a line at quantity 0, or a
    // used-up stack, gave its slots for free.
    const startSlots = project.diceSpent ? null : cSlotsFromMaterials(
      (project.materials ?? [])
        .filter((line) => Number(line.quantity) > 0)
        .map((line) => this.items.get(line.itemId))
        .filter((item) => item && (item.system?.quantity ?? 1) > 0)
    );
    if (!project.diceSpent) {
      const materialPlan = planCraftMaterials({
        materials: project.materials,
        items: this.items,
        consume: consumesMaterials
      });
      if (!materialPlan.ok) {
        const shortage = materialPlan.shortages[0];
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftMaterialShort", {
          name: shortage.name,
          required: shortage.required,
          available: shortage.available
        }));
        return null;
      }
      if (materialPlan.updates.length) {
        await this.updateEmbeddedDocuments("Item", materialPlan.updates);
      }
      spent = materialPlan.spent;
    }

    // The skill bonus is needed apart from the die: Beginners Luck drops it,
    // and Steady Craft replaces the die but keeps it.
    // Only the expertise for what is being made applies ("crafting a
    // longsword … Blacksmithing 5 and Longsword 10 … +15"), not whichever is
    // highest: an Axes expertise does nothing for a bow.
    const skill = this.system.artisan?.[project.skill];
    const expertise = matchingCraftExpertise(skill?.expertises, await this._craftOutputWords(project));
    const expertiseIndex = expertise ? (skill?.expertises ?? []).indexOf(expertise) : -1;
    const { bonus, suffix } = this._resolveExpertise(skill ?? {}, expertiseIndex >= 0 ? { expertiseIndex } : {});

    const definition = CRAFT_ACTIONS[actionKey];
    let roll = null;
    let dieTotal = 0;
    if (definition.formula) {
      roll = await new Roll(definition.formula).evaluate();
      dieTotal = roll.total;
    }

    const applied = applyCraftAction(project, actionKey, { dieTotal, skillBonus: bonus, ...manual });
    if (applied.refused) return null;

    projects[index] = {
      ...project,
      ...applied.session,
      ...(startSlots === null ? {} : { artificeSlots: startSlots })
    };
    await this.update({ "system.crafting.projects": projects });

    const status = craftStatus(projects[index]);
    await this._postCraftAction({
      project: projects[index],
      actionKey,
      roll,
      added: applied.added,
      doubled: applied.doubled,
      label: manual.label,
      status,
      suffix,
      materials: spent,
      consumed: consumesMaterials && spent.length > 0
    });

    // Standard Finish ends the craft, so resolve it rather than leaving the
    // player with a finished session and no result. Running out of dice does
    // not: Mods can still be fitted, and End Craft settles it.
    if (status.finished) return this._resolveCraft(index);
    return { project: projects[index], status, roll, added: applied.added };
  }

  /** Names, categories and types that describe what a craft makes. */
  async _craftOutputWords(project) {
    let base = null;
    try {
      base = project.outputUuid ? await fromUuid(project.outputUuid) : null;
    } catch {
      base = null;
    }
    const official = base?.getFlag?.("lyrian-chronicles", "officialEquipment") ?? {};
    const armorCategory = base?.type === "armor" ? `${base.system?.category ?? ""} armor` : "";
    // Not the custom name: naming a dagger "Bob's Longsword" must not pick
    // the Longsword expertise.
    return [
      project.outputName, project.customType,
      base?.name, base?.system?.category, base?.system?.subType, armorCategory,
      official.sourceName, official.category
    ].filter((part) => typeof part === "string" && part);
  }

  /** Spend accumulated crafting points on one of the project's Mods. */
  async installProjectMod(projectIndex, modItemId) {
    if (this.type !== "character" || !requireActorActionPermission(this)) return null;
    const action = await runExclusiveActorAction(this, () =>
      this._installProjectMod(projectIndex, modItemId));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  async _installProjectMod(projectIndex, modItemId) {
    const found = this._craftProject(projectIndex);
    if (!found) return null;
    const { index, projects, project } = found;

    const mod = this.items.get(String(modItemId ?? ""));
    if (!mod) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftModMissing", { name: modItemId }));
      return null;
    }

    // Checked here, where the player can still choose differently, rather
    // than silently declining to fit it when the craft resolves.
    const base = project.outputUuid ? await fromUuid(project.outputUuid) : null;
    const plan = resolveCraftOutput({ project, base, fallbackName: project.name });
    // Checked against what the craft will actually produce, not the reference
    // document it copies. A compendium entry is type "equipment", and every
    // Universal Weapon and Universal Armor Mod tests the target's type — so
    // checking the unconverted copy rejected all 81 of them out of hand.
    const stockName = plan.fromBase ? base?.name : "";
    const target = plan.ok ? this._craftOutputItem(plan.data, stockName) : null;
    if (plan.ok && !this._craftModFits(mod, target, stockName)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftModIncompatible", {
        mod: mod.name,
        output: target.name
      }));
      return null;
    }

    // One Mod per A, B and Frame slot on what the craft makes.
    const fittedSlots = (project.installedMods ?? [])
      .map((entry) => this.items.get(entry.itemId)?.system?.modSlot)
      .filter(Boolean);
    const clash = sharedExclusiveSlot(mod.system?.modSlot, fittedSlots);
    if (clash) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Craft.ModRefused.slot", { mod: mod.name, slot: clash }));
      return null;
    }

    // C slots on an artifice: as many as its artifice parts give.
    if (target && isArtificeHost(target)) {
      const used = (project.installedMods ?? [])
        .map((entry) => this.items.get(entry.itemId))
        .filter(Boolean)
        .reduce((total, fitted) => total + modCSlotCost(fitted), 0);
      const full = cSlotOverflow(mod, {
        used,
        capacity: project.artificeSlots || artificeCSlots(target)
      });
      if (full) {
        ui.notifications.warn(game.i18n.format("LYRIAN.Mod.CSlotsFull", {
          target: target.name, mod: mod.name, ...full
        }));
        return null;
      }
    }

    // One physical stack, one craft. Two projects could otherwise each pay for
    // the same Mod, and whichever resolved first would consume it — leaving
    // the other charged for a Mod that is no longer there to fit.
    // A completed craft has already used its Mod; what is left of the stack
    // is free again.
    const committedElsewhere = projects.some((other, row) => row !== index
      && !other.completed
      && (other.installedMods ?? []).some((entry) => entry.itemId === mod.id));
    if (committedElsewhere) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Craft.ModRefused.committed", {
        mod: mod.name
      }));
      return null;
    }

    const cost = Math.max(0, Math.trunc(Number(mod.system?.craftingPoints) || 0));
    const result = installCraftMod(project, { itemId: mod.id, name: mod.name, cost });
    if (result.refused) {
      ui.notifications.warn(game.i18n.format(`LYRIAN.Craft.ModRefused.${result.refused}`, {
        mod: mod.name,
        cost,
        points: project.points
      }));
      return null;
    }

    projects[index] = { ...project, ...result.session };
    await this.update({ "system.crafting.projects": projects });
    ui.notifications.info(game.i18n.format("LYRIAN.Craft.ModFitted", {
      mod: mod.name,
      cost,
      points: projects[index].points
    }));
    return { project: projects[index], status: craftStatus(projects[index]) };
  }

  /**
   * Put a finished project back to the start, keeping the plan.
   *
   * A craft that fell short loses its materials, not its blueprint: the same
   * item can be attempted again. Without this the row is dead once it ends,
   * and the only way to try again is to delete the project and retype the
   * name, skill, target, dice, materials, Mods and output link.
   */
  async restartCraft(projectIndex) {
    if (this.type !== "character" || !requireActorActionPermission(this)) return null;
    const action = await runExclusiveActorAction(this, () => this._restartCraft(projectIndex));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  async _restartCraft(projectIndex) {
    const found = this._craftProject(projectIndex);
    if (!found) return null;
    const { index, projects, project } = found;
    if (!project.finished && !project.completed) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftNotFinished"));
      return null;
    }

    projects[index] = {
      ...project,
      points: 0,
      diceSpent: 0,
      usedActions: [],
      // The Mods paid for last time were consumed into the item that was made,
      // or are still in stock if it was not. Either way nothing is paid for on
      // this attempt yet.
      installedMods: [],
      finished: false,
      completed: false
    };
    await this.update({ "system.crafting.projects": projects });
    ui.notifications.info(game.i18n.format("LYRIAN.Craft.Restarted", {
      name: project.name || game.i18n.localize("LYRIAN.Craft.UnnamedOutput")
    }));
    return { project: projects[index], status: craftStatus(projects[index]) };
  }

  /** End a craft deliberately: before the dice run out, or after the last Mod is fitted. */
  async endCraft(projectIndex) {
    if (this.type !== "character" || !requireActorActionPermission(this)) return null;
    // Materials are paid by the first crafting action. Ending before one would
    // settle the craft, success or failure, without paying anything.
    const found = this._craftProject(projectIndex);
    if (found && !found.project.diceSpent) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftNotStarted"));
      return null;
    }
    const action = await runExclusiveActorAction(this, () => this._resolveCraft(projectIndex));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  /**
   * Turn a craft's output into an item the character can actually use.
   *
   * A project linked to a compendium entry copies a reference document of type
   * "equipment", which nothing can equip or attack with. Dropping one into the
   * inventory converts it to a weapon, armor or gear item; a craft has to do
   * the same or the reward for a successful craft is an unusable page.
   *
   * Anything the converter does not recognise — a material, an artifice with
   * no weapon mapping — is left exactly as it was rather than forced into a
   * shape the rules do not give it.
   *
   * `detectionName` is the stock entry's own name, and matters because the
   * converter reads the type out of it: "Armor (Medium)" is what makes an
   * armour an armour, and "Axe (One-Handed)" is what puts an axe in the axe
   * proficiency group. Naming a craft "Bob's Blade" would otherwise cost it
   * its armour type outright, or drop a weapon into the improvised group.
   *
   * @param {object} data
   * @param {string} [detectionName]  The base entry's name, when it was renamed.
   */
  _craftOutputItem(data, detectionName = "") {
    if (data && data.type !== "equipment") return withSchemaDefaults(data);
    if (data?.type !== "equipment") return data;
    const stockName = detectionName || data.name;
    const converted = convertOfficialEquipment({ ...data, name: stockName }, {
      assumeProficient: this.type !== "character"
    });
    if (!converted) return data;
    // The type came from the stock name; the label is whatever the smith chose.
    converted.name = data.name;
    return converted;
  }

  /**
   * Whether a Mod fits what a craft makes. Item-specific Mods are listed
   * against stock names, so a craft renamed "Bob's Bow" is checked as the
   * Bow (Two-Handed) it was copied from as well as under its own name.
   */
  _craftModFits(mod, target, stockName = "") {
    if (!target) return false;
    if (isCompatibleModTarget(mod, target)) return true;
    return Boolean(stockName) && stockName !== target.name &&
      isCompatibleModTarget(mod, { ...target, name: stockName });
  }

  /**
   * Price a project's material lines against the stacks they were drawn from.
   *
   * The stacks are read at resolve time rather than when they were consumed:
   * spending units changes a stack's quantity, never its listed cost, and a
   * depleted stack is left in the inventory at zero rather than deleted.
   */
  _craftMaterialPrices(project) {
    return Array.from(project?.materials ?? [], (line) => {
      const item = this.items.get(String(line?.itemId ?? ""));
      return {
        name: item?.name ?? "",
        quantity: Math.max(0, Math.trunc(Number(line?.quantity) || 0)),
        // Owned Gear stores its price as `value`, a number. Only an
        // unconverted compendium entry carries the `cost` string, so both are
        // read: reading `cost` alone priced every material at nothing.
        value: item?.system?.value ?? item?.system?.cost ?? 0
      };
    }).filter((line) => line.quantity > 0);
  }

  /**
   * Settle a craft: build the item if the points reached its crafting HP,
   * and otherwise report the failure. The materials are already gone either
   * way, which is what the rules say a failed craft costs.
   */
  async _resolveCraft(projectIndex) {
    const found = this._craftProject(projectIndex);
    if (!found) return null;
    const { index, projects, project } = found;
    if (project.completed) return null;

    const status = craftStatus(project);
    const base = project.outputUuid ? await fromUuid(project.outputUuid) : null;
    const outputPlan = (project.outputUuid && !base?.toObject)
      ? { ok: false }
      : resolveCraftOutput({
          project,
          base,
          fallbackName: game.i18n.localize("LYRIAN.Craft.UnnamedOutput")
        });

    if (status.succeeds && !outputPlan.ok) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftOutputMissing", {
        name: project.outputName || project.name
      }));
      return null;
    }

    // A compendium entry is a reference document of type "equipment": it can
    // be read but not equipped or attacked with. Crafting a longsword has to
    // produce a longsword you can swing, so the copy goes through the same
    // conversion a drop into the inventory does.
    const stockName = outputPlan.fromBase ? base?.name : "";
    const outputData = this._craftOutputItem(outputPlan.data, stockName);
    // The artifice keeps the C slots its artifice parts gave it.
    if (outputData && project.artificeSlots && isArtificeHost(outputData)) {
      foundry.utils.setProperty(outputData, "flags.lyrian-chronicles.artificeSlots", project.artificeSlots);
    }

    // "Alchemists always craft at least 3 of the item and this is reflected in
    // the costs already", so what went in is shared between them.
    const batch = isAlchemyOutput(outputData) ? ALCHEMY_BATCH : 1;
    if (batch > 1) foundry.utils.setProperty(outputData, "system.quantity", batch);

    // The Book Price of what was made, by the source spreadsheet's rule:
    // base item cost + 25 Clim per crafting point of every Mod + materials.
    const value = craftValue({
      base: outputData,
      mods: project.installedMods,
      materials: this._craftMaterialPrices(project)
    });
    if (batch > 1) value.total = value.base + Math.ceil((value.total - value.base) / batch);
    if (status.succeeds && value.total > 0 && outputData) {
      // A crafted item is worth what it cost to make, not what the stock
      // entry it was copied from is listed at. Which field holds that depends
      // on the type: only "equipment" has a `cost` string, and writing it onto
      // a weapon would be dropped by the schema without a word.
      if (outputData.type === "equipment") {
        foundry.utils.setProperty(outputData, "system.cost", `${value.total} Clim`);
      } else {
        foundry.utils.setProperty(outputData, "system.value", value.total);
      }
    }

    let installed = [];
    if (status.succeeds) {
      const [created] = await this.createEmbeddedDocuments("Item", [outputData]);
      // Only Mods actually paid for during the craft are fitted, and only
      // those that suit what was made.
      const paid = (project.installedMods ?? [])
        .map((entry) => this.items.get(entry.itemId))
        .filter((mod) => mod && this._craftModFits(mod, outputData, stockName));
      // Points were spent on every entry. One that cannot be fitted now — the
      // stack was sold, or the craft ended up making something else — is worth
      // saying out loud rather than quietly charging for nothing.
      if (paid.length < (project.installedMods ?? []).length) {
        const lost = (project.installedMods ?? [])
          .filter((entry) => !paid.some((mod) => mod.id === entry.itemId))
          .map((entry) => entry.name || entry.itemId);
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CraftModLost", {
          mods: lost.join(", ")
        }));
      }
      if (created && paid.length) {
        await this.createEmbeddedDocuments("Item", paid.map((mod) => {
          const modData = mod.toObject();
          delete modData._id;
          // One Mod from the stack is fitted, not the whole stack.
          if (foundry.utils.hasProperty(modData, "system.quantity")) {
            foundry.utils.setProperty(modData, "system.quantity", 1);
          }
          foundry.utils.setProperty(
            modData,
            "flags.lyrian-chronicles.installedMod",
            installedModFlag(mod, created)
          );
          return modData;
        }));
        const stacks = paid.filter((mod) => (Number(mod.system?.quantity) || 1) > 1);
        if (stacks.length) {
          await this.updateEmbeddedDocuments("Item", stacks.map((mod) => ({
            _id: mod.id, "system.quantity": Number(mod.system.quantity) - 1
          })));
        }
        const used = paid.filter((mod) => !stacks.includes(mod));
        if (used.length) await this.deleteEmbeddedDocuments("Item", used.map((mod) => mod.id));
      }
      installed = paid;
    }

    projects[index] = {
      ...project,
      finished: true,
      completed: status.succeeds,
      // A failed craft fitted nothing, so its Mods are free for another
      // project again.
      installedMods: status.succeeds ? project.installedMods : [],
      attempts: project.attempts + 1
    };
    await this.update({ "system.crafting.projects": projects });

    const skillLabel = game.i18n.localize(LYRIAN.artisanSkills[project.skill] ?? project.skill);
    const craftData = buildCraftPayload({
      actorUuid: this.uuid,
      projectIndex: index,
      project: projects[index],
      skillLabel,
      success: status.succeeds,
      materials: [],
      consumed: true,
      mods: installed,
      custom: outputPlan.custom,
      outputType: outputData?.type ?? "",
      status,
      value: status.succeeds ? value : null
    });
    const content = await foundry.applications.handlebars.renderTemplate(
      "systems/lyrian-chronicles/templates/chat/craft-card.hbs",
      {
        actor: this,
        project: projects[index],
        skillLabel,
        status,
        success: status.succeeds,
        outputName: outputData?.name ?? project.name,
        custom: outputPlan.custom,
        mods: installed,
        value: status.succeeds ? value : null,
        resolved: true
      }
    );
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content,
      flags: { "lyrian-chronicles": { craft: craftData } }
    };
    applyChatMode(messageData, currentChatMode());
    const message = await ChatMessage.create(messageData);

    Hooks.callAll("lyrianCraft", craftData);
    return { success: status.succeeds, status, message, craft: craftData };
  }

  /** Post the result of a single crafting action. */
  async _postCraftAction({ project, actionKey, roll, added, doubled, label = "", status, suffix, materials, consumed }) {
    const content = await foundry.applications.handlebars.renderTemplate(
      "systems/lyrian-chronicles/templates/chat/craft-card.hbs",
      {
        actor: this,
        project,
        actionLabel: label || game.i18n.localize(`LYRIAN.Craft.Action.${actionKey}`),
        skillLabel: `${game.i18n.localize(LYRIAN.artisanSkills[project.skill] ?? project.skill)}${suffix ?? ""}`,
        roll,
        added,
        doubled,
        status,
        materials,
        consumed,
        tooltip: roll ? await roll.getTooltip() : ""
      }
    );
    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content,
      rolls: roll ? [roll] : []
    };
    applyChatMode(messageData, currentChatMode());
    const message = await ChatMessage.create(messageData);
    return message;
  }

  /** Resist an effect: 2d10 + Toughness against the caster's Potency. */
  async rollSave(options = {}) {
    return this._rollCheck({
      formula: `2d10 + ${this.system.save}`,
      flavour: game.i18n.localize("LYRIAN.Roll.Save"),
      dc: options.potency
    });
  }

  /**
   * Roll d20 + an arbitrary value. Used for raw stat checks and for
   * contesting a defence number directly when the GM calls for it.
   * @param {string} label   Shown as the chat flavour.
   * @param {number} value   The bonus to add.
   * @param {object} [options]
   * @param {number} [options.dc]
   */
  async rollAttribute(label, value, options = {}) {
    return this._rollCheck({
      formula: `1d20 + ${Number(value) || 0}`,
      flavour: namedCheckTitle(label),
      dc: options.dc
    });
  }

  /** Roll a main stat check: d20 + the stat's total. */
  async rollStat(statKey, options = {}) {
    const stat = this.system.stats?.[statKey] ?? this.system.subStats?.[statKey];
    if (!stat) return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.UnknownStat", { stat: statKey }));
    const table = this.system.stats?.[statKey] ? "mainStats" : "subStats";
    const label = game.i18n.localize(LYRIAN[table][statKey]);
    return this.rollAttribute(label, stat.total, options);
  }

  /** Roll initiative outside of the tracker: 1d4 + Agility. */
  async rollInitiativeCheck() {
    const roll = await this._rollCheck({
      formula: `1d4 + ${this.system.initiative.value}`,
      flavour: game.i18n.localize("LYRIAN.Roll.Initiative")
    });
    if (!roll) return roll;

    // Write the result through to the encounter. Without this the roll was
    // only a chat card, so a player who rolled from their sheet still showed
    // as unrolled in the tracker and the GM had to roll for them again.
    const targets = initiativeTargets({
      combatants: game.combat?.combatants ?? [],
      actorId: this.id,
      tokenId: this.isToken ? (this.token?.id ?? "") : "",
      controlledTokenIds: canvas?.tokens?.controlled?.map((token) => token.id) ?? []
    });
    const writable = targets.filter((combatant) => combatant.isOwner);
    if (writable.length) {
      await game.combat.updateEmbeddedDocuments(
        "Combatant",
        writable.map((combatant) => ({ _id: combatant.id, initiative: roll.total }))
      );
    } else if (targets.length) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.InitiativeNotOwned"));
    }
    return roll;
  }

  /**
   * Resolve several basic attacks from one activation, with or without a weapon.
   *
   * @param {object}  [options]
   * @param {string}  [options.itemId]  Weapon to swing; omitted means unarmed.
   * @param {object}  [options.counts]  Attacks wanted per type, e.g. {light: 2}.
   * @param {boolean} [options.free]    Skip the AP cost entirely.
   */
  async rollMultiAttack({ itemId = "", counts = {}, free = false } = {}) {
    if (!requireActorActionPermission(this)) return null;

    const plan = normalizeAttackCounts(counts, LYRIAN.attackTypes);
    if (!plan.length) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoAttacksChosen"));
      return null;
    }

    const weapon = itemId ? this.items.get(itemId) : null;
    if (itemId && weapon?.type !== "weapon") {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoWeapon"));
      return null;
    }
    // Before anything is paid: each strike would be refused one by one.
    if (weapon && !isHeldWeapon(weapon, this)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.WeaponNotHeld", { name: weapon.name }));
      return null;
    }
    if (!weapon && !this.usesUniversalAttacks) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoWeapon"));
      return null;
    }

    // One lock for the whole sequence. The per-attack entry points take the
    // same lock, so calling them here would refuse every swing after the first.
    const action = await runExclusiveActorAction(this, () =>
      this._rollMultiAttack(plan, weapon, free)
    );
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    if (action.value && weapon) await this._dropFromInjuredHand(weapon);
    return action.value;
  }

  async _rollMultiAttack(plan, weapon, free) {
    const attacks = expandAttackPlan(plan);
    const cost = multiAttackCost(plan, LYRIAN.attackTypes) - (weapon && !free ? dualWieldApSaved({
      attacks,
      weaponId: weapon.id,
      equipment: this.system.equipment,
      turn: this.system.turn,
      lightAp: LYRIAN.attackTypes.light.ap
    }) : 0);
    // Charged once, so the sequence either happens or costs nothing.
    if (!free && cost > 0) {
      const paid = await this.spendResources({ ap: cost });
      if (!paid) return null;
    }

    const results = [];
    for (const attackType of attacks) {
      const result = weapon
        ? await weapon._rollWeaponAttack(attackType, { free: true, prepaid: !free })
        : await this._rollUniversalAttack(attackType, { free: true });
      results.push(result ?? null);
    }

    const payload = { actorUuid: this.uuid, plan, cost, attacks: results.length };
    Hooks.callAll("lyrianMultiAttack", payload);
    return { ...payload, results };
  }

  /**
   * Whether this actor rolls basic attacks from its stats. A monster on its
   * official stat block uses the printed attacks instead; a hand-made one,
   * with the stat block off, has nothing else to attack with.
   */
  get usesUniversalAttacks() {
    if (this.type === "character") return true;
    return (this.type === "npc" || this.type === "monster") && !this.system.official?.enabled;
  }

  /** What the Bonuses panel and injuries add to a printed attack's accuracy. */
  get statblockAccuracyShift() {
    return (Number(this.system.defences?.accuracyBonus) || 0)
      + (Number(this.system.injuryPenalty?.accuracy) || 0)
      + (Number(this.system.boost?.accuracy) || 0) + (Number(this.system.boost?.focus) || 0);
  }

  /** Roll a basic Light, Heavy, or Precise attack without an equipped weapon. */
  async rollUniversalAttack(attackType = "light", options = {}) {
    if (!this.usesUniversalAttacks) return null;
    if (!requireActorActionPermission(this)) return null;
    if (!["light", "heavy", "precise"].includes(attackType)) return null;

    const action = await runExclusiveActorAction(this, () =>
      this._rollUniversalAttack(attackType, options)
    );
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  async _rollUniversalAttack(attackType, options) {
    const profile = universalAttackProfile({
      attackType,
      attackTypes: LYRIAN.attackTypes,
      power: this.system.stats.power.total,
      focus: this.system.stats.focus.total,
      standardAccuracy: this.system.accuracy.standard,
      preciseAccuracy: this.system.accuracy.precise,
      unarmedProficient: this.type !== "character" || isUnarmedProficient(this.system),
      damageBonus: this.system.boost?.damage
    });
    if (!profile) return null;

    if (!options.free) {
      const paid = await this.spendResources({ ap: profile.ap });
      if (!paid) return null;
    }

    const attackRoll = await new Roll(`1d20 + ${profile.accuracyBonus}`).evaluate();
    const natural = attackRoll.dice[0]?.total ?? 0;
    const isCrit = isCriticalHit(natural);
    const damageRoll = await new Roll(profile.damageFormula, this.getRollData())
      .evaluate({ maximize: isCrit });
    const source = {
      name: game.i18n.localize("LYRIAN.Attack.Universal"),
      img: this.img,
      uuid: this.uuid
    };
    const message = await renderAttackCard({
      actor: this,
      source,
      sourceKind: "universal",
      sourceProfile: "unarmed",
      attackType,
      damageType: resolveDamageType(naturalDamageType(this), LYRIAN.damageTypes),
      attackRoll,
      damageRoll,
      isCrit,
      pinpoint: profile.pinpoint,
      halfPierce: isCrit,
      weaponGroup: "unarmed",
      ranged: false,
      modNotes: this.modReminders("attack")
    });
    return { attackRoll, damageRoll, isCrit, message };
  }

  /** Roll a basic attack from an official compendium monster stat block. */
  async rollMonsterAttack(attackType = "light", options = {}) {
    if (!requireActorActionPermission(this)) return null;
    if (this.type !== "npc" && this.type !== "monster") return null;
    if (!["light", "heavy"].includes(attackType)) return null;

    const action = await runExclusiveActorAction(this, () =>
      this._rollMonsterAttack(attackType, options)
    );
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  async _rollMonsterAttack(attackType, options) {
    const key = attackType === "heavy" ? "heavyAttack" : "lightAttack";
    // With the stat block switched off its printed attacks are off too.
    const profileText = this.system.official?.enabled ? (this.system.official?.[key] ?? "") : "";
    const profile = profileText ? printedAttack(this.system, attackType) : null;
    if (!profile) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NoAttackProfile", {
        name: this.name,
        attack: game.i18n.localize(attackType === "heavy" ? "LYRIAN.Attack.Heavy" : "LYRIAN.Attack.Light")
      }));
    }

    if (!options.free) {
      const paid = await this.spendResources({ ap: LYRIAN.attackTypes[attackType].ap });
      if (!paid) return null;
    }

    // The printed accuracy, plus the Bonuses panel and injuries: the same
    // shift the stat block's derived accuracy carries.
    const attackRoll = await new Roll(`1d20 + ${profile.accuracy + this.statblockAccuracyShift}`).evaluate();
    // A statblock attack crits like any other: a natural 20 that hits deals
    // maximum damage and gains half-pierce, and Block can still turn it — the
    // card has to say so for the defence buttons to know. This path used to
    // roll plain damage and tell the card nothing, so a monster on its official
    // statblock never critted at all.
    const natural = attackRoll.dice[0]?.total ?? 0;
    const isCrit = isCriticalHit(natural, naturalCrit(this));
    const damageRoll = await new Roll(profile.damageFormula).evaluate({ maximize: isCrit });
    const legacyMonsterAttack = {
      actorUuid: this.uuid,
      attackType,
      accuracy: attackRoll.total,
      damage: damageRoll.total,
      damageFormula: profile.damageFormula,
      sourceProfile: profileText
    };
    const message = await renderAttackCard({
      actor: this,
      source: this,
      sourceKind: "monsterProfile",
      sourceProfile: profileText,
      attackType,
      damageType: resolveDamageType(naturalDamageType(this), LYRIAN.damageTypes),
      attackRoll,
      damageRoll,
      isCrit,
      halfPierce: isCrit,
      legacyMonsterAttack
    });
    return { attackRoll, damageRoll, isCrit, message };
  }

  /* -------------------------------------------- */

  async _rollCheck({ formula, flavour, dc, createMessage = true }) {
    if (!requireActorActionPermission(this)) return null;
    const roll = await new Roll(formula, this.getRollData()).evaluate();
    if (!createMessage) return roll;

    const outcome = Number.isNumeric(dc)
      ? { dc, success: roll.total >= dc }
      : null;

    const content = await foundry.applications.handlebars.renderTemplate(
      "systems/lyrian-chronicles/templates/chat/check-card.hbs",
      {
        actor: this,
        title: flavour,
        roll,
        outcome,
        tooltip: await roll.getTooltip()
      }
    );

    const messageData = {
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content,
      rolls: [roll],
      flags: {
        "lyrian-chronicles": {
          check: buildCheckPayload({ actorUuid: this.uuid, title: flavour, roll, outcome })
        }
      }
    };
    // Rendering our own card bypasses Roll#toMessage, which is what would
    // normally honour a blind or whispered roll mode — so apply it by hand.
    applyChatMode(messageData, currentChatMode());
    await ChatMessage.create(messageData);
    return roll;
  }

  /* -------------------------------------------- */
  /*  Resources                                    */
  /* -------------------------------------------- */

  /**
   * Attempt to pay AP, RP and mana. Returns false and warns if you cannot.
   */
  async spendResources({ ap = 0, rp = 0, mana = 0 } = {}) {
    const spent = await this.#spendResources({ ap, rp, mana });
    // Laceration Injury: "If you use all of your available AP in a turn you
    // immediately receive 1d6 true damage." Outside the transaction above,
    // since taking damage queues one of its own.
    if (spent?.ap && (this.system.ap.value + (this.system.ap.temp ?? 0)) <= 0
      && hasActiveInjury(this.items, "laceration")) {
      await this._lacerationDamage();
    }
    return spent;
  }

  /** Laceration: 1d6 true damage for spending the last AP. */
  async _lacerationDamage() {
    const roll = await new Roll("1d6").evaluate();
    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor: game.i18n.format("LYRIAN.Injury.LacerationTriggered", { name: this.name })
    });
    await this.applyDamage(roll.total, { trueDamage: true });
    return roll.total;
  }

  /**
   * Main Hand and Off Hand Injuries: "You immediately drop whatever you are
   * holding in your main hand after taking an action with the object you are
   * wielding." Called once the action with the weapon is done.
   */
  async _dropFromInjuredHand(weapon) {
    if (!weapon || weapon.type !== "weapon" || !weapon.system?.equipped) return false;
    const hand = injuredHandDrop(weapon, this.system.equipment ?? {}, this.items);
    if (!hand) return false;
    await weapon.update({ "system.equipped": false });
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<p>${game.i18n.format(`LYRIAN.Injury.Dropped.${hand}`, { name: this.name, weapon: weapon.name })}</p>`
    });
    return true;
  }

  async #spendResources({ ap = 0, rp = 0, mana = 0 } = {}) {
    return queueActorTransaction(this, async () => {
      const s = this.system;
      const costs = normalizeResourceCosts({ ap, rp, mana });
      if (!costs) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.InvalidAmount"));
        return false;
      }

      const shortfalls = [];
      // Stunned: temporary points can't be used either.
      const none = (pool) => costs[pool] > 0 && s.boost?.caps?.[pool] === 0;
      if (costs.ap > s.ap.total || none("ap")) shortfalls.push(`${costs.ap} AP`);
      if (costs.rp > s.rp.total || none("rp")) shortfalls.push(`${costs.rp} RP`);
      if (costs.mana > s.mana.total) shortfalls.push(`${costs.mana} Mana`);

      if (shortfalls.length) {
        ui.notifications.warn(
          game.i18n.format("LYRIAN.Warn.NotEnoughResources", {
            name: this.name,
            cost: shortfalls.join(", ")
          })
        );
        return false;
      }

      const update = {};
      // What came out of each pool, so a refund can put it back where it was.
      // Returned in place of `true`: an object is just as truthy to every
      // caller that only asks whether the payment went through.
      const spent = {};
      for (const [key, cost] of Object.entries(costs)) {
        if (!cost) continue;
        // Temporary points are spent first — they expire, so burning them last wastes them.
        const pool = s[key];
        const fromTemp = Math.min(pool.temp ?? 0, cost);
        update[`system.${key}.temp`] = (pool.temp ?? 0) - fromTemp;
        update[`system.${key}.value`] = pool.value - (cost - fromTemp);
        // Haste and the like can put a pool over its maximum; a refund may too.
        const over = Math.max(0, pool.value - pool.max);
        spent[key] = { temp: fromTemp, value: cost - fromTemp, ...(over ? { over } : {}) };
      }

      await this.update(update);
      return spent;
    });
  }

  /**
   * Refill AP to max at the start of the actor's turn.
   * Temporary AP is left alone — it was granted on top of the normal pool
   * and should survive the refresh until it is spent or cleared by hand.
   */
  async refreshTurn() {
    // "If they are still mortally wounded at the start of their turn, any
    // effects they have active or applied automatically vanish."
    const mortal = this.statuses?.has?.("mortalWound");
    if (!mortal) await this.tickBoosts("turnStart");
    // "If you do not have any AP, you instead regen 1 less AP at the start of
    // your next turn."
    const owed = Array.from(this.system.boosts ?? []).filter((boost) => boost.owesAp).length;
    await this.endBoosts(mortal ? "mortalWound" : "turnStart");
    await this.update({
      "system.ap.value": Math.max(0, this.system.ap.max - owed),
      // "Once on your turn" — the dual wield window is a new one each turn.
      "system.turn.dualWieldOpenerId": "",
      "system.turn.dualWieldUsed": false,
      ...(this.system.boosts?.length ? {
        "system.boosts": advanceBoosts(this.system.boosts).map(({ owesAp: _paid, ...boost }) => boost)
      } : {})
    });
    // Axolotl Elixir: "regain HP equal to your Toughness at the start of your turn".
    if (!this.statuses?.has?.("dead") && (this.system.boosts ?? []).some((boost) => boost.regen)) await this.applyHealing(this.system.stats.toughness.total);
    Hooks.callAll("lyrianTurnStart", this);
    // Once-per-round ability locks reset when your turn comes round again.
    await this.clearRoundLocks();
  }

  /** The end of this creature's turn: what burns burns, and then what ends ends. */
  async endTurn() {
    await this.tickBoosts("turnEnd");
    await this.endBoosts("turnEnd");
  }

  /** Damage or healing a condition brings at the start or end of a turn. */
  async tickBoosts(at) {
    for (const boost of strongestConditions(this.system.boosts)) {
      // Also when the bleeding before this one was what killed it.
      if (this.statuses?.has?.("dead")) return;
      const tick = CONDITIONS[boost.condition]?.tick;
      if (tick?.at !== at) continue;
      const formula = (tick.heal ?? tick.formula).replace("@value", String(Number(boost.value) || 0));
      const roll = await new Roll(formula).evaluate();
      const rolls = roll.dice?.length ? [roll] : [];
      if (roll.total <= 0) continue;
      if (tick.heal) {
        const before = this.system.hp.value;
        const amount = Math.max(0, await this.applyHealing(roll.total) - before);
        await postResultCard({ actor: this, outcome: "healed", source: boost.name, amount, rolls });
        continue;
      }
      const result = await this.applyDamage(roll.total, {
        trueDamage: Boolean(tick.trueDamage), fullPierce: Boolean(tick.fullPierce), fallenLater: true
      });
      await postResultCard({
        actor: this, outcome: "hit", source: boost.name, amount: result.dealt, absorbed: result.absorbed, guard: result.guardUsed, rolls
      });
      if (result.fallen) await postResultCard({ actor: this, ...result.fallen });
    }
  }

  /**
   * Give a lasting effect; the same one again starts over, and a weaker one
   * than somebody has already changes nothing.
   * @returns {Promise<boolean>} Whether it took hold.
   */
  async addBoost(boost) {
    return queueActorTransaction(this, async () => {
      const boosts = Array.from(this.system.boosts ?? []);
      if (!outranks(boost, boosts)) return false;
      const again = boosts.some((entry) => (boost.condition ? entry.condition === boost.condition : entry.key === boost.key));
      const update = {};
      const [ap, rp] = [Number(this.system.ap.value) || 0, Number(this.system.rp.value) || 0];
      if (boost.condition && immunity(this, boost.condition)) return false;
      if (boost.condition === "dazed") {
        // "A dazed target becomes immune to Daze until the end of their next turn."
        if (again) return false;
        const temp = Number(this.system.ap.temp) || 0;
        if (temp > 0) update["system.ap.temp"] = temp - 1;
        else if (ap > 0) update["system.ap.value"] = ap - 1;
        else boost = { ...boost, owesAp: true };
        boost = { ...boost, until: "nextTurnEnd" };
      }
      // The very same condition again starts over. One saved by an older version
      // has another key; one that stacks takes the place of the lower count.
      const { stack = false, ...rest } = boost;
      boost = rest;
      const same = (entry) => entry.key === boost.key || (boost.condition && entry.condition === boost.condition
        && (stack || ((Number(entry.value) || 0) === (Number(boost.value) || 0) && entry.until === boost.until
          && (entry.source ?? "") === (boost.source ?? ""))));
      const had = boosts.find(same);
      const caps = CONDITIONS[boost.condition]?.caps;
      if (caps && !had) {
        // "When it ends, you regain any unused RP lost from this effect."
        boost = { ...boost, lostRp: Math.max(0, rp - caps.rp), rpMax: this.system.rp.uncapped ?? this.system.rp.max };
        update["system.ap.value"] = Math.min(ap, caps.ap);
        update["system.rp.value"] = Math.min(rp, caps.rp);
      } else if (caps) boost = { ...boost, lostRp: had.lostRp ?? 0, rpMax: had.rpMax };
      await this.update({ ...update, "system.boosts": withBoost(
        // Higher temporary HP takes the place of a shield, and its end with it.
        boosts.filter((entry) => !(boost.tempHp && entry.tempHp) && !same(entry)), boost
      ) });
      if (boost.condition) await this.toggleStatusEffect(boost.condition, { active: true });
      return true;
    });
  }

  /**
   * A rulebook condition on this creature.
   * @param {string} condition   A key of CONDITIONS.
   * @param {object} [options]
   * @param {number} [options.value]   Its X.
   * @param {string} [options.until]   When it ends.
   * @param {object} [options.source]  The Actor that caused it.
   * @param {string} [options.from]    The ability or item it came from.
   * @param {boolean} [options.stack]  `value` counts the ones there already, which it replaces.
   */
  async addCondition(condition, { value = 0, until = "manual", source = null, from = "", stack = false } = {}) {
    if (!CONDITIONS[condition]) return false;
    return this.addBoost({
      key: ["condition", condition, Number(value) || 0, until, source?.uuid ?? ""].join("--"), condition, value: Number(value) || 0, until, from,
      name: game.i18n.localize(conditionLabel(condition)), img: CONDITIONS[condition].img,
      source: source?.uuid ?? "", sourceName: source?.name ?? "", changes: {}, stack
    });
  }

  /** Temporary HP: "only the higher number will take effect." */
  async grantTempHp(amount, boost = null) {
    const temp = Number(this.system.hp.temp) || 0;
    if (!(amount > 0)) return;
    if (boost && amount > temp) {
      // Over another shield: what was there before that one.
      const tempBefore = Math.min(temp, ...Array.from(this.system.boosts ?? [])
        .filter((entry) => entry.tempHp).map((entry) => entry.tempBefore ?? 0));
      await this.addBoost({ ...boost, tempHp: amount, tempBefore });
    }
    await this.update({ "system.hp.temp": Math.max(temp, amount) });
  }

  /**
   * End the lasting effects a moment ends (see rules/consumable-effects.mjs),
   * or one by its key.
   * @param {string} moment
   * @param {object} [options]
   * @param {string} [options.key]
   * @param {string} [options.condition]  Every one of this condition.
   * @param {string} [options.source]  For the source* moments: whose turn it is.
   */
  async endBoosts(moment, { key = "", condition = "", source = "" } = {}) {
    return queueActorTransaction(this, async () => {
      const boosts = Array.from(this.system.boosts ?? []);
      const named = (boost) => (key ? boost.key === key : boost.condition === condition);
      const { kept, ended } = key || condition
        ? { kept: boosts.filter((boost) => !named(boost)), ended: boosts.filter(named) }
        : endBoosts(boosts, moment, source);
      if (!ended.length) return [];
      const before = Object.fromEntries(["hp", "mana", "rp"].map((pool) => [pool, this.system[pool].max]));
      const update = { "system.boosts": kept };
      // The shield goes; temporary HP from elsewhere stays, and more than the
      // shield gave can only be from elsewhere.
      const shields = ended.filter((boost) => boost.tempHp);
      const temp = Number(this.system.hp.temp) || 0;
      if (shields.length && temp <= Math.max(...shields.map((boost) => boost.tempHp))) {
        update["system.hp.temp"] = Math.min(temp, ...shields.map((boost) => boost.tempBefore ?? 0));
      }
      await this.update(update);
      // Points a raised maximum made room for go with it.
      const lower = Object.fromEntries(["hp", "mana", "rp"].filter((pool) =>
        this.system[pool].max < before[pool] && this.system[pool].value > this.system[pool].max &&
        this.system[pool].value <= before[pool]).map((pool) => [`system.${pool}.value`, this.system[pool].max]));
      let lostRp = ended.reduce((sum, boost) => sum + (Number(boost.lostRp) || 0), 0);
      // A raised maximum that ended meanwhile takes its room with it.
      const room = Math.max(0, ...ended.map((boost) => Number(boost.rpMax) || 0)) - (this.system.rp.uncapped ?? this.system.rp.max);
      if (room > 0) lostRp = Math.max(0, lostRp - room);
      if (lostRp) {
        const now = Number(this.system.rp.value) || 0;
        // Another condition still holds RP down: the rest comes back with that one.
        const holder = tightest(kept);
        const back = holder ? Math.min(lostRp, Math.max(0, this.system.rp.max - now)) : lostRp;
        lower["system.rp.value"] = now + back;
        if (holder && lostRp > back) {
          lower["system.boosts"] = kept.map((boost) =>
            (boost === holder ? { ...boost, lostRp: (Number(boost.lostRp) || 0) + lostRp - back } : boost));
        }
      }
      if (Object.keys(lower).length) await this.update(lower);
      for (const { condition: status } of ended) {
        if (status && !kept.some((boost) => boost.condition === status)) await this.toggleStatusEffect(status, { active: false });
      }
      return ended;
    });
  }

  /** Poison on the weapons wears off: its rounds are over with the fight. */
  async clearPoisons() {
    const poisoned = this.items.filter((item) => item.type === "weapon" && item.system.poison?.name);
    if (!poisoned.length) return;
    await this.updateEmbeddedDocuments("Item", poisoned.map((item) => ({
      _id: item.id, "system.poison.name": "", "system.poison.hitsRemaining": 0
    })));
  }

  /** Every ability may be used again: a new turn, a new fight, or none at all. */
  async clearRoundLocks() {
    const locked = this.items.filter(
      (i) => ["ability", "monsterAbility"].includes(i.type) && i.system.usedThisRound
    );
    if (!locked.length) return;
    await this.updateEmbeddedDocuments(
      "Item", locked.map((i) => ({ _id: i.id, "system.usedThisRound": false }))
    );
  }

  /**
   * Full refresh at the start of an encounter: AP, RP, and per-encounter flags.
   * Temporary AP, RP and mana are preserved. Anything granted before the fight
   * (a Rest interlude, a pre-battle buff) is meant to be available during it.
   */
  async startEncounter() {
    const update = {
      "system.ap.value": this.system.ap.max,
      "system.rp.value": this.system.rp.max,
      "system.encounter.secretArtUsed": false,
      "system.encounter.circuitUsed": false,
      "system.turn.dualWieldOpenerId": "",
      "system.turn.dualWieldUsed": false
    };
    if (this.type === "character") {
      update["system.encounter.encounterStartUsed"] = false;
      update["system.encounter.conclusionUsed"] = false;
      update["system.encounter.downedThisEncounter"] = 0;
    }
    // Everybody starts with full RP. What Stunned or Weakened holds back of it
    // comes when that ends.
    const held = Math.max(0, (this.system.rp.uncapped ?? this.system.rp.max) - this.system.rp.max);
    const boosts = Array.from(this.system.boosts ?? []);
    const holder = tightest(boosts);
    if (holder) {
      update["system.boosts"] = boosts.map((boost) => (CONDITIONS[boost.condition]?.caps
        ? { ...boost, lostRp: boost === holder ? held : 0, rpMax: this.system.rp.uncapped ?? this.system.rp.max } : boost));
    }
    await this.update(update);
    await this.clearRoundLocks();
  }

  /* -------------------------------------------- */
  /*  Damage                                       */
  /* -------------------------------------------- */

  /**
   * Apply damage using the rulebook order: temp HP, then Guard, then HP.
   * @param {number} amount        Rolled damage.
   * @param {object} [options]
   * @param {string} [options.defence]  "none" | "dodge" | "block"
   * @param {boolean} [options.trueDamage]   Ignores Guard and temp HP entirely.
   * @param {boolean} [options.fullPierce]   Ignores Guard but not temp HP.
   * @param {boolean} [options.halfPierce]   Ignores Guard unless the target Dodges or Blocks.
   * @param {number}  [options.pinpoint]     Ignore this many points of Guard.
   * @param {number}  [options.coverGuard]   Guard the target's cover adds (High Cover: 1).
   */
  async applyDamage(amount, options = {}) {
    // Serialized for the same reason spendResources is: this reads hp and temp,
    // then writes values derived from them. Two cards resolving against one
    // target at once would otherwise both read the pre-damage total and the
    // second write would silently discard the first hit.
    return queueActorTransaction(this, () => this.#applyDamage(amount, options));
  }

  async #applyDamage(amount, options = {}) {
    const {
      defence = "none",
      trueDamage = false,
      fullPierce = false,
      halfPierce = false,
      pinpoint = 0,
      coverGuard = 0
    } = options;
    const s = this.system;
    // A formula with a division in it rolls a fraction; round down.
    const normalizedAmount = positiveInteger(Math.floor(Number(amount)));
    if (!normalizedAmount) {
      return { applied: 0, dealt: 0, absorbed: 0, guardUsed: 0, hp: s.hp.value };
    }
    const normalizedPinpoint = nonNegativeInteger(pinpoint) ?? 0;
    const cover = nonNegativeInteger(coverGuard) ?? 0;

    let final = normalizedAmount;
    let guardUsed = 0;

    // The table can turn automatic Guard off and subtract it by hand. The
    // setting has always been offered in the world options; until now nothing
    // read it, so switching it off changed nothing.
    const subtractGuard = game.settings.get("lyrian-chronicles", "autoApplyGuard");

    if (!trueDamage && subtractGuard) {
      guardUsed = guardForDamage({
        defence,
        guard: s.guard + cover,
        blockGuard: s.blockGuard + cover,
        fullPierce,
        halfPierce,
        pinpoint: normalizedPinpoint
      });
      final = normalizedAmount - guardUsed;

      // Only Block (or an equivalent reduction) can take an attack to zero.
      const floor = defence === "block" ? 0 : 1;
      final = Math.max(floor, final);
      // What it really stopped: never more than the attack, nor the 1 that
      // always gets through.
      guardUsed = Math.max(0, normalizedAmount - final);
    }

    // Wound Injury: "Everytime you take damage, you take an additional 1 damage."
    const wounded = final > 0 && hasActiveInjury(this.items, "wound");
    if (wounded) final += 1;

    // Temp HP absorbs first, and true damage bypasses it. The hit still dealt
    // it: "Temporary HP also does not protect against 'On damage' effects."
    const dealt = final;
    let absorbed = 0;
    let temp = s.hp.temp;
    if (!trueDamage && temp > 0) {
      absorbed = Math.min(temp, final);
      temp -= absorbed;
      final -= absorbed;
    }

    const newHp = s.hp.value - final;
    const update = { "system.hp.value": newHp, "system.hp.temp": temp };

    const previousHp = s.hp.value;
    await this.update(update);
    const fallen = await this._checkDowned(newHp, previousHp);
    // Whoever shows the hit shows this after it; otherwise it is said here.
    if (fallen && !options.fallenLater) await postResultCard({ actor: this, ...fallen });

    const result = { applied: final, dealt, absorbed, guardUsed, hp: newHp, wounded, fallen };
    Hooks.callAll("lyrianDamage", this, result, options);
    return result;
  }

  /** Heal, respecting max HP. */
  async applyHealing(amount) {
    return queueActorTransaction(this, async () => {
      const normalizedAmount = positiveInteger(amount);
      if (!normalizedAmount) return this.system.hp.value;
      const newHp = healedHp({
        value: this.system.hp.value,
        max: this.system.hp.max,
        amount: normalizedAmount
      });
      await this.update({ "system.hp.value": newHp });
      if (newHp > 0) await this.toggleStatusEffect("downed", { active: false });
      Hooks.callAll("lyrianHealing", this, normalizedAmount);
      return newHp;
    });
  }

  /* -------------------------------------------- */

  /**
   * Flag Downed on dropping to 0 HP and Mortal Wound on dropping to negative
   * max HP. Only a drop across the line counts: hitting someone who is already
   * down neither downs them again nor adds to the injuries they will roll.
   * @param {number} hp        HP after the damage.
   * @param {number} [previous] HP before it. Omitted, any HP at or below 0 counts.
   * @returns {Promise<object|null>} What the result card should say, if it changed anything.
   */
  async _checkDowned(hp, previous = Infinity) {
    const max = this.system.hp.max;
    // HP set to 0 by hand downs nobody, so the next hit does.
    const has = (status) => Boolean(this.statuses?.has?.(status));
    const { mortal, downed } = downedTransition({
      previous, hp, max, marked: has("downed") || has("dead"), markedMortal: has("mortalWound") || has("dead")
    });
    if (!mortal && !downed) return null;

    // Grunts die outright; everyone else goes down.
    if ((this.type === "npc" || this.type === "monster") && this.system.diesWhenDropped) {
      if (!downed) return null;
      await this.toggleStatusEffect("dead", { active: true, overlay: true });
      return { outcome: "defeated" };
    }

    if (downed) {
      await this.toggleStatusEffect("downed", { active: true });
      await this.toggleStatusEffect("prone", { active: true });
      if (this.type === "character") {
        await this.update({
          "system.encounter.downedThisEncounter": this.system.encounter.downedThisEncounter + 1
        });
      }
      Hooks.callAll("lyrianDowned", this);
    }

    if (mortal) {
      await this.toggleStatusEffect("downed", { active: true });
      await this.toggleStatusEffect("mortalWound", { active: true });
    }

    return {
      outcome: mortal ? "mortal" : "downed",
      note: mortal ? game.i18n.localize("LYRIAN.Result.MortalNote") : ""
    };
  }

  /* -------------------------------------------- */
  /*  Encounter conclusion                         */
  /* -------------------------------------------- */

  /* -------------------------------------------- */
  /*  Cover and size                               */
  /* -------------------------------------------- */

  /**
   * Effective defences against one attacker, accounting for cover and the
   * size difference between the two combatants.
   *
   * Cover raises Evasion (and Guard for high cover). Size works both ways:
   * a larger target is easier to hit, a smaller one harder.
   *
   * @param {object} [options]
   * @param {string} [options.cover]     none | low | high | full
   * @param {Actor}  [options.attacker]  Used for the size comparison.
   * @returns {{evasion, dodgeEvasion, guard, blockGuard, untargetable, notes}}
   */
  /**
   * Installed Mod text this actor still has to apply by hand, for a card.
   * @param {"attack"|"defence"} context
   * @param {object} [options]
   * @param {Item|null} [options.weapon]  The attacking weapon, for an attack.
   * @returns {{name: string, text: string}[]}
   */
  modReminders(context, { weapon = null } = {}) {
    const equipment = this.system.equipment ?? {};
    return modReminders(this.items, {
      context,
      weapon,
      activeArmorIds: new Set([equipment.armor?.id, equipment.shield?.id].filter(Boolean)),
      heldWeaponIds: new Set((equipment.weapons ?? []).map((held) => held.id))
    });
  }

  getDefencesAgainst({ cover = "none", attacker = null } = {}) {
    const c = LYRIAN.cover[cover] ?? LYRIAN.cover.none;
    const notes = [];

    let evasion = this.system.evasion + c.evasion;
    let guard = this.system.guard + c.guard;
    if (c.evasion || c.guard) notes.push(game.i18n.localize(c.label));

    // Size: each step of difference shifts Evasion by 1 in the smaller
    // creature's favour. A Huge target is easy to hit; a Tiny one is not.
    if (attacker) {
      const sizes = Object.keys(LYRIAN.creatureSizes);
      const diff = sizes.indexOf(attacker.system.size) - sizes.indexOf(this.system.size);
      if (diff) {
        evasion += diff;
        notes.push(`${diff > 0 ? "+" : ""}${diff} size`);
      }
    }

    // Attacks against a downed character are Sure Hit and Full Pierce.
    const downed = Boolean(this.statuses?.has?.("downed"));
    if (downed) notes.push(game.i18n.localize("LYRIAN.Status.Downed"));

    return {
      evasion,
      // The sheet's Dodge, moved by cover and size like Evasion. A monster's
      // printed Dodge is not always Evasion + 13, so it is not rebuilt here.
      dodgeEvasion: (Number(this.system.dodgeEvasion) || 0) + (evasion - (Number(this.system.evasion) || 0)),
      downed,
      guard,
      blockGuard: this.system.blockGuard + c.guard,
      untargetable: !!c.untargetable,
      notes
    };
  }

  /** Squares this creature occupies, from its size. */
  get spaceOccupied() {
    return LYRIAN.creatureSizes[this.system.size]?.space ?? 1;
  }

  /* -------------------------------------------- */
  /*  Interlude and progression                    */
  /* -------------------------------------------- */

  /**
   * Spend interlude points. Returns false if the character cannot afford it.
   * @param {number} points
   * @param {string} reason  Recorded in chat so the table can audit spending.
   */
  async spendInterludePoints(points, reason = "") {
    if (this.type !== "character") return false;
    points = positiveInteger(points);
    if (!points) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.InvalidAmount"));
      return false;
    }
    const available = this.system.interlude.points;
    if (points > available) {
      ui.notifications.warn(
        game.i18n.format("LYRIAN.Warn.NotEnoughInterlude", { name: this.name, points })
      );
      return false;
    }
    await this.update({ "system.interlude.points": available - points });
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<p>${game.i18n.format("LYRIAN.Msg.InterludeSpent", {
        name: this.name,
        points,
        reason: reason || game.i18n.localize("LYRIAN.Interlude.GenericAction")
      })}</p>`
    });
    return true;
  }

  /**
   * Commit EXP to the spirit core. Spending EXP *is* how the core grows, so
   * this is the single place progression happens.
   * @param {number} exp
   * @param {string} reason
   * @param {object}  [options]
   * @param {boolean} [options.announce]  Overrides the announceExpSpending setting.
   */
  async spendExp(exp, reason = "", options = {}) {
    if (this.type !== "character") return false;
    exp = positiveInteger(exp);
    if (!exp) {
      ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.InvalidAmount"));
      return false;
    }
    if (exp > this.system.exp.available) {
      ui.notifications.warn(
        game.i18n.format("LYRIAN.Warn.NotEnoughExp", { name: this.name, exp })
      );
      return false;
    }
    if (skyboundTrialBlocksSpend(this.system, exp)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.SkyboundTrial", {
        name: this.name, limit: LYRIAN.skyboundTrial.spiritCoreLimit
      }));
      return false;
    }

    const before = this.system.spiritCore;
    await this.update({ "system.exp.spent": this.system.exp.spent + exp });
    const after = this.system.spiritCore;

    // Announce crossing a milestone, since it loosens the skill rank cap.
    for (const crossed of LYRIAN.spiritCoreMilestones.filter(
      (m) => m.threshold > before && m.threshold <= after
    )) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<p class="lyrian-banner">${game.i18n.format(crossed.message, {
          name: this.name, core: crossed.threshold, cap: this.system.skillCap
        })}</p>`
      });
    }

    // Levelling a class routes through here, so this fires on every advance.
    // The milestone banner above is deliberately not suppressed: crossing a
    // tier loosens the skill rank cap, which the table needs to see.
    const announce = options.announce
      ?? game.settings.get("lyrian-chronicles", "announceExpSpending");
    if (announce) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<p>${game.i18n.format("LYRIAN.Msg.ExpSpent", {
          name: this.name,
          exp,
          reason: reason || game.i18n.localize("LYRIAN.Interlude.Training"),
          core: after
        })}</p>`
      });
    }
    return true;
  }

  /**
   * Use one of a consumable (a potion, elixir, flask or poison): pay what it
   * lists to use ("1 AP", "0 AP, 2 Mana"), show it in chat, and use one up.
   * @param {string} itemId
   */
  async useConsumable(itemId) {
    if (!requireActorActionPermission(this)) return null;
    if (!(await this.#wantsConsumable(this.items.get(String(itemId ?? ""))))) return null;
    const action = await runExclusiveActorAction(this, () => this._useConsumable(itemId));
    if (!action.started) {
      ui.notifications.warn(game.i18n.localize(actionLockWarningKey(action.reason)));
    }
    return action.value;
  }

  /** Ask before a healing potion is drunk at full HP. */
  async #wantsConsumable(item) {
    const { DialogV2 } = foundry.applications.api;
    if (!consumableEffect(item)?.heal || this.system.hp.value < this.system.hp.max
      || typeof DialogV2?.confirm !== "function") return true;
    return DialogV2.confirm({
      window: { title: item.name },
      content: `<p>${game.i18n.format("LYRIAN.Consumable.FullHp", { name: foundry.utils.escapeHTML(this.name) })}</p>`,
      rejectClose: false
    });
  }

  async _useConsumable(itemId) {
    const item = this.items.get(String(itemId ?? ""));
    if (!item || !isConsumable(item)) return null;
    const quantity = Math.trunc(Number(item.system.quantity) || 0);
    if (quantity < 1) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.ConsumableEmpty", { name: item.name }));
      return null;
    }

    // Anything that would make it a waste is said before it is paid for.
    const effect = consumableEffect(item);
    const key = consumableKey(item);
    if (effect?.once && (this.system.boosts ?? []).some((boost) => boost.key === key)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Consumable.AlreadyActive", { name: item.name }));
      return null;
    }
    const weapon = effect?.poison
      ? (this.system.equipment?.weapons ?? []).find((held) => held.system?.group !== "wand") ?? null : null;
    if (effect?.poison && !weapon) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Consumable.NoWeapon", { name: item.name }));
      return null;
    }

    let costText = activationCostOf(item);
    if (!costText) {
      // Dropped before the cost was kept on the item: read the compendium entry.
      const sourceId = item.getFlag("lyrian-chronicles", "officialEquipment")?.sourceItemId;
      let entry = null;
      try {
        entry = sourceId ? await game.packs.get("lyrian-chronicles.consumables")?.getDocument(sourceId) : null;
      } catch {
        entry = null;
      }
      costText = String(entry?.system?.activationCost ?? "");
    }
    const cost = parseActivationCost(costText);
    let paid = null;
    if (cost.ap || cost.mana) {
      paid = await this.spendResources({ ap: cost.ap, mana: cost.mana });
      if (!paid) return null;
    }

    const { results, fallen } = effect ? await this.#applyConsumable(item, { effect, key, weapon }) : { results: [], fallen: null };
    const targets = effect?.throw
      ? Array.from(game.user.targets ?? []).map((token) => token.document?.uuid).filter(Boolean) : [];
    await item.postToChat({
      used: true, spent: paid, results,
      consumable: effect?.throw ? { key, name: item.name, targets, actorUuid: this.uuid } : null
    });
    if (fallen) await postResultCard({ actor: this, ...fallen });
    // Counted again: posting the card took a moment, and the stack may have
    // been bought into or sold from meanwhile.
    const left = Math.max(0, Math.trunc(Number(item.system.quantity) || 0) - 1);
    if (left > 0) await item.update({ "system.quantity": left });
    else if (this.items.has(item.id)) await item.delete();
    return { item, cost, remaining: left };
  }

  /**
   * What a consumable does to whoever uses it.
   * @returns {Promise<{results: {label: string, value: string|number}[], fallen: object|null}>}
   *   What happened, for the card, and the card for going down if it did that.
   */
  async #applyConsumable(item, { effect, key, weapon }) {
    const results = [];
    const tell = (label, value) => results.push({ label: game.i18n.localize(`LYRIAN.Consumable.${label}`), value });
    const change = async (pool, value) => { await this.update({ [`system.${pool}.value`]: value }); };

    const damage = effect.trueDamage ?? (effect.trueDamagePerToughness ?? 0) * this.system.stats.toughness.total;
    // Going down from it is said after the card that shows why.
    let fallen = null;
    if (damage > 0) {
      const hit = await this.applyDamage(damage, { trueDamage: true, fallenLater: true });
      tell("TrueDamage", hit.dealt);
      fallen = hit.fallen;
    }

    const boost = effect.lasting ? boostRecord({ key, name: item.name, img: item.img ?? "", lasting: effect.lasting }) : null;
    if (boost && !(effect.endsIfDowned && this.system.hp.value <= 0)) {
      if (!effect.tempHp) await this.addBoost(boost);
      tell("Lasts", game.i18n.localize(`LYRIAN.Consumable.Until.${effect.lasting.until}`));
    }
    // "Temporary HP does not stack": the higher of the two.
    if (effect.tempHp) {
      await this.grantTempHp(effect.tempHp, boost);
      tell("TempHp", effect.tempHp);
    }
    if (effect.loseHp) {
      const before = this.system.hp.value;
      await change("hp", before - effect.loseHp);
      tell("LosesHp", effect.loseHp);
      fallen = await this._checkDowned(before - effect.loseHp, before) ?? fallen;
    }
    if (effect.heal) {
      const before = this.system.hp.value;
      const after = await this.applyHealing(effect.heal);
      tell("Heals", `${Math.max(0, after - before)} (${before} → ${after})`);
    }
    for (const pool of ["mana", "rp"]) {
      if (!effect[pool]) continue;
      const { value, max } = this.system[pool];
      const after = Math.max(value, Math.min(max, value + effect[pool]));
      await change(pool, after);
      tell(pool === "mana" ? "Mana" : "Rp", `+${after - value}`);
    }
    if (weapon) {
      await weapon.update({ "system.poison.name": item.name, "system.poison.hitsRemaining": effect.poison.hits });
      tell("Poisoned", weapon.name);
      tell("Rounds", effect.poison.rounds);
    }
    if (effect.note) tell("ByHand", game.i18n.localize("LYRIAN.Consumable.ReadText"));
    return { results, fallen };
  }

  /** The Train interlude action: "You gain 25 exp." */
  async train() {
    if (!(await this.spendInterludePoints(1, game.i18n.localize("LYRIAN.Action.Train")))) return false;
    await this.update({ "system.exp.total": (Number(this.system.exp.total) || 0) + LYRIAN.progression.trainExp });
    return true;
  }

  /**
   * The Recover interlude action: clears one injury.
   * @param {string} [injuryId]  Defaults to the first injury carried.
   */
  async recoverInjury(injuryId) {
    const injuries = this.items.filter((i) => i.type === "injury" && !i.system.suppressed);
    if (!injuries.length) {
      return ui.notifications.info(game.i18n.localize("LYRIAN.Msg.NoInjuries"));
    }

    const injury = injuryId ? this.items.get(injuryId) : injuries[0];
    if (!injury) return;

    const paid = await this.spendInterludePoints(1, game.i18n.localize("LYRIAN.Interlude.Recover"));
    if (!paid) return;

    await injury.delete();
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<p>${game.i18n.format("LYRIAN.Msg.InjuryHealed", {
        name: this.name, injury: injury.name
      })}</p>`
    });
  }

  /**
   * The Rest interlude action: full HP and mana, plus 20% of each as temporary.
   */
  async takeRest() {
    // First: Blood Elixir lowers the maximum "until the end of your next rest".
    await this.endBoosts("rest");
    await this.clearPoisons();
    const tempHp = Math.floor(this.system.hp.max * 0.2);
    const tempMana = Math.floor(this.system.mana.max * 0.2);

    // Resting fills HP and mana; it never takes away an overheal or overcharge.
    await this.update({
      "system.hp.value": Math.max(this.system.hp.value, this.system.hp.max),
      // "Only the higher number will take effect."
      "system.hp.temp": Math.max(Number(this.system.hp.temp) || 0, tempHp),
      "system.mana.value": Math.max(this.system.mana.value, this.system.mana.max),
      "system.mana.temp": Math.max(Number(this.system.mana.temp) || 0, tempMana)
    });

    await this.toggleStatusEffect("downed", { active: false });
    await this.toggleStatusEffect("mortalWound", { active: false });
    await this.toggleStatusEffect("prone", { active: false });

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<p>${game.i18n.format("LYRIAN.Msg.Rested", {
        name: this.name, hp: tempHp, mana: tempMana
      })}</p>`
    });
  }

  /**
   * Roll 1d10 on the injury table and create the matching Injury item.
   */
  async rollInjury() {
    if (!requireActorActionPermission(this)) return null;
    const roll = await new Roll("1d10").evaluate();
    const entry = LYRIAN.injuryTable[roll.total];
    const name = game.i18n.localize(entry.label);

    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      flavor: `${game.i18n.localize("LYRIAN.Roll.Injury")} — <strong>${name}</strong>`
    });

    await this.createEmbeddedDocuments("Item", [
      {
        name,
        type: "injury",
        img: "icons/svg/blood.svg",
        system: { injuryKey: entry.key, rolled: roll.total, fromDowned: true }
      }
    ]);

    return entry;
  }
}
