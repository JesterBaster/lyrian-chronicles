/**
 * What an installed Mod does to the numbers.
 *
 * The Mods pack carries every Mod's effect as text. Most effects need a
 * judgement call (a target, a time of day, whether you moved), but some are
 * always on and purely numeric: +8 Block, -3 max mana, 6d6 on a Heavy. Those
 * are listed here and applied while the Mod is installed on armour that is
 * worn or a weapon that is held. Everything else stays as text, and the attack
 * and defence cards repeat it so the table does not forget it.
 *
 * Each entry is keyed by the Mod's slug: its stable id without the pack
 * prefix or hash ("mods--item-specific--flat-pommel--9b34f438f6e5" reads
 * "flat-pommel"), or, for a hand-made copy without one, its slugged name.
 *
 * Channels:
 *   armor    changes the host armour's own contribution
 *              noGuard / noBlock            the armour gives no Guard / Block
 *              noEvasionPenalty / noInitiativePenalty
 *              evasionRelief / initiativeRelief  shrink the penalty by n
 *   actor    added to the wearer while the host is worn or held:
 *              guard, block, evasion, dodge, initiative, mana, rp, speed
 *   carried  added while the host is owned at all ("in your burden"):
 *              burden, rp
 *   weapon   attacks made with the host weapon:
 *              accuracy                      flat accuracy
 *              accuracyFloor / damageFloor  "+1/+1, doesn't stack with
 *                                            material bonuses": the higher wins
 *              heavyDice                    Heavy damage uses at least nd6
 *              extraHeavyDice               Heavy damage gains n more dice
 *              attackTypes                  only these attack types
 *              basicOnly                    only basic attacks, not abilities
 *              meleeOnly                    only melee attacks
 *   when     a condition the system can see: "noShield", "outOfRp",
 *            "otherHandFree"
 *   partial  part of the text is still manual, so the cards keep reminding
 */

const SYSTEM_ID = "lyrian-chronicles";

const FRAME = { initiativeRelief: 1, evasionRelief: 2 };

export const MOD_EFFECTS = Object.freeze({
  // Universal armour: Frame slot.
  "barrier": { armor: { noGuard: true, initiativeRelief: 2, evasionRelief: 4 } },
  "protective-coating": { armor: { noBlock: true, ...FRAME } },
  "manaweave": { armor: { ...FRAME }, actor: { mana: -3 } },
  "fire-armor": { armor: { ...FRAME }, partial: true },
  "ice-armor": { armor: { ...FRAME }, partial: true },
  "lightning-armor": { armor: { ...FRAME }, partial: true },
  "condensation-layer": { armor: { ...FRAME }, partial: true },

  // Universal armour: plates.
  "fog-plates": { actor: { dodge: 4 } },
  "rock-plates": { actor: { block: 8 } },

  // Item-specific armour.
  "agile-weave": {
    armor: { noGuard: true, noBlock: true, noEvasionPenalty: true, noInitiativePenalty: true },
    // "+1 evasion (but no additional dodge)".
    actor: { evasion: 1, dodge: -1 }
  },
  "berserker-armor": { armor: { noEvasionPenalty: true }, actor: { rp: -2 } },
  "berserker-armor-ii": { armor: { noEvasionPenalty: true }, actor: { rp: -3 } },
  "fortress": { armor: { ...FRAME }, actor: { speed: -5 } },
  "chain-links": { actor: { block: 4 } },
  "mage-robes": { actor: { mana: 1, guard: -1, block: -2 } },
  "quick-channel-layer": { actor: { mana: 1 } },
  "cloud-robes": { actor: { speed: 5 } },
  // "The burden of this shield is increased by 1, but it now counts as Low cover"
  "tower-shield": { carried: { burden: 1 }, partial: true },
  "versatile": { carried: { burden: 1 }, partial: true },
  "lightweight": { carried: { burden: -1 } },
  // "Increases the Burden to 2": from the Photon Shield's 1.
  "photon-greatshield": { carried: { burden: 1 }, partial: true },
  "reinforced-clothing": { carried: { burden: 1 }, partial: true },

  // Weapons: defences while wielded.
  "lange-messer": { actor: { guard: 1 }, carried: { burden: 1 } },
  "winged-lugs": { actor: { guard: 1, block: 2, evasion: -1 } },
  "brown-gauntlets": { actor: { block: 4 }, when: "noShield" },
  "extended-quillons": { actor: { guard: 1 }, when: "outOfRp" },
  "fullpike": { carried: { rp: -1 }, partial: true },

  // Weapons: attacks.
  "unreasonable-mass": { weapon: { accuracy: -1, extraHeavyDice: 1 } },
  "heavy-punches": { weapon: { heavyDice: 5 } },
  "flat-pommel": { weapon: { heavyDice: 5, meleeOnly: true }, when: "otherHandFree" },
  "hollow-point-boat-tail-rounds": {
    weapon: { accuracy: 1, attackTypes: ["heavy", "precise"], basicOnly: true }
  },
  "dedicated-focus": { weapon: { accuracy: 1 }, partial: true },
  "optimized-explosion": { weapon: { accuracy: 1 } },
  "beneri-special": { weapon: { accuracyFloor: 1, damageFloor: 1 }, partial: true },
  "double-action": { weapon: { accuracy: -3 }, partial: true }
});

