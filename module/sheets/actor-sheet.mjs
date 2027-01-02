import { untilText } from "../documents/ability-use.mjs";
import { HeldRender } from "../rules/held-render.mjs";
import { raceChoiceSlots } from "../rules/race-choices.mjs";
import { elementNames } from "../rules/elements.mjs";
import { classWaiver } from "../rules/race-traits.mjs";
import { carriedKind, carrierLoad, carrierOf, unitsAfter } from "../rules/carriers.mjs";
import { openShopWindow } from "../trade/shop-service.mjs";
import { requiredProficiency } from "../rules/equipment-import.mjs";
import { classLevelText, classPassiveRows, poolPoints, withPoolPoints } from "../rules/class-passives.mjs";
import { breakthroughChoiceSlots, breakthroughNeedsChoice } from "../rules/breakthrough-effects.mjs";
import { LYRIAN } from "../config.mjs";
import { adjustResourcePool } from "../rules/resource-utils.mjs";
import {
  ARMOR_PROFICIENCIES,
  COMMON_WEAPON_PROFICIENCIES,
  OTHER_WEAPON_PROFICIENCIES,
  SPECIALIZED_WEAPON_PROFICIENCIES,
  canonicalProficiency,
  collectActorProficiencies,
  proficiencyKey
} from "../rules/proficiencies.mjs";
import {
  classExpCost,
  classFeatureGrants,
  normalizeClassLevel,
  raceAncestryRequirement,
  repeatedBreakthroughCost,
  raceSkillGrant,
  selectedRaceSkillBonuses
} from "../rules/progression.mjs";
import { collectWorshipBenefits, DIVINES } from "../rules/worship.mjs";
import { convertOfficialEquipment } from "../rules/equipment-import.mjs";
import { confirmItemRequirements } from "../rules/requirements.mjs";
import { skyboundTrialBlocksSpend, skyboundTrialStatus } from "../rules/skybound-trial.mjs";
import {
  artificeCSlots,
  compatibleModTargets,
  cSlotOverflow,
  cSlotsUsedOn,
  installedModFlag,
  isArtificeHost,
  isCompatibleModTarget,
  isCraftingMod,
  modInSlot,
  modsInstalledOn,
  stockModData
} from "../rules/mod-installation.mjs";
import { hybridAncestryFamily, prepareHybridAncestryData } from "../rules/hybrid-race.mjs";
import { bonusFieldRows } from "../rules/bonus-fields.mjs";
import { modEffectSummary } from "../rules/mod-effects.mjs";
import { isHeaderOnlyRender } from "../rules/sheet-refresh.mjs";
import { usedThisRound, duplicatesOwnedAbility, withoutGranted } from "../rules/ability-sections.mjs";
import { captureScroll, restoreScroll } from "../rules/scroll-state.mjs";
import {
  sharedWithEveryone,
  sharingRows,
  sharingUpdate,
  viewerNames
} from "../rules/sheet-sharing.mjs";

/**
 * On a sheet the reader may only view, these controls still work: switching
 * tab and opening an item to read it. Everything else that would act for the
 * actor is switched off; posting to chat is too, since it needs an owner.
 */
const READONLY_ALLOWED = '[data-action="tab"], [data-action="editItem"], [data-action="openShop"]';
import { parseMonsterAttackProfile } from "../rules/monster-attack.mjs";
import { collapseKey } from "../rules/collapsible.mjs";
import { weaponsDisplacedBy } from "../rules/weapon-slots.mjs";
import { dualWieldHands, pendingDualWieldWeaponId } from "../rules/dual-wield.mjs";
import { damageTypeChoices } from "../rules/damage-types.mjs";
import { craftActionOptions, craftStatus } from "../rules/crafting-session.mjs";
import { queueDocumentWrite } from "../rules/action-transactions.mjs";
import {
  characterExportData,
  OLDEST_CHARACTER_FILE,
  characterExportFileName,
  characterImportPlan,
  completeImportPlan
} from "../rules/character-transfer.mjs";
import { injuryChangeList } from "../rules/injuries.mjs";
import { activationCostOf, isConsumable } from "../rules/consumables.mjs";
import {
  craftSkillFor,
  CUSTOM_OUTPUT_TYPES,
  normalizeCraftProject
} from "../rules/crafting.mjs";

