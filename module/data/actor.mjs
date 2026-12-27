import { boostTotals } from "../rules/consumable-effects.mjs";
import { raceChoiceSkills } from "../rules/race-choices.mjs";
import { masteredElements } from "../rules/elements.mjs";
import { freeExpertise } from "../rules/free-expertise.mjs";
import { carrierLoad } from "../rules/carriers.mjs";
import { classPassiveBonuses } from "../rules/class-passives.mjs";
import { racialTraits } from "../rules/race-traits.mjs";
import { breakthroughBonuses } from "../rules/breakthrough-effects.mjs";
import { applyOwnedProficiencies } from "../rules/equipment-import.mjs";
import { LYRIAN } from "../config.mjs";
import { armorValues, equippedArmorContribution, equippedArmorSlots } from "../rules/armor.mjs";
import { installedModsOn, wearerModTotals } from "../rules/mod-effects.mjs";
import { equippedWeaponSlots } from "../rules/weapon-slots.mjs";
import { CUSTOM_OUTPUT_TYPES } from "../rules/crafting.mjs";
import { derivedGuardValues } from "../rules/damage.mjs";
import { statblockAccuracy } from "../rules/monster-attack.mjs";
import { injuryPenalties } from "../rules/injuries.mjs";
import {
  raceAmbitionExp,
  spiritCoreFromExp,
  selectedRaceBonuses,
  selectedRaceSkillBonuses
} from "../rules/progression.mjs";

/** Whether one of these items is the rulebook ability with this ID. */
const ownsAbility = (items, id) => Array.from(items ?? []).some((item) => item.system?.stableId === id);

const fields = foundry.data.fields;

/**
 * Shorthand for a non-negative integer field.
 */
function int(initial = 0, extra = {}) {
  return new fields.NumberField({ required: true, integer: true, initial, ...extra });
}

/**
 * A skill can carry several expertises — "Athletics (Climbing)" and
 * "Athletics (Swimming)" are separate purchases that apply to different rolls,
 * so each needs its own name and rank.
 */
function expertiseList() {
  return new fields.ArrayField(
    new fields.SchemaField({
      name: new fields.StringField({ required: true, blank: true, initial: "" }),
      rank: int(0, { min: 0 })
    }),
    { required: false, initial: [] }
  );
}

/* -------------------------------------------- */

/**
 * Shared schema and derivation for every actor in Lyr.
 */
export class LyrianActorBase extends foundry.abstract.TypeDataModel {
  static defineSchema() {
    const schema = {};

    // Zero identifies documents created before per-document version tracking.
    // LyrianActor._preCreate stamps new documents with the current revision.
    schema.schemaVersion = int(0, { min: 0 });

    schema.hp = new fields.SchemaField({
      value: int(30),
      max: int(30),
      temp: int(0),
      maxBonus: int(0)
    });

    schema.mana = new fields.SchemaField({
      value: int(6),
      max: int(6),
      temp: int(0),
      maxBonus: int(0)
    });

    schema.ap = new fields.SchemaField({
      value: int(4),
      max: int(4),
      temp: int(0),
      bonus: int(0)
    });

    schema.rp = new fields.SchemaField({
      value: int(2),
      max: int(2),
      temp: int(0),
      bonus: int(0)
    });

    // Main stats.
    schema.stats = new fields.SchemaField(
      Object.keys(LYRIAN.mainStats).reduce((obj, key) => {
        obj[key] = new fields.SchemaField({
          value: int(3, { min: 0 }),
          bonus: int(0)
        });
        return obj;
      }, {})
    );

    // Sub stats.
    schema.subStats = new fields.SchemaField(
      Object.keys(LYRIAN.subStats).reduce((obj, key) => {
        obj[key] = new fields.SchemaField({
          value: int(1, { min: 0 }),
          bonus: int(0)
        });
        return obj;
      }, {})
    );

    schema.defences = new fields.SchemaField({
      guardBonus: int(0),
      evasionBonus: int(0),
      blockBonus: int(0),
      potencyBonus: int(0),
      saveBonus: int(0),
      accuracyBonus: int(0)
    });

    schema.movement = new fields.SchemaField({
      speed: int(LYRIAN.baseSpeed),
      bonus: int(0),
      fly: int(0),
      swim: int(0)
    });

    schema.initiative = new fields.SchemaField({
      bonus: int(0)
    });

    schema.size = new fields.StringField({
      required: true,
      initial: "medium",
      choices: Object.keys(LYRIAN.creatureSizes)
    });

    schema.biography = new fields.HTMLField({ required: false, blank: true });

    // What a potion, elixir or flask does for a while, and until when. See
    // rules/consumable-effects.mjs.
    schema.boosts = new fields.ArrayField(new fields.ObjectField(), { required: false, initial: [] });

    // Coin. On the base rather than on characters alone, because a merchant
    // NPC needs a purse for a trade to move money in both directions.
    schema.clim = int(0, { min: 0 });

    // The damage type of an attack this actor makes without a weapon Item to
    // carry one: a character's unarmed strike, and a monster's stat-block
    // attack. Both were hardcoded to physical, which left a monk with burning
    // fists and an acid-spitting beast alike dealing plain physical damage.
    schema.universalDamageType = new fields.StringField({
      required: true,
      initial: "physical",
      choices: Object.keys(LYRIAN.damageTypes)
    });

    // Per-turn state, cleared by refreshTurn. Stored rather than held in
    // memory so a reload part way through a turn cannot hand back a free
    // attack that was already taken.
    schema.turn = new fields.SchemaField({
      // The weapon whose light attack opened the dual wield window.
      dualWieldOpenerId: new fields.StringField({ blank: true, initial: "" }),
      // Whether this turn's one free follow-up has been spent.
      dualWieldUsed: new fields.BooleanField({ initial: false })
    });

    return schema;
  }

