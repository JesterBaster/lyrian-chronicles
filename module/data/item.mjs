import { requirementText } from "../rules/requirements.mjs";
import { LYRIAN } from "../config.mjs";
import { armorValues } from "../rules/armor.mjs";
import { MAX_ABILITY_ATTACKS } from "../rules/ability-attack.mjs";
import { flooredBonus, heavyDiceWithMods, installedModsOn, weaponModProfile } from "../rules/mod-effects.mjs";

const fields = foundry.data.fields;

function int(initial = 0, extra = {}) {
  return new fields.NumberField({ required: true, integer: true, initial, ...extra });
}

/* -------------------------------------------- */

export class LyrianItemBase extends foundry.abstract.TypeDataModel {
  static defineSchema() {
    return {
      // Zero identifies documents created before per-document version tracking.
      // LyrianItem._preCreate stamps new documents with the current revision.
      schemaVersion: int(0, { min: 0 }),
      description: new fields.HTMLField({ required: false, blank: true }),
      source: new fields.StringField({ blank: true, initial: "" }),
      sourceUrl: new fields.StringField({ blank: true, initial: "" }),
      sourceHash: new fields.StringField({ blank: true, initial: "" }),
      rulebookVersion: new fields.StringField({ blank: true, initial: "" }),
      stableId: new fields.StringField({ blank: true, initial: "" }),
      relationships: new fields.ObjectField({ required: true, nullable: false, initial: {} })
    };
  }
}

/* -------------------------------------------- */
/*  Rulebook keywords                            */
/* -------------------------------------------- */

export class LyrianKeyword extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.keyword = new fields.StringField({ blank: true, initial: "" });
    return schema;
  }
}

/* -------------------------------------------- */
/*  Weapons                                      */
/* -------------------------------------------- */