const { ActorSheetV2 } = foundry.applications.sheets;
const { HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Character and NPC sheet.
 */

/** The race family whose subraces a primary race (or hybrid) must choose from. */
function expectedAncestryFamily(primaryRace) {
  const hybrid = primaryRace?.getFlag?.("lyrian-chronicles", "hybridRace");
  return hybrid?.ancestryPrimaryRace
    || hybridAncestryFamily(hybrid?.type, primaryRace?.name)
    || primaryRace?.name;
}

export class LyrianActorSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["lyrian", "sheet", "actor"],
    // 820 was chosen for a layout that could not go narrower. Everything
    // wraps now, so the sheet opens smaller and leaves the table visible.
    position: { width: 720, height: 780 },
    window: { resizable: true },
    form: { submitOnChange: true },
    actions: {
      rollSkill: LyrianActorSheet.#onRollSkill,
      addExpertise: LyrianActorSheet.#onAddExpertise,
      removeExpertise: LyrianActorSheet.#onRemoveExpertise,
      rollAttribute: LyrianActorSheet.#onRollAttribute,
      rollArtisan: LyrianActorSheet.#onRollArtisan,
      rollGathering: LyrianActorSheet.#onRollGathering,
      rollSave: LyrianActorSheet.#onRollSave,
      rollInitiative: LyrianActorSheet.#onRollInitiative,
      rollInjury: LyrianActorSheet.#onRollInjury,
      attack: LyrianActorSheet.#onAttack,
      universalAttack: LyrianActorSheet.#onUniversalAttack,
      multiAttack: LyrianActorSheet.#onMultiAttack,
      monsterAttack: LyrianActorSheet.#onMonsterAttack,
      useItem: LyrianActorSheet.#onUseItem,
      postItem: LyrianActorSheet.#onPostItem,
      browsePack: LyrianActorSheet.#onBrowsePack,
      adjustPick: LyrianActorSheet.#onAdjustPick,
      endBoost: LyrianActorSheet.#onEndBoost,
      adjustClassLevel: LyrianActorSheet.#onAdjustClassLevel,
      allocateRaceSkills: LyrianActorSheet.#onAllocateRaceSkills,
      chooseRequiredAncestry: LyrianActorSheet.#onChooseRequiredAncestry,
      addProficiency: LyrianActorSheet.#onAddProficiency,
      removeProficiency: LyrianActorSheet.#onRemoveProficiency,
      createItem: LyrianActorSheet.#onCreateItem,
      editItem: LyrianActorSheet.#onEditItem,
      deleteItem: LyrianActorSheet.#onDeleteItem,
      toggleEquip: LyrianActorSheet.#onToggleEquip,
      useConsumable: LyrianActorSheet.#onUseConsumable,
      adjustQuantity: LyrianActorSheet.#onAdjustQuantity,
      adjustResource: LyrianActorSheet.#onAdjustResource,
      refreshTurn: LyrianActorSheet.#onRefreshTurn,
      startEncounter: LyrianActorSheet.#onStartEncounter,
      takeRest: LyrianActorSheet.#onTakeRest,
      recoverInjury: LyrianActorSheet.#onRecoverInjury,
      spendExpPrompt: LyrianActorSheet.#onSpendExp,
      train: LyrianActorSheet.#onTrain,
      openCharacterCreation: LyrianActorSheet.#onOpenCharacterCreation,
      exportCharacter: LyrianActorSheet.#onExportCharacter,
      importCharacter: LyrianActorSheet.#onImportCharacter,
      openTrade: LyrianActorSheet.#onOpenTrade,
      openShop: LyrianActorSheet.#onOpenShop,
      openWorldActor: LyrianActorSheet.#onOpenWorldActor,
      adjustCarried: LyrianActorSheet.#onAdjustCarried,
      shareSheet: LyrianActorSheet.#onShareSheet,
      addProject: LyrianActorSheet.#onAddProject,
      removeProject: LyrianActorSheet.#onRemoveProject,
      addProjectMaterial: LyrianActorSheet.#onAddProjectMaterial,
      removeProjectMaterial: LyrianActorSheet.#onRemoveProjectMaterial,
      addProjectMod: LyrianActorSheet.#onAddProjectMod,
      removeProjectMod: LyrianActorSheet.#onRemoveProjectMod,
      craftAction: LyrianActorSheet.#onCraftAction,
      installCraftMod: LyrianActorSheet.#onInstallCraftMod,
      endCraft: LyrianActorSheet.#onEndCraft,
      restartCraft: LyrianActorSheet.#onRestartCraft,
      setProjectOutput: LyrianActorSheet.#onSetProjectOutput
    },
    dragDrop: [{ dragSelector: "[data-drag]", dropSelector: null }]
  };

  /** @override */
  static PARTS = {
    header: { template: "systems/lyrian-chronicles/templates/actor/header.hbs" },
    tabs: { template: "templates/generic/tab-navigation.hbs" },
    main: { template: "systems/lyrian-chronicles/templates/actor/tab-main.hbs" },
    skills: { template: "systems/lyrian-chronicles/templates/actor/tab-skills.hbs" },
    proficiencies: { template: "systems/lyrian-chronicles/templates/actor/tab-proficiencies.hbs" },
    abilities: { template: "systems/lyrian-chronicles/templates/actor/tab-abilities.hbs" },
    inventory: { template: "systems/lyrian-chronicles/templates/actor/tab-inventory.hbs" },
    crafting: { template: "systems/lyrian-chronicles/templates/actor/tab-crafting.hbs" },
    progression: { template: "systems/lyrian-chronicles/templates/actor/tab-progression.hbs" },
    biography: { template: "systems/lyrian-chronicles/templates/actor/tab-biography.hbs" },
    setup: { template: "systems/lyrian-chronicles/templates/actor/tab-setup.hbs" },
    limited: { template: "systems/lyrian-chronicles/templates/actor/limited.hbs" }
  };

  /** @override */
  static TABS = {
    primary: {
      tabs: [
        { id: "main", icon: "fa-solid fa-shield-halved", label: "LYRIAN.Tab.main" },
        { id: "skills", icon: "fa-solid fa-dice-d20", label: "LYRIAN.Tab.skills" },
        { id: "proficiencies", icon: "fa-solid fa-shield", label: "LYRIAN.Tab.proficiencies" },
        { id: "abilities", icon: "fa-solid fa-wand-sparkles", label: "LYRIAN.Tab.abilities" },
        { id: "inventory", icon: "fa-solid fa-sack", label: "LYRIAN.Tab.inventory" },
        { id: "crafting", icon: "fa-solid fa-hammer", label: "LYRIAN.Tab.crafting" },
        { id: "progression", icon: "fa-solid fa-gem", label: "LYRIAN.Tab.progression" },
        { id: "biography", icon: "fa-solid fa-feather", label: "LYRIAN.Tab.biography" },
        { id: "setup", icon: "fa-solid fa-gears", label: "LYRIAN.Tab.setup" }
      ],
      initial: "main"
    }
  };

  /* -------------------------------------------- */

  /** @override */
  _configureRenderParts(options) {
    const parts = super._configureRenderParts(options);
    // Limited access shows who this is, and nothing of their stats or notes.
    if (this.document.limited) return { limited: parts.limited };
    delete parts.limited;
    // NPCs have no skill sheet or interlude bookkeeping.
    if (this.document.type === "npc" || this.document.type === "monster") {
      delete parts.skills;
      delete parts.proficiencies;
      delete parts.crafting;
      delete parts.progression;
      delete parts.setup;
    }
    return parts;
  }

  /** @override */
  _prepareTabs(group) {
    const tabs = super._prepareTabs(group);
    if (this.document.type === "npc" || this.document.type === "monster") {
      delete tabs.skills;
      delete tabs.proficiencies;
      delete tabs.crafting;
      delete tabs.progression;
      delete tabs.setup;
    }
    for (const tab of Object.values(tabs)) {
      if (typeof tab.label === "string") tab.label = game.i18n.localize(tab.label);
    }
    return tabs;
  }

  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor = this.document;

    context.actor = actor;
    context.system = actor.system;
    context.config = LYRIAN;
    context.isCharacter = actor.type === "character";
    context.isNPC = actor.type === "npc" || actor.type === "monster";
    context.editable = this.isEditable;
    context.isGM = game.user.isGM;
    // A shop is the NPC itself; a token's own copy can't be set up as one.
    context.isTokenCopy = Boolean(actor.isToken);
    context.systemFields = actor.system.schema.fields;
    if (context.isNPC && context.isGM) {
      const users = game.users?.contents ?? [];
      const levels = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS;
      const everyone = sharedWithEveryone(actor.ownership, levels);
      const viewers = viewerNames(actor.ownership, users, levels).join(", ");
      context.sharing = { everyone, viewers, visible: everyone || Boolean(viewers) };
    }

    // Resource updates repaint only the persistent header. Avoid enriching
    // biography fields and rebuilding every item/skill bucket for four numbers.
    if (isHeaderOnlyRender(options)) {
      if (context.isCharacter) this._prepareWorship(context);
      return context;
    }

    context.enrichedBiography = await foundry.applications.ux.TextEditor.implementation.enrichHTML(
      actor.system.biography ?? "",
      { relativeTo: actor, rollData: actor.getRollData() }
    );

    if (context.isNPC) {
      context.enrichedTactics = await foundry.applications.ux.TextEditor.implementation.enrichHTML(
        actor.system.tactics ?? "",
        { relativeTo: actor }
      );
      context.enrichedRunningMonster = await foundry.applications.ux.TextEditor.implementation.enrichHTML(
        actor.system.runningMonster ?? "",
        { relativeTo: actor }
      );
    }

    this._prepareStats(context);
    this._prepareItems(context);
    // A subrace's description is rich text; printed with {{ }} it showed its
    // own <p> tags on the Progression tab.
    const ancestry = context.raceSummary?.ancestry;
    if (ancestry) {
      context.enrichedAncestry = await foundry.applications.ux.TextEditor.implementation.enrichHTML(
        ancestry.system.description ?? "",
        { relativeTo: ancestry }
      );
    }
    context.equipmentConflicts = [
      ...(actor.system.equipment?.armorConflicts ?? []).map(({ slot, active, item }) => ({
        message: game.i18n.format("LYRIAN.Warn.EquipmentConflict", {
          slot: game.i18n.localize(slot === "shield" ? "LYRIAN.UI.Shield" : "LYRIAN.UI.BodyArmour"),
          active: active.name,
          ignored: item.name
        })
      })),
      // A weapon with no hand free is inactive for the same reason a second
      // suit of armour is, and the inventory is where a reader looks to find
      // out why something they equipped is doing nothing.
      ...(actor.system.equipment?.weaponConflicts ?? []).map((item) => ({
        message: game.i18n.format("LYRIAN.Warn.WeaponConflict", { ignored: item.name })
      }))
    ];
    if (context.isCharacter) this._prepareSkills(context);
    if (context.isCharacter) this._prepareCrafting(context);
    if (context.isCharacter) this._prepareProficiencies(context);
    if (context.isCharacter) this._prepareWorship(context);

    return context;
  }

  /* -------------------------------------------- */

  /** @override */
  async _preparePartContext(partId, context) {
    context = await super._preparePartContext(partId, context);
    if (partId in (context.tabs ?? {})) context.tab = context.tabs[partId];
    return context;
  }

  /* -------------------------------------------- */

  /** Build display-friendly stat blocks. */
  _prepareStats(context) {
    context.mainStats = Object.entries(LYRIAN.mainStats).map(([key, label]) => ({
      key,
      label: game.i18n.localize(label),
      ...context.system.stats[key]
    }));

    context.subStatList = Object.entries(LYRIAN.subStats).map(([key, label]) => ({
      key,
      label: game.i18n.localize(label),
      ...context.system.subStats[key]
    }));
  }

  /* -------------------------------------------- */

  /** Group skills under their governing sub stat for display. */
  _prepareSkills(context) {
    const groups = {};
    for (const [key, def] of Object.entries(LYRIAN.skills)) {
      const stat = def.stat;
      groups[stat] ??= {
        key: stat,
        label: game.i18n.localize(LYRIAN.subStats[stat]),
        value: context.system.subStats[stat].total,
        skills: []
      };
      groups[stat].skills.push({
        key,
        label: game.i18n.localize(def.label),
        ...context.system.skills[key]
      });
    }
    context.skillGroups = Object.values(groups);

    context.artisanList = Object.entries(LYRIAN.artisanSkills).map(([key, label]) => ({
      key,
      label: game.i18n.localize(label),
      ...context.system.artisan[key]
    }));

    context.gatheringList = Object.entries(LYRIAN.gatheringSkills).map(([key, label]) => ({
      key,
      label: game.i18n.localize(label),
      ...context.system.gathering[key]
    }));

    context.skillCapLabel = Number.isFinite(context.system.skillCap)
      ? context.system.skillCap
      : "∞";
  }

  /** Prepare free-form projects and owned Gear stacks for the Crafting tab. */
  _prepareCrafting(context) {
    context.craftingProjects = Array.from(
      context.system.crafting?.projects ?? [],
      (project) => normalizeCraftProject(project)
    );
    context.craftingMaterialOptions = this.document.items
      // An installed Mod is Gear carrying a flag, so it would otherwise be
      // offered as raw material and consumed off the item it is fitted to.
      .filter((item) => item.type === "gear"
        && !item.getFlag("lyrian-chronicles", "installedMod"))
      .map((item) => ({
        id: item.id,
        name: item.name,
        quantity: item.system.quantity ?? 0
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // Merged onto each project rather than kept in a parallel array: the
    // template then reads one object per card and needs no lookup helper.
    // Every Mod any project has already paid for. One physical stack backs one
    // craft, so a committed Mod is neither stock nor available to a second
    // project — offering it there would charge twice for one item.
    const committed = new Map();
    context.craftingProjects.forEach((project, row) => {
      if (project.completed) return;
      for (const mod of project.installedMods ?? []) committed.set(mod.itemId, row);
    });
    context.craftingProjects = context.craftingProjects.map((project, projectRow) => {
      const status = craftStatus(project);
      const fitted = new Set((project.installedMods ?? []).map((mod) => mod.itemId));
      // Once the first die is rolled the materials are paid and the craft is
      // under way: its target, dice, tools, materials and output stay as they
      // were until it is restarted.
      const started = (project.diceSpent ?? 0) > 0;
      return {
        ...project,
        status,
        started,
        // Standard Finish succeeded but the output could not be made (it was
        // deleted mid-craft). End stays offered once a new output is dropped.
        awaitingEnd: status.finished && status.succeeds && !project.completed,
        fieldsLocked: started || !this._mayEditProjects(),
        actions: craftActionOptions(project).map((action) => ({
          ...action,
          label: game.i18n.localize(`LYRIAN.Craft.Action.${action.key}`),
          hint: action.available
            ? game.i18n.format("LYRIAN.Craft.DiceCost", { dice: action.dice })
            : game.i18n.localize(`LYRIAN.Craft.Refused.${action.reason}`)
        })),
        // Only Mods the project lists, that are still owned and not already
        // paid for, can be fitted — and only if the points are there.
        pendingMods: (project.mods ?? [])
          .map((row) => this.document.items.get(row.itemId))
          .filter((mod) => mod && !fitted.has(mod.id)
            && !(committed.has(mod.id) && committed.get(mod.id) !== projectRow))
          .map((mod) => {
            const cost = Math.max(0, Math.trunc(Number(mod.system?.craftingPoints) || 0));
            return {
              id: mod.id,
              name: mod.name,
              cost,
              affordable: status.points >= cost && !status.finished
            };
          })
      };
    });
    // Still listed as a choice even when another project has paid for it: the
    // row is a plan, not a payment. Paying twice is what `pendingMods` and
    // `installProjectMod` refuse.
    context.craftingModOptions = this.document.items
      .filter((item) => isCraftingMod(item)
        && !item.getFlag("lyrian-chronicles", "installedMod"))
      .map((item) => ({ id: item.id, name: item.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    context.craftingOutputTypes = CUSTOM_OUTPUT_TYPES.map((type) => ({
      key: type,
      label: game.i18n.localize(`LYRIAN.Craft.OutputType.${type}`)
    }));
    // Players author their own projects only when the table has opted in.
    context.canEditProjects = context.isGM
      || game.settings.get("lyrian-chronicles", "craftingPlayerProjects");
    context.taskDifficulties = Object.entries(LYRIAN.taskDifficulty).map(([dc, label]) => ({
      dc: Number(dc),
      label: game.i18n.localize(label)
    }));
  }

  /** Collect automatic and player-selected proficiencies without duplicates. */
  _prepareProficiencies(context) {
    const proficiency = collectActorProficiencies(this.document);
    proficiency.automatic = Object.fromEntries(
      Object.entries(proficiency.groups).map(([kind, entries]) => [
        kind, entries.filter((entry) => entry.granted)
      ])
    );
    for (const source of proficiency.sources) {
      for (const choice of source.choices) choice.title = game.i18n.localize(choice.titleKey);
    }
    // The rulebook's names, offered while typing: gear only follows a
    // proficiency whose name it recognises.
    const suggest = (kind, names) => {
      const owned = new Set(proficiency.groups[kind].map((entry) => entry.key));
      return names.filter((name) => !owned.has(proficiencyKey(name)));
    };
    proficiency.suggestions = {
      weapons: suggest("weapons", [
        ...COMMON_WEAPON_PROFICIENCIES, ...SPECIALIZED_WEAPON_PROFICIENCIES, ...OTHER_WEAPON_PROFICIENCIES
      ]),
      armor: suggest("armor", [...ARMOR_PROFICIENCIES])
    };
    context.proficiency = proficiency;
  }

  /** Explain whether the selected worship has an active rules benefit. */
  _prepareWorship(context) {
    context.divines = Object.values(DIVINES);
    context.worship = collectWorshipBenefits(this.document);
  }

  /* -------------------------------------------- */

  /** Sort owned items into sheet sections. */
  _prepareItems(context) {
    const buckets = {
      weapons: [],
      armor: [],
      abilities: [],
      reactions: [],
      encounterStart: [],
      encounterConclusion: [],
      passives: [],
      classes: [],
      breakthroughs: [],
      races: [],
      gear: [],
      equipment: [],
      injuries: [],
      installedMods: [],
      modStock: []
    };

    for (const item of this.document.items) {
      switch (item.type) {
        case "weapon":
          buckets.weapons.push(item);
          break;
        case "armor":
          buckets.armor.push(item);
          break;
        case "ability":
        case "monsterAbility":
          if (item.system.timing === "passive") buckets.passives.push(item);
          else if (item.system.timing === "encounterStart") buckets.encounterStart.push(item);
          else if (item.system.timing === "encounterConclusion")
            buckets.encounterConclusion.push(item);
          else if (item.system.isReaction) buckets.reactions.push(item);
          else buckets.abilities.push(item);
          break;
        case "class":
          buckets.classes.push(item);
          break;
        case "breakthrough":
          buckets.breakthroughs.push(item);
          break;
        case "race":
          buckets.races.push(item);
          break;
        case "gear":
          if (item.getFlag("lyrian-chronicles", "installedMod")) buckets.installedMods.push(item);
          else buckets.gear.push(item);
          break;
        case "equipment":
          // Mods keep the equipment type so their install data survives, but
          // they are stock for crafting, not "other official gear". A Mod a
          // crafting project fitted keeps that type too, and belongs under the
          // item it was fitted to.
          if (item.getFlag("lyrian-chronicles", "installedMod")) buckets.installedMods.push(item);
          else if (isCraftingMod(item)) buckets.modStock.push(item);
          else buckets.equipment.push(item);
          break;
        case "injury":
          buckets.injuries.push(item);
          break;
      }
    }

    context.items = buckets;
    // An upgrade and its base share one use a round, so both are dimmed.
    context.spentAbilities = Object.fromEntries(this.document.items
      .filter((item) => ["ability", "monsterAbility"].includes(item.type) && usedThisRound(item, this.document.items))
      .map((item) => [item.id, true]));
    // Potions, elixirs, flasks and poisons get a Use button showing their cost.
    context.consumables = Object.fromEntries(buckets.gear.filter(isConsumable).map((item) => [
      item.id, { cost: activationCostOf(item) }
    ]));
    // Which stacks can sit in a rig, how many do, and how full each rig is.
    const load = carrierLoad(this.document.items);
    context.carried = Object.fromEntries(buckets.gear.flatMap((item) => {
      const carrier = load.carriers[carriedKind(item)];
      if (!carrier) return [];
      const inside = load.inside[item.id] ?? 0;
      return [[item.id, {
        name: carrier.name, inside,
        canAdd: unitsAfter(item, this.document.items, 1) > inside,
        burden: (item.system.totalBurden ?? 0) - inside * item.system.burden
      }]];
    }));
    context.carriers = Object.fromEntries(Object.values(load.carriers).map((carrier) => [carrier.id, carrier]));
    context.boosts = Array.from(this.document.system.boosts ?? [], (boost) => ({
      key: boost.key, img: boost.img || "icons/svg/aura.svg",
      name: boost.condition && boost.value ? `${boost.name} ${boost.value}` : boost.name,
      summary: [
        boost.from,
        ...Object.entries(boost.caps ?? {}).map(([key, value]) => game.i18n.format(`LYRIAN.Consumable.Cap.${key}`, { value })),
        ...Object.entries(boost.changes ?? {}).filter(([, value]) => value).map(([change, value]) =>
          game.i18n.format(`LYRIAN.Consumable.Change.${change}`, { value: change === "speed" || value < 0 ? value : `+${value}` })),
        game.i18n.format("LYRIAN.Consumable.EndsAt", { when: untilText(boost) })
      ].filter(Boolean).join(" · ")
    }));
    // What each injury takes off, so the row says more than its name.
    // Effects that are not a number on the sheet get a reminder of their own.
    context.injuryEffects = Object.fromEntries(buckets.injuries.map((injury) => {
      const key = injury.system.injuryKey;
      const parts = injuryChangeList(key)
        .map(({ key: stat, value }) => game.i18n.format(`LYRIAN.Injury.Change.${stat}`, { value }));
      const noteKey = `LYRIAN.Injury.Note.${key}`;
      if (key && game.i18n.has?.(noteKey)) parts.push(game.i18n.localize(noteKey));
      return [injury.id, parts.join(", ")];
    }));

    // Manual bonuses, and what installed Mods already apply on their own.
    const actor = this.document;
    context.bonusFields = bonusFieldRows(actor._source?.system ?? {});
    context.modEffects = (actor.system.equipment?.modEffects ?? []).map(({ mod }) => ({
      name: String(mod.name ?? "").split(/\s+[—–]\s+/)[0],
      summary: modEffectSummary(mod, (key) => game.i18n.localize(key))
    }));
    // Always offered. An ability can call for an unarmed strike while a weapon
    // is held, and hiding the row left no way to roll one.
    context.showUniversalAttacks = Boolean(actor.usesUniversalAttacks);
    // A printed attack only gets a Roll button when it can be rolled ("None"
    // is text too).
    const official = context.isNPC ? context.system.official : null;
    context.monsterAttackRollable = {
      light: Boolean(official?.enabled && parseMonsterAttackProfile(official.lightAttack)),
      heavy: Boolean(official?.enabled && parseMonsterAttackProfile(official.heavyAttack))
    };
    context.heldWeapons = context.system.equipment?.weapons ?? [];
    context.weaponConflicts = context.system.equipment?.weaponConflicts ?? [];
    context.dualWielding = Boolean(context.system.equipment?.dualWielding);

    // The overview lists what is in hand. Everything else is offered as a
    // switch rather than a second set of attack buttons, so the sheet can
    // never show two weapons swinging at once.
    const heldIds = new Set(context.heldWeapons.map((weapon) => weapon.id));
    // The off-hand light attack that is currently free, so the button can say
    // 0 AP rather than leaving the player to spend AP finding out.
    const freeWeaponId = pendingDualWieldWeaponId({
      ...dualWieldHands(context.system.equipment),
      openerId: context.system.turn?.dualWieldOpenerId ?? "",
      used: Boolean(context.system.turn?.dualWieldUsed)
    });
    // Whether the universal row's "no weapon equipped" hint is true. It was
    // shown regardless, above the weapons, and read as the main attack.
    context.anyWeaponHeld = buckets.weapons.some((weapon) => heldIds.has(weapon.id));
    // The inventory's wield button shows what its click does: held or not.
    context.weaponHeld = Object.fromEntries(buckets.weapons.map((weapon) => [weapon.id, heldIds.has(weapon.id)]));
    context.weaponRows = buckets.weapons.map((weapon) => ({
      item: weapon,
      held: heldIds.has(weapon.id),
      // Equipped, but there is no hand free for it.
      conflicted: Boolean(weapon.system.equipped) && !heldIds.has(weapon.id),
      dualWieldFree: weapon.id === freeWeaponId,
      // Grouped per row with the current type already marked, so the picker
      // needs no comparison and no depth-climbing in the template.
      damageTypeChoices: damageTypeChoices(LYRIAN.damageTypes, {
        localize: (key) => game.i18n.localize(key),
        selected: weapon.system.damageType
      })
    }));

    // The same picker for unarmed strikes, whose type lives on the actor
    // because there is no weapon Item to carry it.
    context.universalDamageTypeChoices = damageTypeChoices(LYRIAN.damageTypes, {
      localize: (key) => game.i18n.localize(key),
      selected: context.system.universalDamageType
    });

    // A deleted target must not make its installed Mod disappear from the sheet.
    const ownedIds = new Set(this.document.items.map((item) => item.id));
    const orphaned = buckets.installedMods.filter((mod) =>
      !ownedIds.has(mod.getFlag("lyrian-chronicles", "installedMod")?.targetItemId));
    if (orphaned.length) {
      buckets.gear.push(...orphaned);
      buckets.installedMods = buckets.installedMods.filter((mod) => !orphaned.includes(mod));
    }

    const granted = this.document.items.filter(
      (item) => item.type === "ability" && item.getFlag("lyrian-chronicles", "featureSource")
    );
    for (const key of ["abilities", "reactions", "encounterStart", "encounterConclusion", "passives"]) {
      buckets[key] = withoutGranted(buckets[key], granted);
    }

    // One list rather than four. Splitting actions, reactions and the two
    // encounter timings into separate sections meant deciding which heading an
    // ability belonged under before you could find it; the timing is shown on
    // each row instead. Order still reads actions, reactions, then encounter.
    buckets.activeAbilities = [
      ...buckets.abilities,
      ...buckets.reactions,
      ...buckets.encounterStart,
      ...buckets.encounterConclusion
    ];

    const featureView = (item) => ({
      item,
      role: item.getFlag("lyrian-chronicles", "featureSource")?.role ?? "Trait",
      requiredLevel: item.getFlag("lyrian-chronicles", "featureSource")?.requiredLevel ?? 0,
      usable: item.system.timing !== "passive"
    });
    context.breakthroughFeatures = granted.filter(
      (item) => item.getFlag("lyrian-chronicles", "featureSource")?.kind === "breakthrough"
    ).map((item) => ({
      ...featureView(item),
      role: item.getFlag("lyrian-chronicles", "featureSource")?.sourceName ?? ""
    }));
    const proficiencyTrainings = new Set(collectActorProficiencies(this.document).sources
      .filter((source) => source.choices.some((choice) => !choice.complete)).map((source) => source.name));
    context.breakthroughRows = buckets.breakthroughs.map((item) => ({
      item,
      slots: breakthroughChoiceSlots(item, this.document.items),
      needsChoice: breakthroughNeedsChoice(item),
      needsProficiency: proficiencyTrainings.has(item.name)
    }));
    context.classRows = buckets.classes.map((item) => ({ item, passives: classPassiveRows(item) }));
    context.racialTraits = granted.filter(
      (item) => item.getFlag("lyrian-chronicles", "featureSource")?.kind === "race"
    ).map(featureView);
    context.classGroups = buckets.classes.map((classItem) => ({
      item: classItem,
      level: classItem.system.abilitiesUnlocked,
      features: granted
        .filter((item) => item.getFlag("lyrian-chronicles", "featureSource")?.sourceItemId === classItem.id)
        .sort((a, b) => (a.system.classStep ?? 0) - (b.system.classStep ?? 0))
        .map(featureView)
    }));

    const primaryRace = buckets.races.find((item) => item.system.raceKind === "primary");
    const ancestry = buckets.races.find((item) => item.system.raceKind === "ancestry");
    const hybrid = primaryRace?.getFlag("lyrian-chronicles", "hybridRace");
    const variant = primaryRace?.system.variants?.find(
      (choice) => choice.key === primaryRace.system.selectedVariant
    );
    context.raceSummary = primaryRace ? {
      primary: primaryRace,
      ancestry,
      variant,
      displayName: hybrid?.displayName ?? primaryRace.name
    } : null;
    const expectedAncestryRace = expectedAncestryFamily(primaryRace);
    const ancestryRule = raceAncestryRequirement(expectedAncestryRace);
    context.ancestryRequirement = ancestryRule ? {
      ...ancestryRule,
      missing: !ancestry || ancestry.system.primaryRace !== expectedAncestryRace
    } : null;
    context.raceRows = buckets.races.map((item) => {
      const selection = selectedRaceSkillBonuses(item.system);
      return { item, ...selection, slots: raceChoiceSlots(item.system, this.document.items) };
    });

    // EXP actually committed to classes and breakthroughs, for cross-checking Spirit Core.
    context.expInClasses = buckets.classes.reduce((n, c) => n + c.system.expInvested, 0);
    context.expInBreakthroughs = buckets.breakthroughs.reduce(
      (n, b) => n + b.system.expCost,
      0
    );
    context.elements = elementNames(this.document.system.elements).join(", ");
    context.skybound = skyboundTrialStatus(this.document.system);
  }

  /* -------------------------------------------- */

  #heldRender = new HeldRender(this, (options) => super.render(options));

  /** @override Not while a list is open: see rules/held-render.mjs. */
  render(options = {}, _options = {}) {
    return this.#heldRender.render(typeof options === "boolean" ? { ..._options, force: options } : options);
  }

  /**
   * Expertise inputs are handled by hand.
   *
   * Foundry expands a form name like `system.skills.athletics.expertises.0.name`
   * into an object keyed "0", which an ArrayField rejects. So these inputs are
   * kept out of the form submission and written as a complete array instead.
   */
  /** Offsets held between the pre-sync capture and the post-render restore. */
  #scrollOffsets = null;

  /**
   * @override
   * Capture once, before the first part is swapped out. Nineteen handlers here
   * write to the document and each write re-renders, so without this, adding an
   * expertise or stepping a class level threw the reader back to the top.
   */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState?.(partId, newElement, priorElement, state);
    this.#scrollOffsets ??= captureScroll(this.element);
  }

  /**
   * Attach a listener to each element exactly once.
   *
   * _onRender runs after every render, including the header-only repaint that
   * follows any resource change — and that repaint leaves the other parts'
   * DOM untouched. Binding unconditionally therefore stacked another listener
   * on the same element every time a player spent AP, so one later click on a
   * section header ran the fold handler several times and flipped it back and
   * forth. Replaced elements are new nodes without the mark, so they still get
   * wired exactly once.
   *
   * The mark records the selector as well as the event type. Keyed on the type
   * alone, a second same-type listener on an element already bound by another
   * selector would be dropped without a trace.
   */
  #bindOnce(selector, type, handler) {
    const key = `${type}|${selector}`;
    for (const element of this.element.querySelectorAll(selector)) {
      const bound = element.dataset.lyrianBound?.split("\n") ?? [];
      if (bound.includes(key)) continue;
      element.dataset.lyrianBound = [...bound, key].join("\n");
      element.addEventListener(type, handler);
    }
  }

  _onRender(context, options) {
    super._onRender?.(context, options);

    // Access can change while the sheet is open (shared, unshared, Limited).
    // A render only replaces the parts it draws, so drop any part from the
    // other view: the limited block, or the full sheet's tabs.
    const wanted = new Set(Object.keys(this._configureRenderParts({})));
    for (const part of this.element.querySelectorAll("[data-application-part]")) {
      if (!wanted.has(part.dataset.applicationPart)) part.remove();
    }

    // A reader with view-only access (a monster the GM shared, another
    // player's character) can read every tab but act on nothing.
    this.element.classList.toggle("is-readonly", !this.isEditable);
    if (!this.isEditable) this.#disableForReader();

    // Owned items can be picked up: a stock Mod onto the weapon it goes into,
    // an ability to the hotbar, a potion onto another character. The rows had
    // no drag source at all, so the Mod Stock hint ("drag a mod onto the
    // weapon") described something that could not be done.
    for (const row of this.element.querySelectorAll("[data-drag-item][data-item-id]")) {
      row.draggable = this.isEditable;
    }
    this.#bindOnce("[data-drag-item][data-item-id]", "dragstart", (event) => {
      const row = event.currentTarget;
      const item = this.document.items.get(row.dataset.itemId);
      if (!item || !this.isEditable) return;
      event.stopPropagation();
      event.dataTransfer.setData("text/plain", JSON.stringify(item.toDragData()));
    });

    // Remember which sections the reader folded away. Stored on the User, so
    // two players viewing one sheet do not overwrite each other's view.
    // Folding is driven by a deliberate click on the header, never by the
    // toggle event. Several headers carry an Add button, and a click anywhere
    // in a summary opens or closes the section — so listening to toggle meant
    // pressing Add both created the item and folded away the list it went
    // into, which then also shortened the page and threw the scroll to the top.
    this.#bindOnce("details[data-collapse-scope] > summary", "click", async (event) => {
      // Let controls inside the header do their own job, without folding.
      if (event.target.closest("button, a, input, select, textarea, [data-action]")) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const section = event.currentTarget.closest("details[data-collapse-scope]");
      const { collapseScope, collapseId } = section.dataset;
      const collapsed = section.open;
      section.open = !collapsed;
      // Serialized: folding two sections quickly meant both handlers read the
      // same stored value and the second write dropped the first fold.
      await queueDocumentWrite(game.user, async () => {
        const key = collapseKey(collapseScope, collapseId);
        if (!key) return;
        // setFlag merges objects, so dropping a key from the stored state
        // never removed it and an opened section folded again on the next
        // render. Write the one key, and delete it with "-=" when opened.
        const path = "flags.lyrian-chronicles.collapsedSections";
        await game.user.update(collapsed
          ? { [`${path}.${key}`]: true }
          : { [`${path}.-=${key}`]: null });
      });
    });

    this.#bindOnce("[data-expertise-field]", "change", async (event) => {
      const { group, skill } = event.currentTarget.dataset;
      const rows = this.element.querySelectorAll(
        `[data-expertise-row][data-group="${group}"][data-skill="${skill}"]`
      );

      const expertises = Array.from(rows).map((row) => ({
        name: row.querySelector("[data-expertise-name]")?.value ?? "",
        rank: Number(row.querySelector("[data-expertise-rank]")?.value ?? 0)
      }));

      await this.document.update({ [`system.${group}.${skill}.expertises`]: expertises });
    });

    // Proficiency choices save as soon as the player changes them. These
    // controls intentionally have no form names, so the normal sheet submit
    // cannot duplicate or flatten the source-owned selection data.
    this.#bindOnce("[data-proficiency-choice-value]", "change", async (event) => {
      const row = event.currentTarget.closest("[data-proficiency-choice]");
      if (row) await LyrianActorSheet.#onSaveProficiencyChoice.call(this, event, row);
    });

    // A breakthrough's own pick (stat, skill, element) is saved on that copy.
    this.#bindOnce("[data-breakthrough-choice]", "change", (event) => {
      const { itemId, choiceKey, choiceIndex, choiceCount } = event.currentTarget.dataset;
      const value = event.currentTarget.value;
      return queueDocumentWrite(this.document, async () => {
        const item = this.document.items.get(itemId);
        if (!item) return;
        const saved = Array.isArray(item.system.choices?.[choiceKey]) ? item.system.choices[choiceKey] : [];
        const values = Array.from({ length: Number(choiceCount) || 1 }, (_, index) => saved[index] ?? "");
        values[Number(choiceIndex) || 0] = value;
        if (this.#overSkillCap(choiceKey, saved, values)) return this.render();
        await this.#keepingFull(() => item.update({ [`system.choices.${choiceKey}`]: values }));
        // A second Demon house can come with a class.
        if (choiceKey === "house") await this.#announceStartingClasses();
      });
    });

    // Which pick lists are open: every pick redraws the tab.
    for (const list of this.element.querySelectorAll("[data-keep-open]")) {
      const { keepOpen } = list.dataset;
      if (this.#openPicks.has(keepOpen)) list.open = this.#openPicks.get(keepOpen);
    }
    // The click, not "toggle": drawing the list open counts as a toggle too.
    this.#bindOnce("[data-keep-open] > summary", "click", (event) => {
      const list = event.currentTarget.parentElement;
      this.#openPicks.set(list.dataset.keepOpen, !list.open);
    });
    this.#bindOnce("[data-keep-open]", "change", (event) =>
      this.#openPicks.set(event.currentTarget.dataset.keepOpen, true));

    // Another skill to put a pool's points into: it starts with one.
    this.#bindOnce("[data-choice-add]", "change", (event) => {
      const { value } = event.currentTarget;
      // Back to "Add a skill": the browser would otherwise keep showing a pick
      // that was refused.
      event.currentTarget.value = "";
      if (value) return this.#changePool(event.currentTarget, value, 1);
    });

    // Project fields have no form names because nested ArrayFields do not round-trip
    // through Foundry form expansion. Persist the complete project list instead.
    this.#bindOnce("[data-crafting-field]", "change", async () => {
      // The controls are also disabled in the template, but that is markup a
      // client can edit. Every other project write checks this, so this one must.
      if (!this._mayEditProjects()) return;
      await this.document.update({
        "system.crafting.projects": this._readCraftingProjects()
      });
    });

    // Damage type pickers on the attack rows. No form names: a weapon's type
    // lives on the Item, and a name= here would aim the actor's own submit at
    // a path it does not have.
    this.#bindOnce("[data-damage-type]", "change", async (event) => {
      const select = event.currentTarget;
      const damageType = select.value;
      if (!LYRIAN.damageTypes[damageType]) return;
      if (select.dataset.damageType === "universal") {
        await this.document.update({ "system.universalDamageType": damageType });
        return;
      }
      const itemId = select.closest("[data-item-id]")?.dataset.itemId;
      await this.document.items.get(itemId)?.update({ "system.damageType": damageType });
    });

    // Last, once every part is in place and the page is its final height.
    restoreScroll(this.element, this.#scrollOffsets);
    this.#scrollOffsets = null;
  }

  /** Complete race-specific choices when a Race is dragged from a compendium. */
  async _onDropItem(event, item) {
    const outputDrop = event.target?.closest?.("[data-craft-output-drop]");
    const projectRow = outputDrop?.closest?.("[data-crafting-project]");
    if (projectRow && this.document.type === "character") {
      // Said out loud: a drop that silently does nothing looks like a bug.
      if (!this._mayEditProjects()) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftProjectsGmOnly"));
        return null;
      }
      // Only equipment can be crafted. A class, race or breakthrough dropped
      // here would be handed over at End with none of its EXP or checks.
      if (!["weapon", "armor", "gear", "equipment"].includes(item.type)) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftOutputType"));
        return null;
      }
      const index = Number(projectRow.dataset.projectIndex);
      const projects = this._readCraftingProjects();
      if (!projects[index]) return null;
      // A completed craft has made its item: a new output would make another
      // for nothing.
      if (projects[index].completed) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftOutputLocked"));
        return null;
      }
      // Once dice are spent the craft is making what it started with, so a
      // cheap target can't be paid for and an expensive one finished. The one
      // exception is an output that no longer exists (deleted or sold): the
      // craft could never be ended without picking a new one.
      if ((projects[index].diceSpent ?? 0) > 0
        && !(projects[index].outputUuid && !(await this.#resolvesUuid(projects[index].outputUuid)))) {
        ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.CraftOutputLocked"));
        return null;
      }
      projects[index].outputUuid = item.uuid;
      projects[index].outputName = item.name;
      projects[index].completed = false;
      // Every craftable in the compendium carries its own crafting-point cost,
      // so the target is read off what is being made rather than typed in.
      // Only before the craft starts: overwriting the target mid-craft would
      // move the goalposts on points already rolled.
      const points = Math.max(0, Math.trunc(Number(item.system?.craftingPoints) || 0));
      if (points && !projects[index].diceSpent) projects[index].requiredPoints = points;
      // And the skill it is made with.
      const skill = craftSkillFor(item);
      if (skill && !projects[index].diceSpent) projects[index].skill = skill;
      if (!projects[index].name) projects[index].name = item.name;
      await this.document.update({ "system.crafting.projects": projects });
      return item;
    }

    // A Mod installs only when it is dropped onto the item it goes into.
    //
    // It used to install wherever it landed, guessing a target from whatever
    // was compatible. Every Mod in the book is a Universal Armor or Universal
    // Weapon Mod, so that path caught all of them: none could ever be dropped
    // into the inventory as stock, which left the crafting project's Mod list
    // permanently empty — and a Mod dropped with no compatible target owned
    // was discarded with a warning rather than kept.
    if (isCraftingMod(item) && item.system.craftingType !== "Universal Crafting") {
      const target = this.#dropHost(event);
      if (target && isCompatibleModTarget(item, target)) {
        return this.#installMod(event, item);
      }
      // Anything else keeps the Mod: it lands in the inventory as stock, ready
      // to be listed on a crafting project or dragged onto a real target later.
    }

    // An item already on this sheet, dragged and dropped back onto it, is only
    // being re-ordered. Core sorts it; none of what follows (converting
    // equipment, charging EXP for a class or breakthrough) may run again, and
    // the sort hands back the siblings it moved, not a new item.
    // The exception is a rig that takes it: then it goes in, as many as fit.
    if (item.parent === this.document && carriedKind(item)
      && carrierOf(this.#dropHost(event))?.kind === carriedKind(item)) {
      return item.update({ "system.inCarrier": unitsAfter(item, this.document.items, Infinity) });
    }
    if (item.parent === this.document) return super._onDropItem(event, item);

    // A keyword is reference text with no place on a sheet.
    if (item.type === "keyword") {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotForSheet", { name: item.name }));
      return null;
    }

    // A monster has no class, breakthrough or race: those would be stored but
    // shown nowhere, and a race would quietly change its stats.
    if (this.document.type !== "character" && ["class", "breakthrough", "race"].includes(item.type)) {
      ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CharacterOnlyItem", {
        type: game.i18n.localize(`TYPES.Item.${item.type}`)
      }));
      return null;
    }

    const result = await super._onDropItem(event, item);
    const owned = Array.isArray(result) ? result[0] : result;
    if (!owned) return result;
    // Used up by whoever it came from, not here.
    if (owned.system?.usedThisRound) await owned.update({ "system.usedThisRound": false });

    // A character's gear is saved without a proficiency of its own. A monster
    // has no proficiency list to read, so it is taken to know its gear.
    if (this.document.type !== "character" && ["weapon", "armor"].includes(owned.type)
      && owned.system.proficient === false) {
      await owned.update({ "system.proficient": true });
    }
    // Taken from somebody else's sheet, whose training doesn't come with it.
    if (this.document.type === "character" && item.actor && owned.system.proficient !== false
      && requiredProficiency(owned)) {
      await owned.update({ "system.proficient": false });
    }

    // A Mod that lands in the inventory as stock keeps its own type. Converting
    // it to Gear drops craftingType, modSlot and compatibleTargets — the only
    // fields that make it a Mod — so isCraftingMod stopped recognising it, the
    // crafting tab's Mod list stayed empty and it could no longer be installed
    // on anything either.
    if (owned.type === "equipment" && !isCraftingMod(owned)) {
      // A character's gear reads its proficiency live from the character, so
      // nothing is saved on the item that a later change would leave behind.
      const convertedData = convertOfficialEquipment(owned.toObject(), {
        assumeProficient: this.document.type !== "character"
      });
      if (!convertedData) return result;

      // Create first so a validation failure never destroys the dropped source.
      const [converted] = await this.document.createEmbeddedDocuments("Item", [convertedData]);
      try {
        await owned.delete();
      } catch (error) {
        await converted.delete();
        throw error;
      }
      const section = game.i18n.localize(`LYRIAN.Inventory.Section.${converted.type}`);
      ui.notifications.info(game.i18n.format("LYRIAN.Inventory.DropAdded", {
        name: converted.name,
        section
      }));
      return Array.isArray(result) ? [converted] : converted;
    }

    if (this.document.type !== "character") return result;
    // An ability the actor already has, dropped again, becomes a second Item
    // with the same name — one listed under the class that granted it and one
    // under Other Actions. Turned away the same way a duplicate class is.
    if (owned.type === "ability") {
      const duplicate = duplicatesOwnedAbility(owned, [...this.document.items]);
      if (duplicate) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Requirement.DuplicateAbility", {
          name: owned.name
        }));
        return null;
      }
    }

    if (owned.type === "class") {
      const duplicate = this.document.items.find((item) =>
        item.id !== owned.id && item.type === "class" &&
        item.system.stableId && item.system.stableId === owned.system.stableId);
      if (duplicate) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Requirement.Duplicate", { name: owned.name }));
        return null;
      }
      // Sheepfolk and Aetherie: no requirements, and 100 EXP less.
      const waiver = classWaiver(this.document.items.filter((item) => item.type === "race")
        .map((item) => item.system), owned.system.stableId);
      const meetsRequirements = Boolean(waiver) || await confirmItemRequirements(this.document, owned);
      if (!meetsRequirements) {
        await owned.delete();
        return null;
      }
      // A class starts at level 1, whatever level the dropped copy was at.
      if (owned.system.abilitiesUnlocked > 1 || owned.system.freeExp) {
        await owned.update({ "system.abilitiesUnlocked": 1, "system.freeExp": 0 });
      }
      const fullExp = Number(owned.system.unlockCost ?? owned.system.tier * LYRIAN.progression.classCostPerTier);
      const unlockExp = Math.max(0, fullExp - (waiver?.discount ?? 0));
      // "If you would get a duplicate ability by spending EXP in a class, the
      // EXP spent is refunded. This applies even when learning a new class."
      const known = this.#knownGrant(owned, 1);
      const exp = known ? 0 : unlockExp;
      if (this.document.system.exp.available < exp || this.document.system.interlude.points < 1) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Progression.UnlockCost", {
          name: owned.name,
          exp
        }));
        return null;
      }
      // Checked before the prompt: _preUpdate would refuse the EXP after the
      // class was already kept.
      if (skyboundTrialBlocksSpend(this.document.system, exp)) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Warn.SkyboundTrial", {
          name: this.document.name, limit: LYRIAN.skyboundTrial.spiritCoreLimit
        }));
        return null;
      }
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.format("LYRIAN.Progression.UnlockTitle", { name: owned.name }) },
        content: `<p>${game.i18n.format("LYRIAN.Progression.UnlockPrompt", { exp })}</p>${
          known ? `<p>${game.i18n.format("LYRIAN.Progression.Refunded", { ability: foundry.utils.escapeHTML(known) })}</p>` : ""}`
      });
      if (!confirmed) {
        await owned.delete();
        return null;
      }
      // Through spendExp, like levelling up, so the Spirit Core milestone
      // banner and the "EXP spent" chat line are posted for an unlock too.
      const paid = exp > 0 ? await this.document.spendExp(exp, owned.name) : true;
      if (!paid) {
        await owned.delete();
        return null;
      }
      if (known) {
        await owned.update({ "system.freeExp": fullExp, "flags.lyrian-chronicles.refundedLevels": [1] });
      } else if (waiver) {
        // Marked the way the wizard marks it, so a later run doesn't add it again.
        await owned.update({
          "system.freeExp": fullExp - unlockExp, "flags.lyrian-chronicles.creationFreeExp": fullExp - unlockExp
        });
      }
      await this.document.update({
        "system.interlude.points": this.document.system.interlude.points - 1
      });
      await this.document.syncProgressionFeatures();
      return result;
    }
    if (owned.type === "breakthrough") {
      const duplicate = this.document.items.find((item) =>
        item.id !== owned.id && item.type === "breakthrough" &&
        item.system.stableId && item.system.stableId === owned.system.stableId);
      if (duplicate && !owned.system.repeatable) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Requirement.Duplicate", { name: owned.name }));
        return null;
      }
      if (duplicate) {
        const copies = this.document.items.filter((item) =>
          item.id !== owned.id && item.type === "breakthrough"
          && item.system.stableId === owned.system.stableId).length;
        const expCost = repeatedBreakthroughCost(owned.system.expCost, owned.system.description, copies);
        if (expCost !== owned.system.expCost) await owned.update({ "system.expCost": expCost });
      }
      const meetsRequirements = await confirmItemRequirements(this.document, owned);
      if (!meetsRequirements) {
        await owned.delete();
        return null;
      }
      // "The cost listed in a breakthrough is how much experience it costs to
      // purchase." A dropped breakthrough used to be kept for free, so Spirit
      // Core stopped matching what the sheet said was committed to it.
      const exp = Math.max(0, Math.trunc(Number(owned.system.expCost) || 0));
      if (exp > 0) {
        if (this.document.system.exp.available < exp) {
          await owned.delete();
          ui.notifications.warn(game.i18n.format("LYRIAN.Progression.BreakthroughCost", {
            name: owned.name,
            exp
          }));
          return null;
        }
        if (skyboundTrialBlocksSpend(this.document.system, exp)) {
          await owned.delete();
          ui.notifications.warn(game.i18n.format("LYRIAN.Warn.SkyboundTrial", {
            name: this.document.name, limit: LYRIAN.skyboundTrial.spiritCoreLimit
          }));
          return null;
        }
        const confirmed = await foundry.applications.api.DialogV2.confirm({
          window: { title: game.i18n.format("LYRIAN.Progression.BreakthroughTitle", { name: owned.name }) },
          content: `<p>${game.i18n.format("LYRIAN.Progression.BreakthroughPrompt", { exp })}</p>`
        });
        if (!confirmed || !(await this.document.spendExp(exp, owned.name))) {
          await owned.delete();
          return null;
        }
      }
      return result;
    }
    if (owned.type !== "race") return result;

    if (owned.system.raceKind === "ancestry") {
      const primary = this.document.items.find(
        (entry) => entry.type === "race" && entry.system.raceKind === "primary"
      );
      const hybrid = primary?.getFlag("lyrian-chronicles", "hybridRace");
      const expectedPrimaryRace = hybrid?.ancestryPrimaryRace
        || hybridAncestryFamily(hybrid?.type, primary?.name)
        || primary?.name;
      if (!primary || expectedPrimaryRace !== owned.system.primaryRace) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Race.PrimaryRequired", {
          name: owned.name,
          race: expectedPrimaryRace || owned.system.primaryRace
        }));
        return null;
      }
      const older = this.document.items.filter(
        (entry) => entry.type === "race" && entry.id !== owned.id &&
          entry.system.raceKind === "ancestry"
      );
      if (older.length) {
        await this.document.deleteEmbeddedDocuments("Item", older.map((entry) => entry.id));
      }
      await this._promptRaceSkillAllocation(owned);
      await this.document.syncProgressionFeatures();
      await this.#announceStartingClasses();
      return result;
    }

    if (owned.system.raceKind === "primary") {
      const ancestryRule = raceAncestryRequirement(owned.name);
      const ancestrySource = ancestryRule
        ? await this._selectRequiredAncestry(owned, ancestryRule)
        : null;
      if (ancestryRule && !ancestrySource) {
        await owned.delete();
        ui.notifications.warn(game.i18n.format("LYRIAN.Race.AncestryRequired", {
          race: ancestryRule.name,
          count: ancestryRule.count
        }));
        return null;
      }

      const older = this.document.items.filter(
        (entry) => entry.type === "race" && entry.id !== owned.id
      );
      if (older.length) {
        await this.document.deleteEmbeddedDocuments("Item", older.map((entry) => entry.id));
      }

      const automation = owned.system.attributeBonuses ?? {};
      const variants = owned.system.variants ?? [];
      if (automation.chooseMain || automation.chooseSub || variants.length) {
        const options = (table) => Object.entries(table)
          .map(([key, label]) => `<option value="${key}">${game.i18n.localize(label)}</option>`)
          .join("");
        const variantOptions = variants
          .map((choice) => `<option value="${foundry.utils.escapeHTML(String(choice.key))}">${foundry.utils.escapeHTML(String(choice.name))}</option>`)
          .join("");
        const choice = await foundry.applications.api.DialogV2.prompt({
          classes: ["lyrian"],
          window: { title: game.i18n.format("LYRIAN.Race.ChoicesTitle", { name: owned.name }) },
          content: `<div class="lyrian">
            ${automation.chooseMain ? `<label>${game.i18n.format("LYRIAN.Race.MainStatBonus", { bonus: automation.chooseMain })}<select name="main"><option value="">—</option>${options(LYRIAN.mainStats)}</select></label>` : ""}
            ${automation.chooseSub ? `<label>${game.i18n.format("LYRIAN.Race.SubStatBonus", { bonus: automation.chooseSub })}<select name="sub"><option value="">—</option>${options(LYRIAN.subStats)}</select></label>` : ""}
            ${variants.length ? `<label>${game.i18n.localize("LYRIAN.Race.DemonHouse")}<select name="variant"><option value="">—</option>${variantOptions}</select></label>` : ""}
          </div>`,
          ok: {
            callback: (dialogEvent, button) => ({
              main: button.form.elements.main?.value ?? "",
              sub: button.form.elements.sub?.value ?? "",
              variant: button.form.elements.variant?.value ?? ""
            })
          }
        }).catch(() => null);
        if (choice) {
          await owned.update({
            "system.selectedMainStat": choice.main,
            "system.selectedSubStat": choice.sub,
            "system.selectedVariant": choice.variant
          });
        }
      }

      await this._promptRaceSkillAllocation(owned);
      if (ancestrySource) {
        const ancestry = await this._createSelectedAncestry(ancestrySource);
        await this._promptRaceSkillAllocation(ancestry);
      }
    }

    await this.document.syncProgressionFeatures();
    await this.#announceStartingClasses();
    return result;
  }

  /** Give a new race's free classes and say so. */
  async #announceStartingClasses() {
    const gone = await this.document.revokeStartingClasses();
    if (gone.length) ui.notifications.info(game.i18n.format("LYRIAN.Race.StartingClassGone", { classes: gone.join(", ") }));
    const names = await this.document.grantStartingClasses();
    if (gone.length && !names.length) await this.document.syncProgressionFeatures();
    if (!names.length) return;
    ui.notifications.info(game.i18n.format("LYRIAN.Race.StartingClass", { classes: names.join(", ") }));
    await this.document.syncProgressionFeatures();
  }

  /**
   * The owned item a drop landed on. A drop on an installed Mod's line under
   * a weapon or armour means that weapon or armour, not the Mod.
   */
  #dropHost(event) {
    const id = event.target?.closest?.("[data-item-id]")?.dataset.itemId;
    const item = id ? this.document.items.get(id) : null;
    const hostId = item?.getFlag("lyrian-chronicles", "installedMod")?.targetItemId;
    return (hostId && this.document.items.get(hostId)) || item;
  }

  /** Install a dropped crafting Mod on one compatible owned Item. */
  async #installMod(event, mod) {
    const candidates = compatibleModTargets(mod, this.document.items);
    let target = this.#dropHost(event);

    if (target && !candidates.includes(target)) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Mod.Incompatible", {
        mod: mod.name,
        target: target.name
      }));
    }

    if (!target && candidates.length === 1) target = candidates[0];
    if (!target && candidates.length > 1) {
      const options = candidates.map((item) =>
        `<option value="${item.id}">${foundry.utils.escapeHTML(item.name)}</option>`).join("");
      const targetId = await foundry.applications.api.DialogV2.prompt({
        classes: ["lyrian"],
        window: { title: game.i18n.format("LYRIAN.Mod.InstallTitle", { mod: mod.name }) },
        content: `<div class="lyrian"><p>${game.i18n.localize("LYRIAN.Mod.InstallPrompt")}</p>
          <select name="targetId">${options}</select></div>`,
        ok: { callback: (dialogEvent, button) => button.form.elements.targetId?.value }
      }).catch(() => null);
      target = targetId ? this.document.items.get(targetId) : null;
    }

    if (!target) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Mod.NoTarget", { mod: mod.name }));
    }

    // One Mod per A, B and Frame slot. Refused before anything is created, so
    // the dropped Mod stays wherever it came from.
    const occupied = modInSlot(mod, target, this.document.items);
    if (occupied) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Mod.SlotTaken", {
        target: target.name,
        mod: occupied.item.name,
        slot: occupied.slot
      }));
    }

    // An artifice has as many C slots as its artifice parts give (Iron 1, up
    // to Escudo 5), and some Mods fill more than one.
    if (isArtificeHost(target)) {
      const full = cSlotOverflow(mod, {
        used: cSlotsUsedOn(target.id, this.document.items),
        capacity: artificeCSlots(target)
      });
      if (full) {
        return ui.notifications.warn(game.i18n.format("LYRIAN.Mod.CSlotsFull", {
          target: target.name, mod: mod.name, ...full
        }));
      }
    }

    const converted = convertOfficialEquipment(mod.toObject(), {
      assumeProficient: this.document.type !== "character"
    });
    if (!converted) return null;
    foundry.utils.setProperty(
      converted,
      "flags.lyrian-chronicles.installedMod",
      installedModFlag(mod, target)
    );
    // One Mod goes into one item, however many were in the stack.
    if (foundry.utils.hasProperty(converted, "system.quantity")) {
      foundry.utils.setProperty(converted, "system.quantity", 1);
    }
    const [installed] = await this.document.createEmbeddedDocuments("Item", [converted]);
    // Installing spends the stock. Without this, dragging an owned Mod onto a
    // weapon left the original in the inventory, so one purchased Mod could be
    // installed on an unlimited number of items. Only one from a stack.
    if (mod.parent === this.document) {
      const quantity = Math.trunc(Number(mod.system?.quantity) || 1);
      if (quantity > 1) await mod.update({ "system.quantity": quantity - 1 });
      else await mod.delete();
    }
    ui.notifications.info(game.i18n.format("LYRIAN.Mod.Installed", {
      mod: installed.name,
      target: target.name
    }));
    return installed;
  }

  /** Prompt from the official pack for a valid ancestry belonging to a primary race. */
  async _selectRequiredAncestry(
    primary, rule = raceAncestryRequirement(primary?.name), family = primary?.name
  ) {
    if (!rule) return null;
    const pack = game.packs.get("lyrian-chronicles.races");
    if (!pack) {
      ui.notifications.error(game.i18n.localize("LYRIAN.Race.PackMissing"));
      return null;
    }

    const index = await pack.getIndex({
      fields: ["system.raceKind", "system.primaryRace"]
    });
    const choices = Array.from(index)
      .filter((entry) => entry.system?.raceKind === "ancestry" &&
        entry.system?.primaryRace === family)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!choices.length) {
      ui.notifications.error(game.i18n.format("LYRIAN.Race.NoAncestries", { race: family }));
      return null;
    }

    const escape = foundry.utils.escapeHTML;
    const options = choices.map((entry) =>
      `<option value="${entry._id}">${escape(entry.name)}</option>`
    ).join("");
    const selectedId = await foundry.applications.api.DialogV2.prompt({
      classes: ["lyrian"],
      window: { title: game.i18n.format("LYRIAN.Race.ChooseAncestryTitle", { race: family }) },
      content: `<div class="lyrian"><p>${game.i18n.format("LYRIAN.Race.ChooseAncestryHint", {
        race: family,
        count: choices.length
      })}</p><label>${game.i18n.localize("LYRIAN.Race.Subrace")}<select name="ancestry">${options}</select></label></div>`,
      ok: { callback: (dialogEvent, button) => button.form.elements.ancestry?.value ?? "" }
    }).catch(() => null);
    return selectedId ? pack.getDocument(selectedId) : null;
  }

  /** Replace the Actor's ancestry with an owned copy of the selected official entry. */
  async _createSelectedAncestry(source, prepare = (data) => data) {
    const older = this.document.items.filter(
      (entry) => entry.type === "race" && entry.system.raceKind === "ancestry"
    );
    if (older.length) {
      await this.document.deleteEmbeddedDocuments("Item", older.map((entry) => entry.id));
    }
    const data = prepare(source.toObject());
    delete data._id;
    const [ancestry] = await this.document.createEmbeddedDocuments("Item", [data]);
    return ancestry;
  }

  /** Move points of a class bonus in or out of one skill. */
  #changePool(element, value, delta) {
    if (!this.isEditable) return;
    const { itemId, choiceKey, choiceCount } = element.closest("[data-choice-count]").dataset;
    // Read when its turn comes, so quick clicks each count.
    return queueDocumentWrite(this.document, async () => {
      const item = this.document.items.get(itemId);
      if (!item) return;
      const saved = poolPoints(item, choiceKey);
      const values = withPoolPoints(saved, Number(choiceCount) || 1, value, delta);
      if (delta > 0 && this.#overSkillCap(choiceKey, saved, values)) return;
      await item.update({ [`system.choices.${choiceKey}`]: values });
    });
  }

  static async #onAdjustPick(event, target) {
    // It opens by itself while points are left; the last one must not close it.
    const list = target.closest("[data-keep-open]");
    if (list) this.#openPicks.set(list.dataset.keepOpen, true);
    await this.#changePool(target, target.closest("[data-choice-value]").dataset.choiceValue, Number(target.dataset.delta) || 0);
  }

  /** End one lasting effect by hand. */
  static async #onEndBoost(event, target) {
    if (!this.isEditable) return;
    await this.document.endBoosts("", { key: target.closest("[data-boost-key]").dataset.boostKey });
  }

  /**
   * Somebody at full HP, mana or RP stays full when a pick raises (or no
   * longer raises) the maximum, instead of looking wounded.
   */
  async #keepingFull(change) {
    const { system } = this.document;
    const full = ["hp", "mana", "rp"].filter((pool) => system[pool].max > 0 && system[pool].value === system[pool].max);
    const result = await change();
    const now = this.document.system;
    const update = Object.fromEntries(full.filter((pool) => now[pool].value !== now[pool].max)
      .map((pool) => [`system.${pool}.value`, now[pool].max]));
    if (Object.keys(update).length) await this.document.update(update);
    return result;
  }

  /**
   * Whether new picks would put more points in a skill than its cap allows:
   * "The maximum amount of skill points you can put into a skill is 15 points."
   * Says so when they would. A GM may go over it.
   */
  #overSkillCap(choiceKey, before, after) {
    const each = choiceKey === "clanSkill" ? 5 : 1;
    const count = (values) => values.reduce((out, value) => {
      const path = /^(?:skills|artisan|gathering)\./.test(value) ? value : LYRIAN.skills[value] ? `skills.${value}` : "";
      if (path) out[path] = (out[path] ?? 0) + each;
      return out;
    }, {});
    const [had, wanted] = [count(Array.from(before ?? [])), count(after)];
    const system = this.document.system;
    const over = Object.entries(wanted).find(([path, points]) => {
      const [group, key] = path.split(".");
      const skill = system[group]?.[key];
      const cap = group === "skills" ? system.skillCap : LYRIAN.skillCaps[group];
      const more = points - (had[path] ?? 0);
      return more > 0 && (Number(skill?.rank) || 0) + (Number(skill?.points) || 0) + more > cap;
    });
    if (!over) return false;
    const [group, key] = over[0].split(".");
    const label = { skills: LYRIAN.skills[key]?.label, artisan: LYRIAN.artisanSkills[key], gathering: LYRIAN.gatheringSkills[key] }[group];
    ui.notifications.warn(game.i18n.format("LYRIAN.Warn.PickOverCap", {
      skill: game.i18n.localize(label), cap: group === "skills" ? system.skillCap : LYRIAN.skillCaps[group]
    }));
    // A GM is told, and may.
    return !game.user.isGM;
  }

  /** Allocate an owned race's restricted skill-point pool. */
  async _promptRaceSkillAllocation(item) {
    const grant = Number(item.system.skillGrant?.points)
      ? item.system.skillGrant
      : raceSkillGrant(item.system.grantedSkills);
    const allowed = (grant.allowedSkills ?? []).filter((key) => LYRIAN.skills[key]);
    if (!grant.points || !allowed.length) return;

    const current = item.system.selectedSkillBonuses ?? {};
    const rows = allowed.map((key) => `<label>${game.i18n.localize(LYRIAN.skills[key].label)}
      <input type="number" name="${key}" min="0" max="${grant.points}" value="${Number(current[key]) || 0}">
    </label>`).join("");
    const choice = await foundry.applications.api.DialogV2.prompt({
      classes: ["lyrian"],
      window: { title: game.i18n.format("LYRIAN.Race.SkillPointsTitle", { name: item.name }) },
      content: `<div class="lyrian"><p>${game.i18n.format("LYRIAN.Race.SkillPointsPrompt", {
        points: grant.points
      })}</p><div class="lyr-field-grid">${rows}</div></div>`,
      ok: {
        callback: (dialogEvent, button) => Object.fromEntries(
          allowed.map((key) => [
            key,
            Math.max(0, Math.floor(Number(button.form.elements[key]?.value) || 0))
          ])
        )
      }
    }).catch(() => null);
    if (!choice) return;
    const total = Object.values(choice).reduce((sum, value) => sum + value, 0);
    if (total > grant.points) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Race.SkillPointsLimit", {
        name: item.name,
        points: grant.points
      }));
    }
    const spread = (points) => Object.entries(points).flatMap(([key, value]) => Array(Number(value) || 0).fill(key));
    if (this.#overSkillCap("skill", spread(current), spread(choice))) return;
    await item.update({ "system.selectedSkillBonuses": choice });
  }

  /**
   * Whether this user may author crafting projects.
   * Hiding the controls is presentation; this is what actually holds.
   */
  /** Whether a UUID still points at a document. */
  async #resolvesUuid(uuid) {
    try {
      return Boolean(await fromUuid(uuid));
    } catch {
      return false;
    }
  }

  _mayEditProjects() {
    return game.user.isGM
      || game.settings.get("lyrian-chronicles", "craftingPlayerProjects");
  }

  /** Read the current project editor without using nested form names. */
  _readCraftingProjects() {
    const source = Array.from(
      this.document.system.crafting?.projects ?? [],
      (project) => normalizeCraftProject(project)
    );
    const rows = this.element.querySelectorAll("[data-crafting-project]");
    return Array.from(rows, (row) => {
      const index = Number(row.dataset.projectIndex);
      const current = source[index] ?? normalizeCraftProject();
      const materials = Array.from(
        row.querySelectorAll("[data-crafting-material]"),
        (materialRow) => ({
          itemId: materialRow.querySelector("[data-material-item]")?.value ?? "",
          quantity: Number(materialRow.querySelector("[data-material-quantity]")?.value ?? 0)
        })
      );
      const mods = Array.from(
        row.querySelectorAll("[data-crafting-mod]"),
        (modRow) => ({ itemId: modRow.querySelector("[data-mod-item]")?.value ?? "" })
      );
      // A craft under way keeps the settings it started with (see fieldsLocked).
      if ((current.diceSpent ?? 0) > 0) {
        return normalizeCraftProject({
          ...current,
          name: row.querySelector("[data-project-name]")?.value ?? current.name,
          mods
        });
      }
      return normalizeCraftProject({
        ...current,
        name: row.querySelector("[data-project-name]")?.value ?? current.name,
        skill: row.querySelector("[data-project-skill]")?.value ?? current.skill,
        requiredPoints: Number(
          row.querySelector("[data-project-required]")?.value ?? current.requiredPoints),
        craftingDice: Number(
          row.querySelector("[data-project-dice]")?.value ?? current.craftingDice),
        diceBonus: Number(
          row.querySelector("[data-project-dice-bonus]")?.value ?? current.diceBonus),
        finishBonus: Number(
          row.querySelector("[data-project-finish-bonus]")?.value ?? current.finishBonus),
        customType: row.querySelector("[data-project-custom-type]")?.value ?? current.customType,
        customName: row.querySelector("[data-project-custom-name]")?.value ?? current.customName,
        materials,
        mods
      });
    });
  }

  /* -------------------------------------------- */
  /*  Actions                                      */
  /* -------------------------------------------- */

  static async #onAddProject() {
    if (!this._mayEditProjects()) return;
    const projects = this._readCraftingProjects();
    projects.push(normalizeCraftProject());
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onRemoveProject(event, target) {
    if (!this._mayEditProjects()) return;
    const index = Number(target.dataset.projectIndex);
    const projects = this._readCraftingProjects().filter((_, row) => row !== index);
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onAddProjectMaterial(event, target) {
    if (!this._mayEditProjects()) return;
    const index = Number(target.dataset.projectIndex);
    const projects = this._readCraftingProjects();
    if (!projects[index]) return;
    projects[index].materials.push({ itemId: "", quantity: 0 });
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onRemoveProjectMaterial(event, target) {
    if (!this._mayEditProjects()) return;
    const projectIndex = Number(target.dataset.projectIndex);
    const materialIndex = Number(target.dataset.materialIndex);
    const projects = this._readCraftingProjects();
    if (!projects[projectIndex]) return;
    projects[projectIndex].materials = projects[projectIndex].materials
      .filter((_, index) => index !== materialIndex);
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onAddProjectMod(event, target) {
    if (!this._mayEditProjects()) return;
    const index = Number(target.dataset.projectIndex);
    const projects = this._readCraftingProjects();
    if (!projects[index]) return;
    projects[index].mods.push({ itemId: "" });
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onRemoveProjectMod(event, target) {
    if (!this._mayEditProjects()) return;
    const projectIndex = Number(target.dataset.projectIndex);
    const modIndex = Number(target.dataset.modIndex);
    const projects = this._readCraftingProjects();
    if (!projects[projectIndex]) return;
    projects[projectIndex].mods = projects[projectIndex].mods
      .filter((_, index) => index !== modIndex);
    await this.document.update({ "system.crafting.projects": projects });
  }

  /**
   * Take one crafting action.
   *
   * The editor is flushed first: the fields carry no form names, so an edit
   * to the target or the dice budget is only in the DOM until something
   * writes it, and acting on a stale project would use the old numbers.
   */
  /** What a class's own crafting ability costs and gives, or null when closed. */
  async #promptCraftAbility(index) {
    const project = this.document.system.crafting?.projects?.[index];
    const transmuter = this.document.system.artisan?.[project?.skill]?.transmuter ?? 0;
    const field = (label, name, value) => `<label>${game.i18n.localize(label)}
      <input type="${name === "label" ? "text" : "number"}" name="${name}" value="${value}" step="1"></label>`;
    return foundry.applications.api.DialogV2.prompt({
      classes: ["lyrian"],
      window: { title: game.i18n.localize("LYRIAN.Craft.Action.otherAbility") },
      content: `<div class="lyrian"><p>${game.i18n.localize("LYRIAN.Craft.OtherHint")}</p>
        <div class="lyr-field-grid">${field("LYRIAN.Craft.OtherName", "label", "")}${
          field("LYRIAN.Craft.OtherDice", "dice", 1)}${field("LYRIAN.Craft.OtherPoints", "points", 0)}</div>
        ${transmuter ? `<label><input type="checkbox" name="transmuter"> ${game.i18n.format("LYRIAN.Craft.OtherTransmuter", { points: transmuter })}</label>` : ""}</div>`,
      ok: {
        callback: (dialogEvent, button) => {
          const { label, dice, points, transmuter: add } = button.form.elements;
          return {
            label: label.value.trim(), dice: Number(dice.value) || 0,
            points: (Number(points.value) || 0) + (add?.checked ? transmuter : 0)
          };
        }
      },
      rejectClose: false
    }).catch(() => null);
  }

  static async #onCraftAction(event, target) {
    const index = Number(target.dataset.projectIndex);
    // One craft action at a time from this sheet: a second click flushed the
    // editor's older copy of the projects over the first action's result.
    if (this.#crafting) return;
    this.#crafting = true;
    try {
      // Flush unsaved edits first, but only for someone allowed to make them.
      if (this._mayEditProjects()) {
        await this.document.update({
          "system.crafting.projects": this._readCraftingProjects()
        });
      }
      const key = target.dataset.craftAction;
      const manual = key === "otherAbility" ? await this.#promptCraftAbility(index) : {};
      if (manual) await this.document.craftAction(index, key, manual);
    } finally {
      this.#crafting = false;
    }
  }

  #crafting = false;

  static async #onInstallCraftMod(event, target) {
    const index = Number(target.dataset.projectIndex);
    await this.document.installProjectMod(index, target.dataset.modItemId);
  }

  static async #onEndCraft(event, target) {
    await this.document.endCraft(Number(target.dataset.projectIndex));
  }

  static async #onRestartCraft(event, target) {
    await this.document.restartCraft(Number(target.dataset.projectIndex));
  }

  static async #onSetProjectOutput(event, target) {
    if (!this._mayEditProjects()) return;
    const index = Number(target.dataset.projectIndex);
    const projects = this._readCraftingProjects();
    if (!projects[index]) return;
    projects[index].outputUuid = "";
    projects[index].outputName = "";
    projects[index].completed = false;
    await this.document.update({ "system.crafting.projects": projects });
  }

  static async #onRollSkill(event, target) {
    const { expertiseIndex: index, freeIndex } = target.dataset;
    await this.document.rollSkill(target.dataset.skill, {
      freeIndex: freeIndex === undefined ? undefined : Number(freeIndex),
      expertiseIndex: index === undefined ? undefined : Number(index)
    });
  }

  static async #onRollArtisan(event, target) {
    const index = target.dataset.expertiseIndex;
    await this.document.rollArtisan(target.dataset.skill, {
      expertiseIndex: index === undefined ? undefined : Number(index)
    });
  }

  /** Append a blank expertise to a skill. */
  static async #onAddExpertise(event, target) {
    const { group, skill } = target.dataset;
    const path = `system.${group}.${skill}.expertises`;
    await this.document.update({
      [path]: [...this.#readExpertises(group, skill), { name: "", rank: 0 }]
    });
  }

  static async #onRemoveExpertise(event, target) {
    const { group, skill, index } = target.dataset;
    const path = `system.${group}.${skill}.expertises`;
    const next = this.#readExpertises(group, skill).filter((_, i) => i !== Number(index));
    await this.document.update({ [path]: next });
  }

  /**
   * A skill's expertises as the screen shows them. Read from the rows, not the
   * document: a name typed just before clicking + or × is still being saved,
   * and building the list from the document would write over it.
   */
  #readExpertises(group, skill) {
    const rows = this.element?.querySelectorAll(
      `[data-expertise-row][data-group="${group}"][data-skill="${skill}"]`
    ) ?? [];
    if (rows.length) {
      return Array.from(rows).map((row) => ({
        name: row.querySelector("[data-expertise-name]")?.value ?? "",
        rank: Number(row.querySelector("[data-expertise-rank]")?.value ?? 0)
      }));
    }
    const current = foundry.utils.getProperty(this.document, `system.${group}.${skill}.expertises`) ?? [];
    return current.map((e) => ({ name: e.name, rank: e.rank }));
  }

  static async #onRollGathering(event, target) {
    await this.document.rollGathering(target.dataset.skill);
  }

  static async #onRollSave() {
    await this.document.rollSave();
  }

  static async #onRollInitiative() {
    await this.document.rollInitiativeCheck();
  }

  static async #onRollInjury() {
    await this.document.rollInjury();
  }

  static async #onAttack(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    await item.rollAttack(target.dataset.attackType, { free: event.shiftKey });
  }

  static async #onUniversalAttack(event, target) {
    await this.document.rollUniversalAttack(target.dataset.attackType, { free: event.shiftKey });
  }

  /** Ask how many of each attack type to make, then resolve them together. */
  static async #onMultiAttack(event, target) {
    const itemId = target.closest("[data-item-id]")?.dataset.itemId ?? "";
    const available = this.document.system.ap.total;
    const rows = Object.entries(LYRIAN.attackTypes).map(([key, profile]) => `
      <label class="lyr-multi-attack__row">
        <span>${game.i18n.localize(profile.label)}</span>
        <em>${game.i18n.format("LYRIAN.Attack.MultiApEach", { ap: profile.ap })}</em>
        <input type="number" name="${key}" value="0" min="0" step="1" />
      </label>`).join("");

    const counts = await foundry.applications.api.DialogV2.prompt({
      classes: ["lyrian"],
      window: { title: game.i18n.localize("LYRIAN.Attack.MultiTitle") },
      content: `<div class="lyrian lyr-multi-attack">
        <p class="lyr-note">${game.i18n.format("LYRIAN.Attack.MultiHint", { ap: available })}</p>
        ${rows}
      </div>`,
      ok: {
        label: game.i18n.localize("LYRIAN.Attack.MultiConfirm"),
        callback: (dialogEvent, button) => Object.fromEntries(
          Object.keys(LYRIAN.attackTypes).map((key) => [
            key, Number(button.form.elements[key]?.value) || 0
          ])
        )
      }
    }).catch(() => null);
    if (!counts) return;

    await this.document.rollMultiAttack({ itemId, counts, free: event.shiftKey });
  }

  static async #onMonsterAttack(event, target) {
    await this.document.rollMonsterAttack(target.dataset.attackType, { free: event.shiftKey });
  }

  /** Open a system compendium so its entries can be dragged onto the sheet. */
  static async #onBrowsePack(event, target) {
    const packName = target.dataset.pack;
    const allowed = new Set([
      "breakthroughs", "player-abilities", "races", "classes", "crafting-guide",
      "weapons", "armor-shields", "consumables", "gear-kits", "artifices", "materials", "mods",
      "monster-abilities"
    ]);
    if (!allowed.has(packName)) return;

    const pack = game.packs.get(`lyrian-chronicles.${packName}`);
    if (!pack) return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.CompendiumMissing", {
      pack: packName
    }));
    if (typeof pack.render === "function") return pack.render(true);
    return pack.application?.render(true);
  }

  static async #onAdjustClassLevel(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item || item.type !== "class") return;
    // One level change per class at a time: a double click opened two
    // dialogs and confirming both charged the EXP twice for one level.
    if (this.#adjustingClass.has(item.id)) return;
    this.#adjustingClass.add(item.id);
    try {
      await this.#adjustClassLevel(item, target);
    } finally {
      this.#adjustingClass.delete(item.id);
    }
  }

  #adjustingClass = new Set();
  #openPicks = new Map();

  /** The name of the ability a class level teaches, if the character has it already. */
  #knownGrant(item, level) {
    const grant = classFeatureGrants(item.system, level).find((entry) => entry.requiredLevel === level);
    if (!grant) return "";
    return this.document.items.find((owned) => owned.type === "ability" &&
      owned.system.stableId === grant.stableId &&
      // One they had before is still known once the class has taken it over.
      (owned.getFlag("lyrian-chronicles", "featureSource")?.adopted ||
        owned.getFlag("lyrian-chronicles", "featureSource")?.sourceItemId !== item.id))?.name ?? "";
  }

  /** What the next class level gives, for the prompt that charges for it. */
  #levelPreview(item, level) {
    const grant = classFeatureGrants(item.system, level).find((entry) => entry.requiredLevel === level);
    const text = grant
      ? item.system.relationships?._links?.find((link) => link.stableId === grant.stableId)?.name
      : classLevelText(item.system, level);
    return text ? `<p><strong>${foundry.utils.escapeHTML(text)}</strong></p>` : "";
  }

  async #adjustClassLevel(item, target) {
    const delta = Number(target.dataset.delta ?? 0);
    const before = item.system.abilitiesUnlocked;
    const level = normalizeClassLevel(item.system.abilitiesUnlocked + delta);
    if (level === item.system.abilitiesUnlocked) return;

    if (delta < 0) {
      if (!game.user.isGM) return ui.notifications.warn(game.i18n.localize("LYRIAN.Progression.LowerGMOnly"));
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.format("LYRIAN.Progression.LowerTitle", { name: item.name }) },
        content: `<p>${game.i18n.localize("LYRIAN.Progression.LowerPrompt")}</p>`
      });
      if (!confirmed) return;
    } else {
      const known = this.#knownGrant(item, level);
      const exp = known ? 0 : LYRIAN.progression.abilityCost;
      if (this.document.system.exp.available < exp) {
        return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NeedsExp", {
          name: this.document.name,
          exp
        }));
      }
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.format("LYRIAN.Progression.AdvanceTitle", { name: item.name }) },
        content: `<p>${game.i18n.format("LYRIAN.Progression.AdvancePrompt", { exp, level })}</p>${this.#levelPreview(item, level)}${
          known ? `<p>${game.i18n.format("LYRIAN.Progression.Refunded", { ability: foundry.utils.escapeHTML(known) })}</p>` : ""}`
      });
      if (!confirmed || item.system.abilitiesUnlocked !== before) return;
      const paid = exp === 0 || await this.document.spendExp(exp, game.i18n.format("LYRIAN.Progression.ClassLevel", {
        name: item.name,
        level
      }));
      if (!paid) return;
      if (known) {
        await item.update({
          "system.freeExp": (item.system.freeExp ?? 0) + LYRIAN.progression.abilityCost,
          "flags.lyrian-chronicles.refundedLevels": [
            ...item.getFlag("lyrian-chronicles", "refundedLevels") ?? [], level
          ]
        });
      }
    }
    const change = { "system.abilitiesUnlocked": level };
    if (delta < 0 && item.system.freeExp) {
      // The level that goes takes its own refund with it, and what is free can
      // never be more than what is left costs.
      const refunded = item.getFlag("lyrian-chronicles", "refundedLevels") ?? [];
      const free = item.system.freeExp - (refunded.includes(before) ? LYRIAN.progression.abilityCost : 0);
      change["system.freeExp"] = Math.max(0, Math.min(free, classExpCost(item.system, level)));
      change["flags.lyrian-chronicles.refundedLevels"] = refunded.filter((entry) => entry !== before);
    }
    await item.update(change);
    await this.document.syncProgressionFeatures();
  }

  static async #onAllocateRaceSkills(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item || item.type !== "race") return;
    await this._promptRaceSkillAllocation(item);
  }

  static async #onChooseRequiredAncestry() {
    const primary = this.document.items.find(
      (item) => item.type === "race" && item.system.raceKind === "primary"
    );
    // Hybrids take their subrace from the family the alert names, which is
    // not always the primary race item's own name.
    const family = expectedAncestryFamily(primary);
    const rule = raceAncestryRequirement(family);
    if (!primary || !rule) return;
    const source = await this._selectRequiredAncestry(primary, rule, family);
    if (!source) return;
    // A hybrid's subrace is prepared the way the character creator does it.
    const hybrid = primary.getFlag("lyrian-chronicles", "hybridRace");
    let prepare;
    if (hybrid?.type) {
      const primaryRace = hybrid.primaryRace ?? primary.name;
      const faerieFlashLink = await this.#faerieFlashLink(hybrid.type, primaryRace, source.name);
      prepare = (data) => prepareHybridAncestryData(data, { type: hybrid.type, primaryRace, faerieFlashLink });
    }
    const ancestry = await this._createSelectedAncestry(source, prepare);
    if (hybrid?.type) {
      await primary.setFlag("lyrian-chronicles", "hybridRace", { ...hybrid, ancestry: source.name });
    }
    await this._promptRaceSkillAllocation(ancestry);
    await this.document.syncProgressionFeatures();
  }

  /** The base Faerie Flash a Faerie Chimera's High Fae subrace gets, as the wizard finds it. */
  async #faerieFlashLink(type, primaryRace, ancestryName) {
    if (type !== "faerieChimera" || primaryRace !== "Chimera" || ancestryName !== "High Fae") return null;
    const pack = game.packs.get("lyrian-chronicles.races");
    if (!pack) return null;
    const index = await pack.getIndex({ fields: ["system.stableId"] });
    const entry = index.find((row) => row.system?.stableId === "primary-race--fae");
    const fae = entry ? await pack.getDocument(entry._id) : null;
    return fae?.system.relationships?._links?.find(
      (link) => link.stableId === "ability--faerie-flash"
    ) ?? null;
  }

  static async #onAddProficiency(event, target) {
    const kind = target.dataset.kind;
    if (!["weapons", "armor", "languages"].includes(kind)) return;
    const card = target.closest("[data-proficiency-kind]");
    const input = card?.querySelector("[data-proficiency-input]");
    const canonical = canonicalProficiency(input?.value, kind);
    if (!canonical.name) return;
    if (canonical.kind !== kind) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Proficiency.WrongGroup", {
        name: canonical.name,
        group: game.i18n.localize(`LYRIAN.Proficiency.Group.${canonical.kind}`)
      }));
    }

    const current = collectActorProficiencies(this.document).groups[kind];
    if (current.some((entry) => entry.key === canonical.key)) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Proficiency.Duplicate", { name: canonical.name }));
    }
    const manual = Array.from(this.document.system.proficiencies[kind] ?? []);
    await this.document.update({ [`system.proficiencies.${kind}`]: [...manual, canonical.name] });
    if (input) input.value = "";
  }

  static async #onRemoveProficiency(event, target) {
    const kind = target.dataset.kind;
    const key = proficiencyKey(target.dataset.name);
    if (!["weapons", "armor", "languages"].includes(kind) || !key) return;
    const manual = Array.from(this.document.system.proficiencies[kind] ?? [])
      .filter((value) => proficiencyKey(value) !== key);
    await this.document.update({ [`system.proficiencies.${kind}`]: manual });
  }

  static async #onSaveProficiencyChoice(event, target) {
    // Serialized for the same reason the fold state is: this reads the whole
    // selection map and writes it back, so two quick edits would lose one.
    return queueDocumentWrite(this.document, () =>
      LyrianActorSheet.#saveProficiencyChoice.call(this, event, target));
  }

  static async #saveProficiencyChoice(event, target) {
    const row = target.closest("[data-proficiency-choice]");
    const id = row?.dataset.choiceId;
    const index = Number(row?.dataset.choiceIndex);
    const input = row?.querySelector("[data-proficiency-choice-value]");
    if (!id || !Number.isInteger(index) || !input) return;

    const proficiency = collectActorProficiencies(this.document);
    const rule = proficiency.sources.flatMap((source) => source.choices).find((entry) => entry.id === id);
    if (!rule || index < 0 || index >= rule.count) return;

    const stored = structuredClone(this.document.system.proficiencyChoiceSelections ?? {});
    const values = Array.isArray(stored[id]) ? [...stored[id]] : [];
    const previous = values[index] ?? "";
    // A refused choice puts the field back to what is saved, so the screen
    // doesn't show a pick that never happened.
    const refuse = (message) => {
      input.value = previous;
      return ui.notifications.warn(message);
    };

    const raw = input.value.trim();
    const canonical = raw ? canonicalProficiency(raw, rule.kind) : null;
    if (canonical && canonical.kind !== rule.kind) {
      return refuse(game.i18n.format("LYRIAN.Proficiency.WrongGroup", {
        name: canonical.name,
        group: game.i18n.localize(`LYRIAN.Proficiency.Group.${canonical.kind}`)
      }));
    }
    if (canonical && !rule.allowCustom && !rule.options.some((option) => proficiencyKey(option) === canonical.key)) {
      return refuse(game.i18n.format("LYRIAN.Proficiency.NotAllowed", { name: canonical.name }));
    }

    if (canonical && proficiencyKey(previous) !== canonical.key) {
      const duplicate = proficiency.groups[rule.kind].some((entry) => entry.key === canonical.key);
      if (duplicate) {
        return refuse(game.i18n.format("LYRIAN.Proficiency.Duplicate", {
          name: canonical.name
        }));
      }
    }
    values[index] = canonical?.name ?? "";
    stored[id] = values.slice(0, rule.count);
    await this.document.update({ "system.proficiencyChoiceSelections": stored });
  }

  static async #onUseItem(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    if (item.type === "ability" || item.type === "monsterAbility") {
      await item.rollAbility({ free: event.shiftKey });
    }
    else await item.postToChat();
  }

  /**
   * Show an item to the table without using it.
   *
   * Deliberately never rolls and never spends: an ability posted this way
   * costs no AP and is not marked as used, so a player can ask "what does
   * this do?" without committing to it.
   */
  static async #onPostItem(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    await item?.postToChat();
  }

  /** Offer a trade from this actor to another. */
  /** Switch off every content control a view-only reader must not use. */
  #disableForReader() {
    for (const control of this.element.querySelectorAll("input, select, textarea, button")) {
      if (control.closest(".window-header")) continue;
      control.disabled = !control.matches(READONLY_ALLOWED);
    }
    // The header's roll boxes are not buttons, so `disabled` does nothing for
    // them: a viewer clicked one and was told they don't own the actor.
    for (const box of this.element.querySelectorAll('[role="button"][data-action]')) {
      if (box.matches(READONLY_ALLOWED)) continue;
      box.removeAttribute("data-action");
      box.setAttribute("aria-disabled", "true");
      box.tabIndex = -1;
    }
  }

  /**
   * @override
   * Core disables every form control on a sheet the user cannot edit, after
   * this sheet's own render work; re-apply the reader rules so the controls
   * that are meant to work (opening an item) are not left switched off.
   */
  _toggleDisabled(disabled) {
    super._toggleDisabled?.(disabled);
    if (disabled) this.#disableForReader();
  }

  /**
   * @override
   * Close, rather than keep showing, a sheet the GM has just hidden from
   * this player.
   */
  _canRender(options) {
    if (this.rendered && !game.user.isGM &&
        this.document.testUserPermission?.(game.user, "LIMITED") === false) {
      this.close();
      return false;
    }
    return super._canRender?.(options);
  }

  /**
   * Let the GM choose which players may view this monster or NPC. Viewing is
   * Foundry's Observer level: the sheet opens read-only for them.
   */
  static async #onShareSheet() {
    if (!game.user.isGM) return;
    const actor = this.document;
    const levels = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS;
    const users = game.users?.contents ?? [];
    const rows = sharingRows(actor.ownership, users, levels);
    if (!rows.length) return ui.notifications.info(game.i18n.localize("LYRIAN.Share.NoPlayers"));
    const escape = (value) => foundry.utils.escapeHTML?.(String(value)) ??
      Handlebars.escapeExpression(String(value));
    const everyone = sharedWithEveryone(actor.ownership, levels);
    // While "All players" is on, a player box is ticked only for someone
    // shared with by name. Ticked through "All players" too, unticking it
    // alone changed nothing: every box still said "share".
    const observer = levels?.OBSERVER ?? 2;
    const ticked = (row) => {
      if (!everyone) return row.viewer;
      const own = actor.ownership?.[row.id];
      return Number.isFinite(own) && own >= observer;
    };
    const content = `
      <p class="lyr-note">${game.i18n.format("LYRIAN.Share.Hint", { name: escape(actor.name) })}</p>
      <label class="lyr-share-row lyr-share-row--all">
        <input type="checkbox" name="everyone" ${everyone ? "checked" : ""} />
        ${game.i18n.localize("LYRIAN.Share.Everyone")}
      </label>
      <fieldset class="lyr-share-list">
        <legend>${game.i18n.localize("LYRIAN.Share.Players")}</legend>
        ${rows.map((row) => `
          <label class="lyr-share-row">
            <input type="checkbox" name="viewer" value="${escape(row.id)}"
              ${row.owner || ticked(row) ? "checked" : ""} ${row.owner ? "disabled" : ""} />
            ${escape(row.name)}${row.owner ? ` <em>(${game.i18n.localize("LYRIAN.Share.Owner")})</em>` : ""}
          </label>`).join("")}
      </fieldset>`;
    const choice = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.format("LYRIAN.Share.Title", { name: actor.name }) },
      content,
      ok: {
        label: game.i18n.localize("LYRIAN.Share.Save"),
        callback: (event, button) => ({
          everyone: Boolean(button.form.elements.everyone?.checked),
          viewers: Array.from(button.form.querySelectorAll('input[name="viewer"]:checked:not(:disabled)'))
            .map((input) => input.value)
        })
      },
      // "All players" overrides the list, so the list is off while it is on.
      render: (event, dialog) => {
        const root = dialog?.element ?? event?.target?.element;
        const all = root?.querySelector('input[name="everyone"]');
        const list = root?.querySelector(".lyr-share-list");
        if (!all || !list) return;
        const sync = () => { list.disabled = all.checked; };
        all.addEventListener("change", sync);
        sync();
      },
      rejectClose: false
    });
    if (!choice) return;
    const patch = sharingUpdate(actor.ownership, choice, users, levels);
    if (!Object.keys(patch).length) return;
    // The whole map, not just the changes: on an unlinked token the write
    // lands on the token's own copy, which would otherwise hold only the patch
    // and lose the default and any owners.
    await actor.update({ ownership: { ...actor.ownership, ...patch } });
    const names = viewerNames(actor.ownership, users, levels);
    ui.notifications.info(sharedWithEveryone(actor.ownership, levels)
      ? game.i18n.format("LYRIAN.Share.DoneEveryone", { name: actor.name })
      : names.length
        ? game.i18n.format("LYRIAN.Share.Done", { name: actor.name, players: names.join(", ") })
        : game.i18n.format("LYRIAN.Share.DoneHidden", { name: actor.name }));
  }

  static async #onOpenTrade() {
    const { LyrianTradeOffer } = await import("../apps/trade-offer.mjs");
    new LyrianTradeOffer({ actor: this.document }).render(true);
  }

  static async #onOpenShop() {
    const npc = this.document.type !== "character";
    await openShopWindow({
      shop: npc ? this.document : null,
      actor: npc ? game.user.character : this.document
    });
  }

  /** From a token's copy to the actor it was placed from. */
  static #onOpenWorldActor() {
    game.actors.get(this.document.id)?.sheet.render(true);
  }

  /** Put some of a stack in the rig, or take some out. */
  static async #onAdjustCarried(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    return queueDocumentWrite(this.document, () => item.update({
      "system.inCarrier": unitsAfter(item, this.document.items, Number(target.dataset.delta) || 0)
    }));
  }

  static async #onCreateItem(event, target) {
    const type = target.dataset.type;
    // A blank class or breakthrough skips the EXP charge and requirement
    // checks that a drop from the compendium runs, so only a GM makes one.
    if (["class", "breakthrough"].includes(type) && !game.user.isGM) {
      return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.BlankProgressionGmOnly"));
    }
    const name = game.i18n.format("LYRIAN.New", {
      type: game.i18n.localize(`TYPES.Item.${type}`)
    });
    await this.document.createEmbeddedDocuments("Item", [{ name, type }]);
  }

  static async #onEditItem(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    item?.sheet.render(true);
  }

  static async #onDeleteItem(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item) return;
    // One delete per item at a time: a second confirmed dialog could stock
    // the same Mods again while the first delete was still running.
    if (this.#deleting.has(item.id)) return;
    this.#deleting.add(item.id);
    try {
      await this.#deleteItem(item);
    } finally {
      this.#deleting.delete(item.id);
    }
  }

  #deleting = new Set();

  async #deleteItem(item) {
    // A weapon or armour with Mods in it gives them back to the Mod Stock.
    const mods = modsInstalledOn(item.id, this.document.items);
    const escape = foundry.utils.escapeHTML;
    const names = mods.map((mod) => escape(mod.name)).join(", ");
    const installedMod = Boolean(item.getFlag("lyrian-chronicles", "installedMod"));
    const paidExp = ["class", "breakthrough"].includes(item.type) &&
      this.document.type === "character";
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("LYRIAN.Delete") },
      content: `<p>${game.i18n.format("LYRIAN.DeleteConfirm", { name: escape(item.name) })}</p>` +
        (mods.length ? `<p>${game.i18n.format("LYRIAN.Mod.ReturnOnDelete", { mods: names })}</p>` : "") +
        (paidExp ? `<p>${game.i18n.localize("LYRIAN.Progression.DeleteNoRefund")}</p>` : "") +
        (installedMod ? `<p>${game.i18n.localize("LYRIAN.Mod.DeleteInstalled")}</p>` : "")
    });
    if (!confirmed) return;
    // Read again after the dialog: a second click may already have deleted
    // the item and stocked its Mods, and stocking them twice would duplicate.
    if (!this.document.items.has(item.id)) return;
    mods.splice(0, mods.length, ...modsInstalledOn(item.id, this.document.items));
    if (!mods.length) return item.delete();

    // Stock first, so a failure part-way never loses the Mods.
    const stock = await Promise.all(mods.map(async (mod) =>
      stockModData(mod, await this.#modSource(mod))));
    await this.document.createEmbeddedDocuments("Item", stock);
    await this.document.deleteEmbeddedDocuments("Item", [item.id, ...mods.map((mod) => mod.id)]);
    ui.notifications.info(game.i18n.format("LYRIAN.Mod.ReturnedToStock", {
      mods: mods.map((mod) => mod.name).join(", ")
    }));
  }

  /** The compendium entry an installed Mod was made from, if it is still there. */
  async #modSource(mod) {
    const stableId = mod.getFlag("lyrian-chronicles", "installedMod")?.stableId || mod.system?.stableId;
    const pack = game.packs.get("lyrian-chronicles.mods");
    if (!stableId || !pack) return null;
    try {
      const index = await pack.getIndex({ fields: ["system.stableId"] });
      const entry = Array.from(index).find((candidate) => candidate.system?.stableId === stableId);
      return entry ? (await pack.getDocument(entry._id))?.toObject() ?? null : null;
    } catch {
      return null;
    }
  }

  /** Use one of a consumable: pay its cost, show it in chat, use one up. */
  static async #onUseConsumable(event, target) {
    const itemId = target.closest("[data-item-id]")?.dataset.itemId;
    await this.document.useConsumable(itemId);
  }

  /** Add or take away one of a stack of gear. */
  static async #onAdjustQuantity(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    const delta = Math.trunc(Number(target.dataset.delta) || 0);
    if (!item || item.type !== "gear" || !delta) return;
    // Queued and read inside the queue: two quick clicks each read the same
    // count before, so one of them was lost.
    await queueDocumentWrite(this.document, async () => {
      if (!this.document.items.has(item.id)) return;
      const quantity = Math.max(0, Math.trunc(Number(item.system.quantity) || 0) + delta);
      await item.update({ "system.quantity": quantity });
    });
  }

  static async #onToggleEquip(event, target) {
    const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if (!item || !["weapon", "armor"].includes(item.type)) return;
    // A weapon follows what its button shows. One that is equipped but has no
    // hand free (it came over equipped, or a dual-wield partner went
    // two-handed) reads "Wield", and clicking that used to stow it instead.
    const held = (this.document.system.equipment?.weapons ?? []).some((weapon) => weapon.id === item.id);
    const equipping = item.type === "weapon" ? !held : !item.system.equipped;
    if (equipping && item.type === "armor") {
      const isShield = !!LYRIAN.armorCategories[item.system.category]?.isShield;
      const conflicts = this.document.items.filter((other) =>
        other.id !== item.id &&
        other.type === "armor" &&
        other.system.equipped &&
        !!LYRIAN.armorCategories[other.system.category]?.isShield === isShield
      );
      if (conflicts.length) {
        await this.document.updateEmbeddedDocuments(
          "Item",
          conflicts.map((other) => ({ _id: other.id, "system.equipped": false }))
        );
        ui.notifications.info(game.i18n.format("LYRIAN.Msg.EquipmentReplaced", {
          equipped: item.name,
          stowed: conflicts.map((other) => other.name).join(", ")
        }));
      }

      // A shield needs the off hand, which is exactly where the second weapon
      // of a dual-wielding pair is, and a Two-Handed weapon needs both hands.
      const handsFreed = isShield ? this.document.items.filter((other) =>
        other.type === "weapon" && other.system.equipped &&
        (other.id === this.document.system.equipment?.offHand?.id || other.system.hands === "two")
      ) : [];
      if (handsFreed.length) {
        await this.document.updateEmbeddedDocuments(
          "Item",
          handsFreed.map((other) => ({ _id: other.id, "system.equipped": false }))
        );
        ui.notifications.info(game.i18n.format("LYRIAN.Msg.EquipmentReplaced", {
          equipped: item.name,
          stowed: handsFreed.map((other) => other.name).join(", ")
        }));
      }
    }

    // Weapons are held in hands, so equipping one is a switch: anything that
    // no longer fits is stowed. Two One-Handed weapons stay held together —
    // that is dual wielding — but a Two-Handed weapon takes both hands.
    if (equipping && item.type === "weapon") {
      // Picking up a Two-Handed weapon puts the shield away.
      const shield = this.document.system.equipment?.shield;
      if (item.system.hands === "two" && shield) {
        await shield.update({ "system.equipped": false });
        ui.notifications.info(game.i18n.format("LYRIAN.Msg.EquipmentReplaced", {
          equipped: item.name,
          stowed: shield.name
        }));
      }
      const displaced = weaponsDisplacedBy(item, this.document.items, {
        shieldEquipped: Boolean(this.document.system.equipment?.shield),
        proficientWith: (weapon) => weapon.system?.proficient !== false
      });
      if (displaced.length) {
        await this.document.updateEmbeddedDocuments(
          "Item",
          displaced.map((other) => ({ _id: other.id, "system.equipped": false }))
        );
        ui.notifications.info(game.i18n.format("LYRIAN.Msg.EquipmentReplaced", {
          equipped: item.name,
          stowed: displaced.map((other) => other.name).join(", ")
        }));
      }
    }

    await item.update({ "system.equipped": equipping });
  }

  /**
   * Increment or decrement AP, RP, HP or mana from the sheet header.
   * There is no upper bound: overhealing, bonus AP and temporary mana all
   * legitimately push a resource above its normal maximum. The only floor is
   * negative max HP for hit points, since that is where Mortal Wound sits.
   */
  static async #onAdjustResource(event, target) {
    const path = target.dataset.resource;
    const delta = Number(target.dataset.delta ?? 0);
    if (!["hp", "mana", "ap", "rp"].includes(path) || !Number.isFinite(delta) || delta === 0) {
      return;
    }

    const pool = foundry.utils.getProperty(this.document, `system.${path}`);
    const max = Number(pool?.max ?? 0);
    const floor = path === "hp" ? -max : 0;
    const next = adjustResourcePool(pool, delta, { floor });

    await this.document.update({
      [`system.${path}.value`]: next.value,
      [`system.${path}.temp`]: next.temp
    });
  }

  /**
   * Roll d20 plus any displayed value: a main stat, a sub stat, or a
   * defence number the GM wants to contest directly.
   */
  static async #onRollAttribute(event, target) {
    const value = Number(target.dataset.value ?? 0);
    const label = target.dataset.label ?? game.i18n.localize("LYRIAN.Roll.Check");
    await this.document.rollAttribute(label, value);
  }

  static async #onRefreshTurn() {
    await this.document.refreshTurn();
  }

  static async #onStartEncounter() {
    await this.document.startEncounter();
  }

  static async #onTakeRest() {
    await this.document.takeRest();
  }

  static async #onRecoverInjury(event, target) {
    let id = target.closest("[data-item-id]")?.dataset.itemId;
    const injuries = this.document.items.filter((item) => item.type === "injury" && !item.system.suppressed);
    if (!id && injuries.length > 1) {
      const options = injuries.map((item) =>
        `<option value="${item.id}">${foundry.utils.escapeHTML(item.name)}</option>`).join("");
      id = await foundry.applications.api.DialogV2.prompt({
        window: { title: game.i18n.localize("LYRIAN.Action.Recover") },
        content: `<label>${game.i18n.localize("LYRIAN.Interlude.WhichInjury")} <select name="injury">${options}</select></label>`,
        ok: { callback: (dialogEvent, button) => button.form.elements.injury.value }
      }).catch(() => null);
      if (!id) return;
    }
    await this.document.recoverInjury(id);
  }

  /** Save this character to a JSON file another world can import. */
  static #onExportCharacter() {
    // Owners only: an Observer could otherwise copy someone else's character.
    if (!this.document.isOwner) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", { name: this.document.name }));
    }
    saveCharacterFile(this.document);
  }

  /** Set while an import is running, so a second click cannot start another. */
  #importing = false;

  /**
   * Replace this character with one from an exported file.
   *
   * The file is checked in full before anything changes, and a backup of the
   * character being replaced is downloaded first. The actor's own data is
   * written before its items are swapped: if that update is refused (a skill
   * over its cap), nothing on the sheet has been deleted. If swapping the
   * items fails part way, the character is put back as it was.
   */
  static async #onImportCharacter() {
    const actor = this.document;
    if (!actor.isOwner) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", { name: actor.name }));
    }
    // A token's own copy of an actor is not a character to replace.
    if (actor.isToken) return ui.notifications.warn(game.i18n.localize("LYRIAN.Transfer.TokenActor"));
    if (this.#importing) return;

    const file = await pickJsonFile();
    if (!file) return;

    let text;
    try {
      text = await file.text();
    } catch (err) {
      console.error("Lyrian Chronicles | Could not read the character file", err);
      return ui.notifications.error(game.i18n.localize("LYRIAN.Transfer.Unreadable"));
    }
    const minimum = OLDEST_CHARACTER_FILE;
    let plan = characterImportPlan(text, {
      targetType: actor.type,
      minVersion: minimum,
      maxVersion: game.system?.version ?? "",
      itemTypes: game.documentTypes?.Item ?? [],
      worldId: game.world?.id ?? ""
    });
    if (!plan.ok) {
      return ui.notifications.error(game.i18n.format(`LYRIAN.Transfer.${plan.error}`, {
        version: plan.version ?? "",
        minimum,
        current: game.system?.version ?? "",
        types: (plan.types ?? []).join(", ")
      }));
    }

    // Bring it up to this version before anything is replaced. If that can't be
    // done the character on the sheet is still untouched.
    let replaced = [];
    try {
      ({ plan, replaced } = completeImportPlan(plan, {
        Actor: actor.constructor,
        Item: CONFIG.Item.documentClass,
        ActiveEffect: CONFIG.ActiveEffect.documentClass
      }));
    } catch (err) {
      console.error("Lyrian Chronicles | The character file could not be brought up to this version", err);
      return ui.notifications.error(game.i18n.localize("LYRIAN.Transfer.Invalid"));
    }

    const escape = foundry.utils.escapeHTML ?? Handlebars.escapeExpression;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("LYRIAN.Transfer.ImportTitle") },
      content: `<p>${game.i18n.format("LYRIAN.Transfer.ImportPrompt", {
        incoming: escape(plan.name),
        current: escape(actor.name)
      })}</p>`
    });
    if (!confirmed || this.#importing) return;

    this.#importing = true;
    try {
      const previous = actor.toObject();
      const previousAmbition = actor.system.ambitionExp ?? 0;
      saveCharacterFile(actor, { backup: true });

      // This world's record of which attack cards were already answered stays
      // with the actor; dropping it would let the same card be answered twice.
      const answered = actor.getFlag("lyrian-chronicles", "resolvedAttacks");
      if (answered) {
        plan.update.flags["lyrian-chronicles"] ??= {};
        plan.update.flags["lyrian-chronicles"].resolvedAttacks = foundry.utils.deepClone(answered);
      }

      const imported = await replaceCharacter(actor, plan, { ambitionExp: plan.ambitionExp });
      if (imported === "refused") {
        return ui.notifications.warn(game.i18n.localize("LYRIAN.Transfer.Refused"));
      }
      if (imported !== "done") {
        console.error("Lyrian Chronicles | Character import failed; restoring", imported);
        const restored = await replaceCharacter(actor, restorePlan(previous), {
          ambitionExp: previousAmbition
        }).catch((err) => err);
        return ui.notifications.error(game.i18n.localize(restored === "done"
          ? "LYRIAN.Transfer.FailedRestored"
          : "LYRIAN.Transfer.FailedUseBackup"), { permanent: restored !== "done" });
      }
      ui.notifications.info(game.i18n.format("LYRIAN.Transfer.Imported", { name: actor.name }));
      if (replaced.length) {
        console.warn("Lyrian Chronicles | Values this version doesn't accept, set to their defaults", replaced);
        ui.notifications.warn(game.i18n.format("LYRIAN.Transfer.Replaced", {
          count: replaced.length, list: replaced.slice(0, 3).join(", ")
        }), { permanent: true });
      }
    } finally {
      this.#importing = false;
    }
  }

  static #onOpenCharacterCreation() {
    if (!this.document.isOwner) {
      return ui.notifications.warn(game.i18n.format("LYRIAN.Warn.NotOwner", {
        name: this.document.name
      }));
    }
    return game.lyrian.runCharacterCreation(this.document);
  }

  static async #onTrain() {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("LYRIAN.Action.Train") },
      content: `<p>${game.i18n.format("LYRIAN.Interlude.TrainPrompt", { exp: LYRIAN.progression.trainExp })}</p>`
    });
    if (confirmed) await this.document.train();
  }

  static async #onSpendExp() {
    const available = this.document.system.exp.available;
    const amount = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.localize("LYRIAN.Interlude.Train") },
      content: `<p>${game.i18n.format("LYRIAN.Interlude.ExpAvailable", { exp: available })}</p>
                <label>${game.i18n.localize("LYRIAN.Interlude.ExpToCommit")} <input type="number" name="exp" value="100" min="0" max="${available}" /></label>
                <label>${game.i18n.localize("LYRIAN.Interlude.Reason")} <input type="text" name="reason" placeholder="${game.i18n.localize("LYRIAN.Interlude.ReasonPlaceholder")}" /></label>`,
      ok: {
        callback: (event, button) => ({
          exp: Number(button.form.elements.exp.value),
          reason: button.form.elements.reason.value
        })
      }
    }).catch(() => null);

    if (!amount?.exp) return;
    await this.document.spendExp(amount.exp, amount.reason);
  }

}