  /* -------------------------------------------- */

  /**
   * Derive everything the rulebook calculates from stats and equipment.
   * Runs after Active Effects have been applied.
   */
  prepareDerivedData() {
    const stats = this.stats;
    const subStats = this.subStats;

    // Primary-race attributes are derived from the owned compendium Race item.
    // Keeping them derived prevents re-applying bonuses when a sheet reloads.
    const races = this.parent?.items?.filter((item) => item.type === "race") ?? [];
    for (const race of races) {
      const bonuses = selectedRaceBonuses(race.system);
      for (const [key, value] of Object.entries(bonuses.main)) {
        if (stats[key]) stats[key].bonus += Number(value) || 0;
      }
      for (const [key, value] of Object.entries(bonuses.sub)) {
        if (subStats[key]) subStats[key].bonus += Number(value) || 0;
      }
    }

    // Likewise a breakthrough's permanent bonuses: they last as long as the
    // breakthrough is on the sheet.
    const breakthroughs = breakthroughBonuses(this.parent?.items);
    this.breakthroughBonuses = breakthroughs;
    for (const [key, value] of Object.entries(breakthroughs.main)) stats[key].bonus += value;
    for (const [key, value] of Object.entries(breakthroughs.sub)) subStats[key].bonus += value;
    // And the stat increases picked at class levels 5 and 7.
    const classPicks = classPassiveBonuses(this.parent?.items);
    this.classPicks = classPicks;
    for (const [key, value] of Object.entries(classPicks.stats)) stats[key].bonus += value;
    for (const [key, value] of Object.entries(classPicks.subStats)) subStats[key].bonus += value;
    // What the race is: size, always-on traits, base speed.
    const racial = racialTraits(this.parent?.items);
    for (const [key, value] of Object.entries(racial.main)) stats[key].bonus += value;
    // A drunk elixir or a flask's glue, for as long as it lasts.
    const boost = boostTotals(this.boosts);
    this.boost = boost;
    for (const key of Object.keys(LYRIAN.mainStats)) stats[key].bonus += boost[key];
    if (racial.size) this.size = racial.size;
    if (breakthroughs.size) this.size = breakthroughs.size;
    // A base speed typed by hand is the player's; only the standard one moves.
    const racialSpeed = racial.speed && this.movement.speed === LYRIAN.baseSpeed
      ? racial.speed - LYRIAN.baseSpeed : 0;

    for (const stat of Object.values(stats)) stat.total = stat.value + stat.bonus;
    for (const stat of Object.values(subStats)) stat.total = stat.value + stat.bonus;

    const power = stats.power.total;
    const focus = stats.focus.total;
    const agility = stats.agility.total;
    const toughness = stats.toughness.total;

    // Equipment contributions.
    const gear = this._prepareEquipment();
    // Injuries from the injury table (Head: 1 less AP, Leg: 10 less movement).
    const injury = injuryPenalties(this.parent?.items);
    this.injuryPenalty = injury;

    // Resources.
    this.hp.max = 20 + toughness * 10 + (this.hp.maxBonus ?? 0) + classPicks.hp + boost.hp;
    this.mana.max = Math.max(0, 6 + power + (this.mana.maxBonus ?? 0) + gear.mana + breakthroughs.mana + classPicks.mana);

    // Current values are deliberately NOT capped at max. Overhealing, temporary
    // boosts and GM fiat all need to push a resource past its normal ceiling.
    this.hp.over = this.hp.value > this.hp.max;
    this.mana.over = this.mana.value > this.mana.max;

    // HP and mana have final maxima by now. AP and RP do not: their max is set
    // by the character/NPC subclass after this runs, so they are finished there.
    this._finishPools(this.hp, this.mana);

    // Guard and Block use separate effect channels.
    const guardValues = derivedGuardValues({
      toughness,
      equipmentGuard: gear.guard + racial.guard,
      equipmentBlockValue: gear.blockValue + racial.block,
      guardBonus: this.defences.guardBonus + boost.guard,
      blockBonus: this.defences.blockBonus + boost.block
    });
    this.guard = Math.min(guardValues.guard, boost.caps.guard ?? Infinity);
    this.blockGuard = Math.min(guardValues.blockGuard, boost.caps.block ?? Infinity);
    this.evasion = 7 + agility + racial.evasion + gear.evasion + this.defences.evasionBonus + injury.evasion;
    this.evasion += boost.evasion;
    // A Mod can move Dodge without moving Evasion (Fog Plates, Agile Weave).
    this.dodgeModifier = gear.dodge;
    this.dodgeEvasion = this.evasion + LYRIAN.dodgeBonus + gear.dodge;
    this.dodgeEvasion += boost.dodge;
    this.potency = 11 + focus + this.defences.potencyBonus + boost.potency;
    this.save = toughness + this.defences.saveBonus + boost.save
      // "You gain a +1 bonus to saves."
      + (ownsAbility(this.parent?.items, "monster-ability--elite-solo-aura") ? 1 : 0);

    this.initiative.value = Math.max(
      0,
      agility + gear.initiative + this.initiative.bonus + breakthroughs.initiative
        + classPicks.initiative
    );

    // "Your movement speed becomes 50ft" replaces the base, not the bonuses.
    this.movement.total = Math.max(0, (boost.speed || this.movement.speed + racialSpeed) + this.movement.bonus
      + boost.movement + breakthroughs.speed + gear.speed + injury.speed);
    if (boost.half) this.movement.total = Math.floor(this.movement.total / 2);

    // Accuracy shorthands used by the roll helpers.
    this.accuracy = {
      standard: focus + this.defences.accuracyBonus + injury.accuracy + boost.accuracy,
      precise: focus * 2 + this.defences.accuracyBonus + injury.accuracy + boost.accuracy
    };

    this.equipment = gear;
    this.burden = gear.burden;
    this.burdenLimit = LYRIAN.burdenLimit + breakthroughs.burdenLimit + racial.burdenLimit + classPicks.burden;
    this.overBurdened = gear.burden > this.burdenLimit;
  }