export class LyrianWeapon extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();

    schema.group = new fields.StringField({
      required: true,
      initial: "lightSword",
      choices: Object.keys(LYRIAN.weaponGroups)
    });

    schema.hands = new fields.StringField({
      required: true,
      initial: "one",
      choices: Object.keys(LYRIAN.weaponHands)
    });

    schema.damageType = new fields.StringField({
      required: true,
      initial: "physical",
      choices: Object.keys(LYRIAN.damageTypes)
    });

    schema.equipped = new fields.BooleanField({ initial: false });
    schema.proficient = new fields.BooleanField({ initial: true });
    schema.offHand = new fields.BooleanField({ initial: false });

    schema.accuracyBonus = int(0);
    schema.damageBonus = int(0);
    schema.critThreshold = int(20, { min: 2, max: 20 });
    schema.rangeOverride = int(0);
    schema.burden = int(1, { min: 0 });
    schema.value = int(0, { min: 0 });

    schema.enchantment = new fields.StringField({ blank: true, initial: "" });
    schema.poison = new fields.SchemaField({
      name: new fields.StringField({ blank: true, initial: "" }),
      hitsRemaining: int(0, { min: 0 })
    });

    return schema;
  }

  /* -------------------------------------------- */

  prepareDerivedData() {
    const group = LYRIAN.weaponGroups[this.group] ?? {};
    this.groupData = group;
    this.isRanged = !!group.ranged;
    this.isTwoHanded = this.hands === "two";
    this.isChanneling = !!group.channeling;
    this.isArtisan = !!group.artisan;
    this.isImprovised = this.group === "improvised";
    this.isUnarmed = this.group === "unarmed";

    this.propertyLabel = group.property ?? "";
  }

  /* -------------------------------------------- */

  // The four below are read when asked for, not prepared: whether a character
  // is proficient is worked out from their sheet, after their items are ready.

  /**
   * "Using a weapon in which you aren't proficient negates any weapon group
   * bonuses and you treat the weapon as an improvised weapon." Unarmed has a
   * rule of its own and is not one of these.
   */
  get isUntrained() {
    return this.proficient === false && !this.isUnarmed && !this.isImprovised;
  }

  /** Katana and similar groups widen the crit range. */
  get effectiveCrit() {
    const group = this.isUntrained ? {} : this.groupData ?? {};
    // A cleared box is saved as nothing, and must not crit on every roll.
    return Math.min(this.critThreshold || 20, group.critThreshold ?? 20);
  }

  /** Effective range. Group overrides beat the generic 60/120 default. */
  get range() {
    if (this.rangeOverride > 0) return this.rangeOverride;
    const group = this.groupData ?? {};
    if (this.isRanged) {
      const standard = LYRIAN.rangedDefaults[this.hands];
      const own = group.range?.[this.hands] ?? standard;
      return this.isUntrained ? Math.min(own, standard) : own;
    }
    return LYRIAN.meleeRange + (this.isUntrained ? 0 : group.rangeBonus ?? 0);
  }

  get threatenedRange() {
    if (this.isRanged) return 0;
    return LYRIAN.meleeRange + (this.isUntrained ? 0 : this.groupData?.rangeBonus ?? 0);
  }

  /**
   * What this weapon's installed Mods do to one attack. Read from the owning
   * actor at roll time, because Mods are separate items and "your other hand
   * is free" depends on what else is held.
   * @param {string} attackType
   * @param {object} [options]
   * @param {boolean} [options.basic]  A basic attack rather than an ability.
   */
  getModProfile(attackType, { basic = true } = {}) {
    const actor = this.parent?.actor ?? null;
    const items = actor?.items ?? [];
    const mods = installedModsOn(this.parent?.id, items);
    if (!mods.length) return weaponModProfile([], { attackType });
    const equipment = actor?.system?.equipment ?? {};
    const held = equipment.weapons ?? [];
    const otherHandFree = held.length === 1 && held[0]?.id === this.parent?.id
      && !this.isTwoHanded && !equipment.shield;
    return weaponModProfile(mods, { attackType, basic, ranged: this.isRanged, otherHandFree });
  }

  /**
   * The weapon's accuracy bonus for one attack, including its Mods.
   * @param {string} attackType
   * @param {object} [options]
   * @param {boolean} [options.basic]
   */
  getAccuracyBonus(attackType, { basic = true } = {}) {
    const mods = this.getModProfile(attackType, { basic });
    return flooredBonus(this.accuracyBonus, mods.accuracyFloor) + mods.accuracy;
  }

  /**
   * Build the damage formula for a given basic attack type.
   * @param {string} attackType   "light" | "heavy" | "precise"
   * @param {number} power        The attacker's Power total.
   * @param {object} [options]
   * @param {boolean} [options.basic]  A basic attack rather than an ability.
   * @returns {{formula: string, flat: number}}
   */
  getDamageFormula(attackType, power, { basic = true } = {}) {
    const profile = LYRIAN.attackTypes[attackType];
    if (!profile) return { formula: "0", flat: 0 };

    const mods = this.getModProfile(attackType, { basic });
    const damageBonus = flooredBonus(this.damageBonus, mods.damageFloor)
      // Something that adds to the wielder's damage for a while.
      + (Number(this.parent?.actor?.system?.boost?.damage) || 0);

    // Improvised weapons, and any the wielder isn't trained in, use a reduced
    // table.
    // Tavern Brawler's Improvised Weaponry: they "deal the same damage as
    // normal weapons would".
    const brawler = this.isImprovised && Array.from(this.parent?.actor?.items ?? [])
      .some((item) => item.system?.stableId === "key-ability--improvised-weaponry");
    if ((this.isImprovised || this.isUntrained) && !brawler) {
      const imp = LYRIAN.improvisedDamage[attackType];
      const flat = power * imp.powerMultiplier + damageBonus;
      return { formula: imp.formula, flat };
    }

    // Unarmed without proficiency is a flat 1.
    if (this.isUnarmed && !this.proficient) return { formula: "0", flat: 1 };

    let dice = profile.damage;
    if (attackType === "heavy" && this.isTwoHanded && !this.isRanged) {
      dice = profile.twoHandedMeleeDamage;
    }
    if (attackType === "heavy") dice = heavyDiceWithMods(dice, mods);

    const flat = power * profile.powerMultiplier + damageBonus;
    return { formula: dice, flat };
  }
}

/* -------------------------------------------- */
/*  Armour                                       */
/* -------------------------------------------- */

export class LyrianArmor extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();

    schema.category = new fields.StringField({
      required: true,
      initial: "light",
      choices: Object.keys(LYRIAN.armorCategories)
    });

    schema.equipped = new fields.BooleanField({ initial: false });
    schema.proficient = new fields.BooleanField({ initial: true });

    schema.guardBonus = int(0);
    schema.blockBonus = int(0);
    schema.burden = int(1, { min: 0 });
    schema.value = int(0, { min: 0 });
    schema.modification = new fields.StringField({ blank: true, initial: "" });

    return schema;
  }

  prepareDerivedData() {
    const values = armorValues(this);
    this.categoryData = values.category;
    this.isShield = values.isShield;
    this.guard = values.guard;
    this.blockValue = values.blockValue;
    this.evasionPenalty = values.evasion;
    this.initiativePenalty = values.initiative;
  }
}