/**
 * Mods worth repeating on a defence even though they sit on a weapon, or
 * worth repeating on an attack even though they sit on armour.
 */
const REMIND_ON_DEFENCE = new Set(["parrying-dagger", "shield-formation", "sori-curve"]);
const REMIND_ON_ATTACK = new Set(["anti-terror-field", "red-gauntlets"]);

/** Armour text that can matter when you are attacked. */
const DEFENCE_TEXT = /\b(?:damage|guard|block|evasion|dodge|attack|accuracy|grappl\w*|soaked)\b/i;

/* -------------------------------------------- */

function slugify(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

/** The installed-mod flag of an owned item, if it is an installed Mod. */
export function installedModFlagOf(item) {
  return item?.flags?.[SYSTEM_ID]?.installedMod
    ?? item?.getFlag?.(SYSTEM_ID, "installedMod")
    ?? null;
}

/** The key a Mod's effect is listed under. */
export function modEffectKey(mod) {
  const stableId = mod?.system?.stableId || installedModFlagOf(mod)?.stableId || "";
  const match = /^mods--[a-z0-9-]+?-(?:mods|specific)--([a-z0-9-]+?)(?:--[0-9a-f]{12})?$/.exec(stableId);
  if (match) return match[1];
  // A copy made by hand: "Flat Pommel — Saboteur Thread Daggers" is still Flat Pommel.
  return slugify(String(mod?.name ?? "").split(/\s+[—–]\s+/)[0]);
}

/** The listed effect of a Mod, or null when it is text only. */
export function modEffectFor(mod) {
  return MOD_EFFECTS[modEffectKey(mod)] ?? null;
}

/** True when every part of the Mod's text is handled by the system. */
export function modFullyAutomated(mod) {
  const effect = modEffectFor(mod);
  return Boolean(effect && !effect.partial);
}

/** Every installed Mod on one host, in inventory order. */
export function installedModsOn(hostId, items = []) {
  if (!hostId) return [];
  return Array.from(items).filter((item) => installedModFlagOf(item)?.targetItemId === hostId);
}

/** A Mod's effect text, without markup or the "Effect" heading. */
export function modEffectText(mod) {
  return String(mod?.system?.description ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, "\"")
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^Effect:?\s*/i, "");
}

/* -------------------------------------------- */
/*  Armour                                       */
/* -------------------------------------------- */

/** A penalty (zero or negative) shrunk by `relief`, never past zero. */
function relieve(penalty, relief) {
  if (!relief || penalty >= 0) return penalty;
  return Math.min(0, penalty + relief);
}

/**
 * Apply the armour channel of every Mod installed on one armour to its
 * category values. Proficiency is applied afterwards by the caller, so a Mod
 * that removes the armour's penalty does not also erase a non-proficient one.
 *
 * @param {{guard, blockValue, evasion, initiative}} values
 * @param {object[]} mods  The Mods installed on this armour.
 */
export function applyArmorMods(values, mods = []) {
  const out = { ...values };
  for (const mod of mods) {
    const armor = modEffectFor(mod)?.armor;
    if (!armor) continue;
    if (armor.noGuard) out.guard = 0;
    if (armor.noBlock) out.blockValue = 0;
    if (armor.noEvasionPenalty) out.evasion = Math.max(0, out.evasion);
    if (armor.noInitiativePenalty) out.initiative = Math.max(0, out.initiative);
    out.evasion = relieve(out.evasion, armor.evasionRelief);
    out.initiative = relieve(out.initiative, armor.initiativeRelief);
  }
  return out;
}