  /* -------------------------------------------- */

  /** Stunned and Weakened set a ceiling on the maximum, whatever raises it. */
  _capEconomy() {
    for (const pool of ["ap", "rp"]) {
      this[pool].uncapped = this[pool].max;
      this[pool].max = Math.min(this[pool].max, this.boost.caps[pool] ?? Infinity);
    }
  }

  /**
   * Effective total and bar capacity for a resource pool.
   * `capacity` is max plus temp, so a boosted bar grows instead of compressing.
   */
  _finishPools(...pools) {
    for (const pool of pools) {
      const temp = pool.temp ?? 0;
      pool.total = pool.value + temp;
      pool.capacity = Math.max(1, pool.max + temp);
    }
  }

  /**
   * Sum equipped armour, shields and carried burden.
   * Only one armour applies; shields stack with armour but only for Block.
   */
  _prepareEquipment() {
    const out = {
      guard: 0,
      evasion: 0,
      initiative: 0,
      blockValue: 0,
      burden: 0,
      armor: null,
      shield: null,
      armorConflicts: [],
      weapons: [],
      mainHand: null,
      offHand: null,
      weaponConflicts: [],
      dualWielding: false
    };

    const items = this.parent?.items ?? [];
    const armorSlots = equippedArmorSlots(items);
    out.armor = armorSlots.armor;
    out.shield = armorSlots.shield;
    out.armorConflicts = armorSlots.conflicts;
    // Kit Expert lightens one kit, so it is spent on the heaviest carried.
    const heaviestKit = Math.max(0, ...Array.from(items)
      .filter((item) => item.type === "gear" && item.system.isKit && (item.system.totalBurden ?? 0) > 0)
      .map((item) => item.system.burden));
    out.burden -= Math.min(heaviestKit, this.breakthroughBonuses?.kitBurden ?? 0);
    // Field Medic: "Medical and Surgery kits ... have their burden reduced by
    // 1, down to a minimum of 0."
    if (ownsAbility(items, "ability--field-medic")) {
      const kits = Array.from(items).filter((item) => item.type === "gear" && /\b(medical|surgery) kit\b/i.test(item.name));
      const weight = kits.reduce((sum, item) => sum + (item.system.totalBurden ?? 0), 0);
      // Kit Expert may have taken all of the only one's weight already.
      const left = kits.some((item) => item.system.burden === heaviestKit)
        ? weight - Math.min(heaviestKit, this.breakthroughBonuses?.kitBurden ?? 0) : weight;
      out.burden -= Math.max(0, Math.min(left, kits.filter((item) => (item.system.totalBurden ?? 0) > 0).length));
    }
    // What sits in an alchemy rig or a fuel cartridge pack weighs nothing.
    out.carried = carrierLoad(items);
    out.burden -= out.carried.saved;
    // Magitechnician: "+1 Burden that must be spent on an artifice."
    const artifices = Array.from(items).filter((item) =>
      item.flags?.["lyrian-chronicles"]?.officialEquipment?.category === "Artifice")
      .reduce((total, item) => total + (item.system.totalBurden ?? item.system.burden ?? 0), 0);
    out.burden -= Math.min(artifices, this.classPicks?.artificeBurden ?? 0);

    const activeArmorIds = new Set(
      [armorSlots.armor?.id, armorSlots.shield?.id].filter(Boolean)
    );

    for (const item of items) {
      const sys = item.system;

      // The item decides: combat items and carried kits count, stored kits
      // (0.13.3) and other non-combat items do not.
      if (item.type === "gear") {
        out.burden += sys.totalBurden ?? 0;
        continue;
      }

      // Burden counts every weapon carried; which ones are *held* is decided
      // by the hand slots below.
      if (item.type === "weapon") {
        out.burden += sys.burden ?? 0;
        continue;
      }

      if (item.type !== "armor") continue;

      out.burden += sys.burden ?? armorValues(sys).category.burden ?? 0;
      if (!activeArmorIds.has(item.id)) continue;
      const contribution = equippedArmorContribution(sys, installedModsOn(item.id, items));

      out.guard += contribution.guard;
      out.evasion += contribution.evasion;
      out.initiative += contribution.initiative;
      out.blockValue += contribution.blockValue;
    }

    const weaponSlots = equippedWeaponSlots(items, {
      shieldEquipped: Boolean(armorSlots.shield),
      proficientWith: (weapon) => weapon.system?.proficient !== false
    });
    out.mainHand = weaponSlots.mainHand;
    out.offHand = weaponSlots.offHand;
    out.weaponConflicts = weaponSlots.conflicts;
    out.dualWielding = weaponSlots.dualWielding;
    out.twinStrike = weaponSlots.twinStrike;
    out.weapons = weaponSlots.held;
    // "While you have at least 1 hand empty and aren't wielding a shield, you
    // gain a +4 Shield bonus to your block."
    const bothHands = out.weapons.length > 1 || out.weapons.some((weapon) => weapon.system?.hands === "two");
    if (!armorSlots.shield && !bothHands && ownsAbility(items, "key-ability--shielding-fist")) out.blockValue += 4;

    // Always-on Mods: only while their armour is worn or their weapon held,
    // except a burden change, which follows the item wherever it is carried.
    const rp = this.rp ?? {};
    const mods = wearerModTotals({
      items,
      activeHostIds: new Set([...activeArmorIds, ...out.weapons.map((weapon) => weapon.id)]),
      shieldEquipped: Boolean(armorSlots.shield),
      outOfRp: (Number(rp.value) || 0) + (Number(rp.temp) || 0) <= 0
    });
    out.guard += mods.totals.guard;
    out.blockValue += mods.totals.block;
    out.evasion += mods.totals.evasion;
    out.initiative += mods.totals.initiative;
    out.burden += mods.totals.burden;
    out.dodge = mods.totals.dodge;
    out.mana = mods.totals.mana;
    out.rp = mods.totals.rp;
    out.speed = mods.totals.speed;
    out.modEffects = mods.applied;

    return out;
  }
}