/* -------------------------------------------- */
/*  Abilities                                    */
/* -------------------------------------------- */

/** "X AP" / "-1 AP" style cost lines, built once rather than per prepare. */
const VARIABLE_COST = Object.freeze(Object.fromEntries(
  ["AP", "RP", "Mana"].map((pool) => [pool, new RegExp(`(^|[\\s,])(?:X|-1) ${pool}\\b`)])
));

export class LyrianAbility extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();

    schema.apCost = int(1, { min: 0 });
    schema.rpCost = int(0, { min: 0 });
    schema.manaCost = int(0, { min: 0 });
    schema.upkeep = int(0, { min: 0 });

    schema.timing = new fields.StringField({
      required: true,
      initial: "action",
      choices: Object.keys(LYRIAN.abilityTiming)
    });

    // Unconstrained on purpose. Keywords listed in LYRIAN.abilityKeywords are
    // mechanically enforced; anything else is carried through and displayed as
    // a label. A real ability list uses far more keywords than this system
    // automates, and rejecting them would make importing content impossible.
    schema.keywords = new fields.SetField(
      new fields.StringField({ blank: true }),
      { required: false }
    );

    // Fields imported content may carry. Kept so a round trip is lossless.
    schema.rawKeywords = new fields.StringField({ blank: true, initial: "" });
    schema.rawCost = new fields.StringField({ blank: true, initial: "" });
    schema.otherCosts = new fields.StringField({ blank: true, initial: "" });
    schema.benefits = new fields.HTMLField({ required: false, blank: true });
    schema.isKeyAbility = new fields.BooleanField({ initial: false });
    schema.patchVersion = new fields.StringField({ blank: true, initial: "" });

    schema.range = new fields.StringField({ blank: true, initial: "" });
    schema.requirement = new fields.StringField({ blank: true, initial: "" });

    // Optional attack payload so an ability can roll like a weapon strike.
    schema.hasAttack = new fields.BooleanField({ initial: false });
    schema.attackType = new fields.StringField({
      required: true,
      initial: "light",
      choices: Object.keys(LYRIAN.attackTypes)
    });
    schema.damageFormula = new fields.StringField({ blank: true, initial: "" });
    schema.damageType = new fields.StringField({
      required: true,
      initial: "physical",
      choices: Object.keys(LYRIAN.damageTypes)
    });
    schema.usesWeapon = new fields.BooleanField({ initial: false });
    // How many times one use makes that attack. Every multi-attack ability in
    // the rulebook repeats a single attack type — Double Punch makes two
    // Lights, Burst Fire three, Maximum Firerate eight — so a count on the one
    // payload covers them, where a list of separate attacks would cover nothing
    // more. An unset value reads as 1, so existing abilities need no migration.
    schema.attackCount = int(1, { min: 1, max: MAX_ABILITY_ATTACKS });

    // Optional healing payload. Independent of the attack block, because a
    // drain ability both deals damage and restores health from one activation.
    schema.hasHealing = new fields.BooleanField({ initial: false });
    schema.healingFormula = new fields.StringField({ blank: true, initial: "" });

    // Roll what the rulebook says this ability does (rules/ability-effects.mjs).
    // Off for a copy whose text was changed at the table.
    schema.automate = new fields.BooleanField({ initial: true });

    // Ability tracking.
    schema.classSource = new fields.StringField({ blank: true, initial: "" });
    schema.classStep = int(0, { min: 0, max: 8 });
    schema.usedThisRound = new fields.BooleanField({ initial: false });

    return schema;
  }

  prepareDerivedData() {
    this.isRapid = this.keywords?.has("rapid") ?? false;
    // "Only 1 ability with this keyword or with the Secret Art keyword per
    // encounter" (Esoteric Art): the two share one allowance. The build keeps
    // it as a plain label, so it is read from the printed keywords.
    const esotericArt = /\besoteric art\b/i.test(this.rawKeywords ?? "")
      || Array.from(this.keywords ?? []).some((key) => /^esoteric ?art$/i.test(key));
    this.isSecretArt = (this.keywords?.has("secretArt") ?? false) || this.timing === "secretArt" || esotericArt;
    // "This ability counts as your dual wield attack for the turn."
    this.isDualWield = this.keywords?.has("dualWield") ?? false;
    this.isReaction = this.timing === "reaction" || (this.rpCost > 0 && this.apCost === 0);
    // A variable cost ("spend up to 4 AP") is stored as 0, since only the
    // player knows the X, and the original cost line keeps the X. Read from
    // that, a variable pool reads "X AP" rather than vanishing as if free.
    // Copies taken from compendiums built before 0.6.50 still read "-1 AP".
    const printed = this.rawCost || String(this.description ?? "").replace(/<[^>]*>|&nbsp;/g, " ").replace(/\s+/g, " ")
      .split(/ KEYWORDS /).slice(1).join(" ").replace(/\bX MP\b/g, "X Mana");
    const variable = (pool) => VARIABLE_COST[pool].test(printed);
    const label = (amount, pool) => {
      if (amount) return `${amount} ${pool}`;
      return variable(pool) ? `X ${pool}` : null;
    };
    this.variableCosts = [["ap", "AP", this.apCost], ["rp", "RP", this.rpCost], ["mana", "Mana", this.manaCost]]
      .filter(([, pool, amount]) => !amount && variable(pool)).map(([key]) => key);
    this.requirementLabel = requirementText(this.requirement);
    this.costLabel = [label(this.apCost, "AP"), label(this.rpCost, "RP"), label(this.manaCost, "Mana")]
      .filter(Boolean)
      .join(", ") || "—";
  }
}