/* -------------------------------------------- */
/*  Wearer                                       */
/* -------------------------------------------- */

const ACTOR_CHANNELS = ["guard", "block", "evasion", "dodge", "initiative", "mana", "rp", "speed"];

function conditionMet(when, state) {
  if (!when) return true;
  if (when === "noShield") return !state.shieldEquipped;
  if (when === "outOfRp") return state.outOfRp === true;
  if (when === "otherHandFree") return true; // decided per attack
  return false;
}

/**
 * Totals every always-on Mod adds to the wearer.
 *
 * @param {object} options
 * @param {object[]} options.items            The actor's items.
 * @param {Set<string>} options.activeHostIds Worn armour and held weapons.
 * @param {boolean} [options.shieldEquipped]
 * @param {boolean} [options.outOfRp]
 * @returns {{totals: object, applied: {mod: object, effect: object}[]}}
 */
export function wearerModTotals({ items = [], activeHostIds = new Set(), shieldEquipped = false, outOfRp = false } = {}) {
  const totals = Object.fromEntries([...ACTOR_CHANNELS, "burden"].map((key) => [key, 0]));
  const applied = [];
  const ownedIds = new Set(Array.from(items).map((item) => item.id));
  const state = { shieldEquipped, outOfRp };

  for (const mod of items) {
    const hostId = installedModFlagOf(mod)?.targetItemId;
    if (!hostId || !ownedIds.has(hostId)) continue;
    const effect = modEffectFor(mod);
    if (!effect) continue;

    let used = false;
    for (const [key, value] of Object.entries(effect.carried ?? {})) {
      totals[key] += value;
      used = true;
    }
    const active = activeHostIds.has(hostId);
    if (active && conditionMet(effect.when, state)) {
      for (const [key, value] of Object.entries(effect.actor ?? {})) {
        totals[key] += value;
        used = true;
      }
    }
    if (active && (effect.armor || effect.weapon)) used = true;
    if (used) applied.push({ mod, effect });
  }
  return { totals, applied };
}

/* -------------------------------------------- */
/*  Attacks                                      */
/* -------------------------------------------- */

/**
 * What the Mods on one weapon do to one attack.
 *
 * @param {object[]} mods  The Mods installed on the weapon.
 * @param {object} options
 * @param {string} options.attackType   light | heavy | precise
 * @param {boolean} [options.basic]     A basic attack, not an ability riding the weapon.
 * @param {boolean} [options.ranged]
 * @param {boolean} [options.otherHandFree]
 */
export function weaponModProfile(mods = [], { attackType, basic = true, ranged = false, otherHandFree = false } = {}) {
  const profile = { accuracy: 0, accuracyFloor: null, damageFloor: null, heavyDice: 0, extraHeavyDice: 0 };
  for (const mod of mods) {
    const effect = modEffectFor(mod);
    const weapon = effect?.weapon;
    if (!weapon) continue;
    if (effect.when === "otherHandFree" && !otherHandFree) continue;
    if (weapon.attackTypes && !weapon.attackTypes.includes(attackType)) continue;
    if (weapon.basicOnly && !basic) continue;
    if (weapon.meleeOnly && ranged) continue;
    profile.accuracy += weapon.accuracy ?? 0;
    if (weapon.accuracyFloor != null) profile.accuracyFloor = Math.max(profile.accuracyFloor ?? -Infinity, weapon.accuracyFloor);
    if (weapon.damageFloor != null) profile.damageFloor = Math.max(profile.damageFloor ?? -Infinity, weapon.damageFloor);
    profile.heavyDice = Math.max(profile.heavyDice, weapon.heavyDice ?? 0);
    profile.extraHeavyDice += weapon.extraHeavyDice ?? 0;
  }
  return profile;
}

/** The weapon's own bonus with a "doesn't stack" floor applied. */
export function flooredBonus(own, floor) {
  const value = Number(own) || 0;
  return floor == null ? value : Math.max(value, floor);
}

/**
 * Heavy damage dice after Mods. Only plain "Nd6" Heavy dice change; any
 * other formula is returned as it was.
 */
export function heavyDiceWithMods(dice, profile = {}) {
  const match = /^(\d+)d6$/.exec(String(dice ?? ""));
  if (!match) return dice;
  let count = Math.max(Number(match[1]), profile.heavyDice ?? 0);
  count += profile.extraHeavyDice ?? 0;
  return `${count}d6`;
}