/* -------------------------------------------- */
/*  Player characters                            */
/* -------------------------------------------- */

export class LyrianCharacter extends LyrianActorBase {
  /** @override A purse saved below zero (before it was floored) loads as empty. */
  static migrateData(source) {
    if (typeof source?.clim === "number" && source.clim < 0) source.clim = 0;
    return super.migrateData(source);
  }

  static defineSchema() {
    const schema = super.defineSchema();

    schema.exp = new fields.SchemaField({
      total: int(0),
      spent: int(0),
      // EXP spent from the character-creation breakthrough budget, which the
      // rulebook keeps out of Spirit Core. Part of `spent`, not on top of it.
      outsideCore: int(0, { min: 0 })
    });

    // Rulebook 0.13.3: Spirit Core is held at 9999 until this is ticked.
    schema.skyboundTrial = new fields.BooleanField({ initial: false });

    schema.interlude = new fields.SchemaField({
      points: int(0),
      errandPoints: int(0)
    });

    // Characters start with the rulebook's purse; the field itself lives on
    // the base so an NPC merchant has somewhere to keep takings.
    schema.clim = int(LYRIAN.progression.startingClim, { min: 0 });

    // Main skills: ranks plus a single named expertise.
    schema.skills = new fields.SchemaField(
      Object.keys(LYRIAN.skills).reduce((obj, key) => {
        obj[key] = new fields.SchemaField({
          rank: int(0, { min: 0 }),
          expertises: expertiseList(),
          bonus: int(0)
        });
        return obj;
      }, {})
    );

    schema.artisan = new fields.SchemaField(
      Object.keys(LYRIAN.artisanSkills).reduce((obj, key) => {
        obj[key] = new fields.SchemaField({
          rank: int(0, { min: 0 }),
          expertises: expertiseList(),
          bonus: int(0)
        });
        return obj;
      }, {})
    );

    schema.gathering = new fields.SchemaField(
      Object.keys(LYRIAN.gatheringSkills).reduce((obj, key) => {
        obj[key] = new fields.SchemaField({
          rank: int(0, { min: 0 }),
          bonus: int(0)
        });
        return obj;
      }, {})
    );

    schema.crafting = new fields.SchemaField({
      projects: new fields.ArrayField(
        new fields.SchemaField({
          name: new fields.StringField({ required: true, blank: true, initial: "" }),
          skill: new fields.StringField({
            required: true,
            initial: "blacksmith",
            choices: Object.keys(LYRIAN.artisanSkills)
          }),
          // The item's crafting HP: the points the craft must reach to
          // succeed. Replaces the old single-roll DC.
          requiredPoints: int(30, { min: 0 }),
          // How many Crafting Dice the craft has to spend on actions.
          craftingDice: int(5, { min: 0 }),
          // C mod slots the craft's artifice parts give (Iron 1 … Escudo 5).
          artificeSlots: int(0, { min: 0 }),
          // A crafting tool's bonuses: "+1 (or +2) to each crafting dice roll"
          // and "+5 (or +10) once at the end of your craft". Unbounded below
          // so a GM can express a penalty for improvised tools.
          diceBonus: int(0),
          finishBonus: int(0),

          // Live session state. A craft is worked at across several actions,
          // so where it has got to has to survive a reload.
          points: int(0, { min: 0 }),
          diceSpent: int(0, { min: 0 }),
          usedActions: new fields.ArrayField(
            new fields.StringField({ blank: false }),
            { required: false, initial: [] }
          ),
          installedMods: new fields.ArrayField(
            new fields.SchemaField({
              itemId: new fields.StringField({ required: true, blank: true, initial: "" }),
              name: new fields.StringField({ required: true, blank: true, initial: "" }),
              cost: int(0, { min: 0 })
            }),
            { required: false, initial: [] }
          ),
          // The craft has ended, successfully or not.
          finished: new fields.BooleanField({ initial: false }),

          materials: new fields.ArrayField(
            new fields.SchemaField({
              itemId: new fields.StringField({ required: true, blank: true, initial: "" }),
              quantity: int(0, { min: 0 })
            }),
            { required: false, initial: [] }
          ),
          mods: new fields.ArrayField(
            new fields.SchemaField({
              itemId: new fields.StringField({ required: true, blank: true, initial: "" })
            }),
            { required: false, initial: [] }
          ),
          outputUuid: new fields.StringField({ required: true, blank: true, initial: "" }),
          outputName: new fields.StringField({ required: true, blank: true, initial: "" }),
          // Blank means "copy the linked output". Set, it forges a bare item of
          // this type so a project can make something that does not exist yet.
          customType: new fields.StringField({
            required: true,
            blank: true,
            initial: "",
            choices: ["", ...CUSTOM_OUTPUT_TYPES]
          }),
          customName: new fields.StringField({ required: true, blank: true, initial: "" }),
          attempts: int(0, { min: 0 }),
          completed: new fields.BooleanField({ initial: false })
        }),
        { required: false, initial: [] }
      )
    });

    schema.proficiencies = new fields.SchemaField({
      weapons: new fields.SetField(new fields.StringField(), { required: false }),
      armor: new fields.SetField(new fields.StringField(), { required: false }),
      languages: new fields.SetField(new fields.StringField(), { required: false }),
      unarmed: new fields.BooleanField({ initial: false })
    });
    schema.proficiencyChoiceSelections = new fields.ObjectField({
      required: true,
      nullable: false,
      initial: {}
    });

    schema.details = new fields.SchemaField({
      race: new fields.StringField({ blank: true, initial: "" }),
      subrace: new fields.StringField({ blank: true, initial: "" }),
      gender: new fields.StringField({ blank: true, initial: "" }),
      age: new fields.StringField({ blank: true, initial: "" }),
      height: new fields.StringField({ blank: true, initial: "" }),
      weight: new fields.StringField({ blank: true, initial: "" }),
      worship: new fields.StringField({ blank: true, initial: "" }),
      pronouns: new fields.StringField({ blank: true, initial: "" }),
      party: new fields.StringField({ blank: true, initial: "" }),
      partyRole: new fields.StringField({ blank: true, initial: "" })
    });

    schema.encounter = new fields.SchemaField({
      secretArtUsed: new fields.BooleanField({ initial: false }),
      // The first Circuit ability of a fight costs 1 Mana less.
      circuitUsed: new fields.BooleanField({ initial: false }),
      encounterStartUsed: new fields.BooleanField({ initial: false }),
      conclusionUsed: new fields.BooleanField({ initial: false }),
      downedThisEncounter: int(0)
    });

    return schema;
  }