/* -------------------------------------------- */
/*  Character files                              */
/* -------------------------------------------- */

/**
 * Write a plan onto an actor: its data first, then its effects and items.
 * @returns {Promise<"done"|"refused"|Error>} "refused" when the actor update
 *   was turned down before anything changed.
 */
async function replaceCharacter(actor, plan, { ambitionExp = 0 } = {}) {
  // Read by the progression hook (skip until the items are all back) and by
  // the actor's update guard (check the incoming character against itself).
  const options = { lyrianCharacterImport: { ambitionExp } };
  let updated;
  try {
    updated = await actor.update(plan.update, { ...options, recursive: false, diff: false });
  } catch (err) {
    // Thrown by validation, before anything was written.
    console.error("Lyrian Chronicles | The imported character was not accepted", err);
  }
  if (!updated) return "refused";
  try {
    await actor.update(plan.tokenUpdate, options);
    const effects = actor.effects.map((effect) => effect.id);
    if (effects.length) await actor.deleteEmbeddedDocuments("ActiveEffect", effects, options);
    const items = actor.items.map((item) => item.id);
    if (items.length) await actor.deleteEmbeddedDocuments("Item", items, options);
    const createOptions = { ...options, keepId: true };
    if (plan.items.length) await actor.createEmbeddedDocuments("Item", plan.items, createOptions);
    if (plan.effects.length) await actor.createEmbeddedDocuments("ActiveEffect", plan.effects, createOptions);
    if (plan.items.length !== actor.items.size) throw new Error("Not every item was created");
    // Once, now everything is in place, rather than per item while half done.
    await actor.syncProgressionFeatures?.();
    return "done";
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/** A plan that puts an actor back exactly as `source` (actor.toObject()) was. */
function restorePlan(source) {
  return {
    update: {
      name: source.name,
      img: source.img,
      system: source.system,
      flags: source.flags ?? {}
    },
    tokenUpdate: {
      "prototypeToken.name": source.prototypeToken?.name ?? source.name,
      "prototypeToken.texture.src": source.prototypeToken?.texture?.src ?? source.img
    },
    items: source.items ?? [],
    effects: source.effects ?? []
  };
}

/** Download an actor as a character file. */
function saveCharacterFile(actor, { backup = false } = {}) {
  const data = characterExportData(actor.toObject(), {
    systemVersion: game.system?.version,
    coreVersion: game.version,
    world: game.world?.id,
    exportedAt: new Date().toISOString()
  });
  const name = characterExportFileName(actor.name).replace(/\.json$/, backup ? "-backup.json" : ".json");
  const json = JSON.stringify(data, null, 2);
  // Foundry's own helper where it exists; the desktop app's save dialog uses it.
  if (typeof foundry.utils.saveDataToFile === "function") {
    return foundry.utils.saveDataToFile(json, "application/json", name);
  }
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked later rather than at once: some browsers start the download
  // asynchronously and would find the URL already gone.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Ask for one .json file; resolves null when the picker is dismissed. */
function pickJsonFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