/* -------------------------------------------- */
/*  Classes                                      */
/* -------------------------------------------- */

export class LyrianClass extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();

    schema.tier = int(1, { min: 1, max: 5 });
    schema.difficulty = int(0, { min: 0 });
    schema.role1 = new fields.StringField({ blank: true, initial: "" });
    schema.role2 = new fields.StringField({ blank: true, initial: "" });
    schema.guide = new fields.HTMLField({ required: false, blank: true });
    schema.skills = new fields.StringField({ blank: true, initial: "" });
    schema.heart = new fields.StringField({ blank: true, initial: "" });
    schema.soul = new fields.StringField({ blank: true, initial: "" });
    // Class progression is level 1 through 8. The key ability is granted at
    // level 1; class abilities arrive at 2, 4, 6, and 8.
    schema.abilitiesUnlocked = int(1, { min: 1, max: 8 });
    schema.keyAbilities = new fields.StringField({ blank: true, initial: "" });
    schema.requirements = new fields.StringField({ blank: true, initial: "" });
    // EXP in this class the character never paid: a class their race starts
    // with, or an ability they already knew, which the rulebook refunds.
    schema.freeExp = int(0, { min: 0 });
    // Skills and stats picked at levels 3, 5 and 7. See rules/class-passives.mjs.
    schema.choices = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    schema.artisan = new fields.BooleanField({ initial: false });
    schema.gathering = new fields.BooleanField({ initial: false });

    return schema;
  }

  prepareDerivedData() {
    const p = LYRIAN.progression;
    this.unlockCost = this.tier * p.classCostPerTier;
    this.mastered = this.abilitiesUnlocked >= p.maxClassLevel;
    // Level 1 is included in the unlock cost; levels 2–8 are purchases.
    this.expInvested = Math.max(0,
      this.unlockCost + (this.abilitiesUnlocked - 1) * p.abilityCost - (this.freeExp ?? 0));
    this.nextAbilityCost = this.mastered ? 0 : p.abilityCost;
  }
}

/* -------------------------------------------- */
/*  Breakthroughs                                */
/* -------------------------------------------- */

export class LyrianBreakthrough extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.expCost = int(100, { min: 0 });
    schema.rawCost = new fields.StringField({ blank: true, initial: "" });
    schema.level = int(1, { min: 1 });
    schema.requirements = new fields.StringField({ blank: true, initial: "" });
    schema.repeatable = new fields.BooleanField({ initial: false });
    // What the player picked for this copy: a stat, a skill, an element.
    // See module/rules/breakthrough-effects.mjs.
    schema.choices = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    return schema;
  }
}

/* -------------------------------------------- */
/*  Races                                        */
/* -------------------------------------------- */