  /* -------------------------------------------- */

  prepareDerivedData() {
    // Before the equipment totals, which read each item's proficiency.
    applyOwnedProficiencies(this.parent);
    super.prepareDerivedData();

    // Spirit core is the EXP you have spent (less the creation breakthrough
    // budget). Ambition EXP is extra EXP to spend, counted once it is spent.
    const primaryRace = this.parent?.items?.find(
      (item) => item.type === "race" && item.system.raceKind === "primary"
    );
    this.ambitionExp = primaryRace?.system.ambitionExp || raceAmbitionExp(primaryRace?.system.ambition);
    this.spiritCore = spiritCoreFromExp(this.exp.spent, this.exp.outsideCore);
    this.exp.available = this.exp.total + this.ambitionExp - this.exp.spent;

    // Skill caps loosen as your spirit core grows.
    const caps = LYRIAN.skillCaps;
    if (this.spiritCore >= caps.uncappedThreshold) this.skillCap = Infinity;
    else if (this.spiritCore >= caps.skyboundThreshold) this.skillCap = caps.base + caps.skyboundBonus;
    else this.skillCap = caps.base;

    this.tier = LYRIAN.spiritCoreTiers.reduce(
      (best, t) => (this.spiritCore >= t.threshold ? t : best),
      LYRIAN.spiritCoreTiers[0]
    );

    // Racial skill points are kept on their Race item and applied as derived
    // bonuses. Changing race therefore removes the old grant cleanly without
    // erasing skill ranks the player purchased normally.
    this.raceSkillPoints = { granted: 0, allocated: 0, unallocated: 0 };
    // Points given by a race, a breakthrough or a class are skill points like
    // bought ones, so they count towards the skill cap.
    const addPoints = (skill, value) => {
      if (!skill) return;
      skill.bonus += value;
      skill.points = (skill.points ?? 0) + value;
    };
    for (const race of this.parent?.items?.filter((item) => item.type === "race") ?? []) {
      const selection = selectedRaceSkillBonuses(race.system);
      this.raceSkillPoints.granted += selection.granted;
      this.raceSkillPoints.allocated += selection.allocated;
      this.raceSkillPoints.unallocated += selection.unallocated;
      for (const [key, value] of Object.entries(selection.bonuses)) {
        addPoints(this.skills[key], value);
      }
    }

    for (const [key, value] of Object.entries(this.breakthroughBonuses.skills)) addPoints(this.skills[key], value);
    for (const [key, value] of Object.entries(raceChoiceSkills(this.parent?.items ?? []))) addPoints(this.skills[key], value);
    for (const group of ["skills", "artisan", "gathering"]) {
      for (const [key, value] of Object.entries(this.classPicks[group])) addPoints(this[group][key], value);
    }

    // Action economy. Player characters are always heroic.
    const economy = LYRIAN.actionEconomy.heroic;
    const injury = this.injuryPenalty ?? {};
    this.ap.max = Math.max(0, economy.ap + this.ap.bonus + (injury.ap ?? 0) + this.boost.ap);
    this.rp.max = Math.max(0, economy.rp + this.stats.agility.total + this.rp.bonus
      + (this.equipment?.rp ?? 0) + (injury.rp ?? 0) + this.boost.rp);
    this._capEconomy();
    this._finishPools(this.ap, this.rp);

    // Elements mastered, and expertise a trait or key ability gives.
    this.elements = masteredElements(this.parent?.items ?? []);
    const free = freeExpertise(this.parent?.items ?? []);
    for (const [key, skill] of Object.entries(this.skills)) skill.free = free[key] ?? [];
    for (const [key, skill] of Object.entries(this.artisan)) skill.transmuter = this.classPicks.transmuter[key] ?? 0;

    this._prepareSkillTotals();
  }