/* -------------------------------------------- */
/*  Reminders                                    */
/* -------------------------------------------- */

/**
 * The Mod text a card should repeat: every Mod whose effect is not fully
 * handled by the system.
 *
 * @param {object[]} items
 * @param {object} options
 * @param {"attack"|"defence"} options.context
 * @param {object|null} [options.weapon]       The attacking weapon.
 * @param {Set<string>} [options.activeArmorIds]
 * @param {Set<string>} [options.heldWeaponIds]
 * @returns {{name: string, text: string}[]}
 */
export function modReminders(items = [], { context, weapon = null, activeArmorIds = new Set(), heldWeaponIds = new Set() } = {}) {
  const out = [];
  for (const mod of items) {
    const hostId = installedModFlagOf(mod)?.targetItemId;
    if (!hostId || modFullyAutomated(mod)) continue;
    const key = modEffectKey(mod);
    const text = modEffectText(mod);
    if (!text) continue;

    let show = false;
    if (context === "attack") {
      show = (weapon && hostId === weapon.id) || (activeArmorIds.has(hostId) && REMIND_ON_ATTACK.has(key));
    } else if (context === "defence") {
      show = (activeArmorIds.has(hostId) && DEFENCE_TEXT.test(text))
        || (heldWeaponIds.has(hostId) && REMIND_ON_DEFENCE.has(key));
    }
    if (show) out.push({ name: String(mod.name ?? "").split(/\s+[—–]\s+/)[0], text });
  }
  return out;
}

/* -------------------------------------------- */
/*  Display                                      */
/* -------------------------------------------- */

const CHANNEL_LABELS = {
  guard: "LYRIAN.Defence.Guard",
  block: "LYRIAN.Defence.Block",
  evasion: "LYRIAN.Defence.Evasion",
  dodge: "LYRIAN.Defence.Dodge",
  initiative: "LYRIAN.Defence.Initiative",
  mana: "LYRIAN.ModEffect.MaxMana",
  rp: "LYRIAN.ModEffect.MaxRP",
  speed: "LYRIAN.Defence.Speed",
  burden: "LYRIAN.UI.Burden",
  accuracy: "LYRIAN.UI.Accuracy"
};

const signed = (value) => (value > 0 ? `+${value}` : `${value}`);

/**
 * A short, localised line for what the system applies for one Mod, such as
 * "+8 Block" or "Heavy 5d6, Accuracy -1".
 */
export function modEffectSummary(mod, localize = (key) => key) {
  const effect = modEffectFor(mod);
  if (!effect) return "";
  const parts = [];
  const armor = effect.armor ?? {};
  if (armor.noGuard) parts.push(localize("LYRIAN.ModEffect.NoArmorGuard"));
  if (armor.noBlock) parts.push(localize("LYRIAN.ModEffect.NoArmorBlock"));
  if (armor.noEvasionPenalty && armor.noInitiativePenalty) parts.push(localize("LYRIAN.ModEffect.NoArmorPenalty"));
  else if (armor.noEvasionPenalty) parts.push(localize("LYRIAN.ModEffect.NoEvasionPenalty"));
  if (armor.initiativeRelief || armor.evasionRelief) {
    parts.push(localize("LYRIAN.ModEffect.PenaltyRelief")
      .replace("{initiative}", armor.initiativeRelief ?? 0)
      .replace("{evasion}", armor.evasionRelief ?? 0));
  }
  for (const [key, value] of Object.entries({ ...effect.actor, ...effect.carried })) {
    parts.push(`${signed(value)} ${localize(CHANNEL_LABELS[key])}`);
  }
  const weapon = effect.weapon ?? {};
  if (weapon.heavyDice) parts.push(localize("LYRIAN.ModEffect.HeavyDice").replace("{dice}", `${weapon.heavyDice}d6`));
  if (weapon.extraHeavyDice) parts.push(localize("LYRIAN.ModEffect.ExtraHeavyDice").replace("{count}", weapon.extraHeavyDice));
  if (weapon.accuracy) parts.push(`${signed(weapon.accuracy)} ${localize(CHANNEL_LABELS.accuracy)}`);
  if (weapon.accuracyFloor != null) parts.push(localize("LYRIAN.ModEffect.Floor").replace("{value}", signed(weapon.accuracyFloor)));
  if (effect.when) parts.push(localize(`LYRIAN.ModEffect.When.${effect.when}`));
  return parts.join(", ");
}