export class LyrianRace extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.raceKind = new fields.StringField({
      required: true,
      initial: "primary",
      choices: ["primary", "ancestry"]
    });
    schema.primaryRace = new fields.StringField({ blank: true, initial: "" });
    schema.subrace = new fields.StringField({ blank: true, initial: "" });
    schema.clan = new fields.StringField({ blank: true, initial: "" });
    schema.attributes = new fields.StringField({ blank: true, initial: "" });
    schema.ambition = new fields.StringField({ blank: true, initial: "" });
    schema.ambitionExp = int(0, { min: 0 });
    schema.attributeBonuses = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    schema.selectedMainStat = new fields.StringField({ blank: true, initial: "" });
    schema.selectedSubStat = new fields.StringField({ blank: true, initial: "" });
    schema.selectedVariant = new fields.StringField({ blank: true, initial: "" });
    // A Demon's clan perk, a Ryujin's element. See rules/race-choices.mjs.
    schema.choices = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    schema.variants = new fields.ArrayField(new fields.ObjectField(), { required: false, initial: [] });
    schema.grantedProficiencies = new fields.StringField({ blank: true, initial: "" });
    schema.grantedSkills = new fields.StringField({ blank: true, initial: "" });
    schema.skillGrant = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    schema.selectedSkillBonuses = new fields.ObjectField({ required: true, nullable: false, initial: {} });
    schema.size = new fields.StringField({
      required: true,
      initial: "medium",
      choices: Object.keys(LYRIAN.creatureSizes)
    });
    schema.speed = int(LYRIAN.baseSpeed);
    return schema;
  }
}

/* -------------------------------------------- */
/*  Official equipment reference                */
/* -------------------------------------------- */

export class LyrianEquipment extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.category = new fields.StringField({ blank: true, initial: "" });
    schema.subType = new fields.StringField({ blank: true, initial: "" });
    schema.cost = new fields.StringField({ blank: true, initial: "" });
    schema.burden = new fields.StringField({ blank: true, initial: "" });
    schema.activationCost = new fields.StringField({ blank: true, initial: "" });
    schema.shellSize = new fields.StringField({ blank: true, initial: "" });
    schema.fuelUsage = new fields.StringField({ blank: true, initial: "" });
    schema.craftingPoints = int(0, { min: 0 });
    schema.craftingType = new fields.StringField({ blank: true, initial: "" });
    schema.unitCost = new fields.StringField({ blank: true, initial: "" });
    schema.modSlot = new fields.StringField({ blank: true, initial: "" });
    schema.polarityType = new fields.StringField({ blank: true, initial: "" });
    schema.polarityUnits = int(0, { min: 0 });
    schema.targetType = new fields.StringField({ blank: true, initial: "" });
    schema.compatibleTargets = new fields.ArrayField(
      new fields.StringField({ blank: false }),
      { required: false, initial: [] }
    );
    schema.rarity = new fields.StringField({ blank: true, initial: "" });
    schema.multiplier = new fields.StringField({ blank: true, initial: "" });
    schema.growingTime = int(0, { min: 0 });
    schema.difficulty = int(0, { min: 0 });
    schema.quantity = int(1, { min: 0 });
    schema.equipped = new fields.BooleanField({ initial: false });
    return schema;
  }
}

/* -------------------------------------------- */
/*  Monster abilities and actions                */
/* -------------------------------------------- */

export class LyrianMonsterAbility extends LyrianAbility {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.kind = new fields.StringField({
      required: true,
      initial: "passive",
      choices: ["passive", "active-action"]
    });
    return schema;
  }
}

/* -------------------------------------------- */
/*  Gear, consumables, materials                 */
/* -------------------------------------------- */

export class LyrianGear extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.quantity = int(1, { min: 0 });
    schema.burden = int(0, { min: 0 });
    schema.value = int(0, { min: 0 });
    schema.combatItem = new fields.BooleanField({ initial: true });
    schema.isKit = new fields.BooleanField({ initial: false });
    // Rulebook 0.13.3: a kit picked up on an adventure can be stored for 0
    // Burden, but cannot be used for the rest of that adventure.
    schema.stored = new fields.BooleanField({ initial: false });
    // How many of this stack sit in an alchemy rig or fuel cartridge pack.
    // See rules/carriers.mjs.
    schema.inCarrier = int(0, { min: 0 });
    schema.materialType = new fields.StringField({ blank: true, initial: "" });
    schema.units = int(0, { min: 0 });
    return schema;
  }

  prepareDerivedData() {
    // Kits always count as burden even though they are non-combat items,
    // unless stored for the adventure.
    this.countsAsBurden = this.isKit ? !this.stored : this.combatItem;
    this.totalBurden = this.countsAsBurden ? this.burden * this.quantity : 0;
  }
}

/* -------------------------------------------- */
/*  Injuries                                     */
/* -------------------------------------------- */

export class LyrianInjury extends LyrianItemBase {
  static defineSchema() {
    const schema = super.defineSchema();
    schema.injuryKey = new fields.StringField({ blank: true, initial: "" });
    schema.rolled = int(0, { min: 0, max: 10 });
    schema.fromDowned = new fields.BooleanField({ initial: true });
    schema.suppressed = new fields.BooleanField({ initial: false });
    return schema;
  }
}