  /* -------------------------------------------- */

  /**
   * Skill check bonus = sub stat + ranks + highest applicable expertise.
   * Artisan and gathering skills do not add a sub stat.
   */
  _prepareSkillTotals() {
    for (const [key, skill] of Object.entries(this.skills)) {
      const statKey = LYRIAN.skills[key].stat;
      const stat = this.subStats[statKey]?.total ?? 0;
      skill.stat = statKey;
      skill.total = stat + skill.rank + skill.bonus;
      skill.atCap = skill.rank + (skill.points ?? 0) >= this.skillCap;
      skill.cap = Number.isFinite(this.skillCap) ? this.skillCap : null;
      this._prepareExpertises(skill, this.skillCap);
    }

    for (const skill of Object.values(this.artisan)) {
      skill.total = skill.rank + skill.bonus;
      skill.atCap = skill.rank + (skill.points ?? 0) >= LYRIAN.skillCaps.artisan;
      skill.cap = LYRIAN.skillCaps.artisan;
      this._prepareExpertises(skill, LYRIAN.skillCaps.artisan);
    }

    for (const skill of Object.values(this.gathering)) {
      skill.total = skill.rank + skill.bonus;
      skill.atCap = skill.rank + (skill.points ?? 0) >= LYRIAN.skillCaps.gathering;
      skill.cap = LYRIAN.skillCaps.gathering;
    }
  }

  /**
   * Give each expertise its own roll total, and record the best one so the
   * sheet can show what this skill is capable of at a glance.
   */
  _prepareExpertises(skill, cap = Infinity) {
    let best = null;
    for (const expertise of skill.expertises ?? []) {
      // One the character also has for free (Cu Sith's Smell) adds up.
      const same = (skill.free ?? []).find(({ name }) => name.toLowerCase() === expertise.name.trim().toLowerCase());
      expertise.free = same?.rank ?? 0;
      expertise.total = skill.total + expertise.rank + expertise.free;
      expertise.cap = Number.isFinite(cap) ? cap : null;
      expertise.atCap = expertise.rank >= cap;
      if (!best || expertise.total > best.total) best = expertise;
    }
    skill.free = (skill.free ?? []).map((entry) => ({ ...entry, total: skill.total + entry.rank }))
      .filter(({ name }) => !(skill.expertises ?? []).some((own) => own.name.trim().toLowerCase() === name.toLowerCase()));
    for (const entry of skill.free) if (!best || entry.total > best.total) best = entry;
    skill.bestExpertise = best;
    skill.hasExpertise = (skill.expertises?.length ?? 0) + skill.free.length > 0;
  }
}

/* -------------------------------------------- */
/*  NPCs                                         */
/* -------------------------------------------- */

export class LyrianNPC extends LyrianActorBase {
  static defineSchema() {
    const schema = super.defineSchema();

    schema.rank = new fields.StringField({
      required: true,
      initial: "grunt",
      choices: Object.keys(LYRIAN.combatantTypes)
    });

    schema.details = new fields.SchemaField({
      creatureType: new fields.StringField({ blank: true, initial: "" }),
      powerLevel: int(0),
      expReward: int(0),
      astraCorruption: int(0),
      dangerLevel: new fields.StringField({ blank: true, initial: "" }),
      recommended: new fields.StringField({ blank: true, initial: "" }),
      appearance: new fields.StringField({ blank: true, initial: "" }),
      habitat: new fields.StringField({ blank: true, initial: "" }),
      strongAgainst: new fields.StringField({ blank: true, initial: "" }),
      weakAgainst: new fields.StringField({ blank: true, initial: "" })
    });

    schema.encounter = new fields.SchemaField({
      secretArtUsed: new fields.BooleanField({ initial: false }),
      // The first Circuit ability of a fight costs 1 Mana less.
      circuitUsed: new fields.BooleanField({ initial: false })
    });

    // An NPC the GM has opened as a shop: its inventory is the shelf.
    // See rules/shop.mjs.
    schema.shop = new fields.SchemaField({
      open: new fields.BooleanField({ initial: false }),
      unlimited: new fields.BooleanField({ initial: true }),
      buys: new fields.BooleanField({ initial: true }),
      sellPercent: int(100, { min: 0 }),
      buyPercent: int(50, { min: 0 })
    });

    schema.gatherables = new fields.StringField({ blank: true, initial: "" });
    schema.tactics = new fields.HTMLField({ required: false, blank: true });
    schema.runningMonster = new fields.HTMLField({ required: false, blank: true });
    schema.official = new fields.SchemaField({
      enabled: new fields.BooleanField({ initial: false }),
      hp: int(0),
      mana: int(0),
      ap: int(0),
      rp: int(0),
      initiative: int(0),
      evasion: int(0),
      dodgeEvasion: int(0),
      guard: int(0),
      blockGuard: int(0),
      movement: int(0),
      lightAttack: new fields.StringField({ blank: true, initial: "" }),
      heavyAttack: new fields.StringField({ blank: true, initial: "" }),
      notableSkills: new fields.StringField({ blank: true, initial: "" })
    });
    schema.source = new fields.ObjectField({ required: true, nullable: false, initial: {} });

    return schema;
  }

  /* -------------------------------------------- */

  prepareDerivedData() {
    super.prepareDerivedData();

    if (this.official.enabled) {
      // The printed numbers replace what stats and gear would give (the stat
      // block already counts its gear), but the Bonuses panel, Active Effects
      // and injuries still apply on top, as they do for any other creature.
      const injury = this.injuryPenalty ?? {};
      const defences = this.defences;
      this.hp.max = this.official.hp + (this.hp.maxBonus ?? 0) + this.boost.hp + 10 * this.boost.toughness;
      this.mana.max = Math.max(0, this.official.mana + (this.mana.maxBonus ?? 0) + this.boost.power);
      this.hp.over = this.hp.value > this.hp.max;
      this.mana.over = this.mana.value > this.mana.max;
      this.ap.max = Math.max(0, this.official.ap + this.ap.bonus + (injury.ap ?? 0) + this.boost.ap);
      this.rp.max = Math.max(0, this.official.rp + this.rp.bonus + (injury.rp ?? 0) + this.boost.rp
        + (LYRIAN.actionEconomy[this.rank]?.rpFromAgility ? this.boost.agility : 0));
      // The stat block counts the creature's own stats; what lifts or lowers
      // them for a while comes on top.
      const lift = this.boost;
      this.guard = Math.min(lift.caps.guard ?? Infinity, Math.max(0, this.official.guard + defences.guardBonus + lift.guard + lift.toughness));
      this.blockGuard = Math.min(lift.caps.block ?? Infinity,
        Math.max(0, this.official.blockGuard + defences.blockBonus + lift.block + 2 * lift.toughness));
      const evasionShift = defences.evasionBonus + (injury.evasion ?? 0) + lift.evasion + lift.agility;
      this.evasion = this.official.evasion + evasionShift;
      this.dodgeEvasion = this.official.dodgeEvasion + evasionShift + lift.dodge;
      this.initiative.value = Math.max(0, this.official.initiative + this.initiative.bonus + lift.agility);
      this.movement.total = Math.max(0, (this.boost.speed || this.official.movement) + this.movement.bonus + (injury.speed ?? 0)
        + this.boost.movement);
      if (this.boost.half) this.movement.total = Math.floor(this.movement.total / 2);
      // The statblock replaces the Focus part; an effect's bonus and an
      // injury still apply.
      const printed = statblockAccuracy(this.official, this.stats.focus.total);
      if (printed) {
        const bonus = defences.accuracyBonus + (injury.accuracy ?? 0) + lift.accuracy + lift.focus;
        this.accuracy = { standard: printed.standard + bonus, precise: printed.precise + bonus };
      }
      this._finishPools(this.hp, this.mana);
    } else {
      const economy = LYRIAN.actionEconomy[this.rank] ?? LYRIAN.actionEconomy.grunt;
      const injury = this.injuryPenalty ?? {};
      this.ap.max = Math.max(0, economy.ap + this.ap.bonus + (injury.ap ?? 0) + this.boost.ap);
      const modRp = (this.equipment?.rp ?? 0) + (injury.rp ?? 0) + this.boost.rp;
      this.rp.max = Math.max(0, economy.rpFromAgility
        ? economy.rp + this.stats.agility.total + this.rp.bonus + modRp
        : economy.rp + this.rp.bonus + modRp);
    }
    this._capEconomy();
    this._finishPools(this.ap, this.rp);

    // Grunts die outright at 0 HP; heroics and bosses go down first.
    this.diesWhenDropped = this.rank === "grunt";
    this.isHeroic = this.rank !== "grunt";
  }
}
