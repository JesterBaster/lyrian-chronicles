/**
 * What using up a consumable does, by its rulebook ID.
 *
 * Everything a number can settle happens by itself; `note` says there is more
 * in the text for the table to apply. Read by the actor (what the drinker gets)
 * and by the card a thrown flask posts (what a target gets).
 *
 * On the drinker:
 *   heal, trueDamage, trueDamagePerToughness, mana, rp, loseHp, tempHp
 *   lasting   a boost that stays for a while (see BOOST_KEYS)
 *   once      a second one has no effect while the first lasts
 * On each target: `throw`
 *   damage, type, fullPierce, condition, lasting, ifDamaged, later
 * On the weapon in hand: `poison` { hits, rounds }
 */
export const BOOST_KEYS = Object.freeze([
  "power", "focus", "agility", "toughness", "movement", "speed", "hp", "rp", "guard", "evasion", "accuracy"
]);

const ELIXIR = 11;
const elixir = (lasting, more = {}) => ({ trueDamage: ELIXIR, lasting: { until: "encounter", ...lasting }, ...more });
const marker = (more = {}) => elixir({}, { note: true, ...more });

export const CONSUMABLE_EFFECTS = Object.freeze({
  "healing-potion": { heal: 15 },
  "greater-healing-potion": { heal: 30 },
  "xl-healing-potion": { heal: 45 },
  // "15 temporary hit points that last until the start of your next turn"
  "shielding-potion": { tempHp: 15, lasting: { until: "turnStart", stack: "shielding" } },
  "greater-shielding-potion": { tempHp: 30, lasting: { until: "turnStart", stack: "shielding" } },
  // "increased by 20ft until the end of your turn"
  "speed-potion": { lasting: { until: "turnEnd", stack: "speed-potion", movement: 20 } },
  "greater-speed-potion": { lasting: { until: "turnEnd", stack: "speed-potion", movement: 50 } },
  "bull-potion": { mana: 2, note: true },

  "cat-elixir": elixir({ agility: 1 }),
  "reaper-elixir": elixir({ power: 1 }),
  "tunnel-elixir": elixir({ focus: 1 }),
  "turtle-elixir": elixir({ toughness: 1 }),
  "rabbit-elixir": elixir({ movement: 10 }),
  // "Your movement speed becomes 50ft and you gain Line Movement"
  "horse-elixir": elixir({ speed: 50 }, { note: true }),
  // "You immediately gain 1 RP and your maximum RP increases by 1"
  "bear-elixir": elixir({ rp: 1 }, { rp: 1, once: true }),
  // "reduces your current and maximum HP by 15 until the end of your next rest.
  // If you lost max HP from drinking this, you immediately gain 3 mana"
  "blood-elixir": { loseHp: 15, mana: 3, once: true, lasting: { until: "rest", hp: -15 } },
  // "true damage equal to your Toughness x 5 ... regain HP equal to your
  // Toughness at the start of your turn"; not if that damage downs you.
  "axolotl-elixir": { trueDamagePerToughness: 5, lasting: { until: "encounter", regen: true }, endsIfDowned: true },

  "elemental-resistance-elixir": marker(),
  "elemental-immunity-elixir": marker(),
  "immunity-elixir": marker(),
  "wolverine-elixir": marker(),
  "souleater-elixir": marker(),
  // "10 rounds", which nothing here counts.
  "falcon-elixir": { trueDamage: ELIXIR, lasting: { until: "manual" }, note: true },
  "shark-elixir": { trueDamage: ELIXIR, lasting: { until: "manual" }, note: true },
  "diamondize-potion": { lasting: { until: "manual" }, note: true },
  "lesser-diamondize-potion": { lasting: { until: "turnStart" }, note: true },
  "eagle-potion": { lasting: { until: "encounter" }, note: true },
  "ghost-elixir": { lasting: { until: "manual" }, note: true },
  "mimic-potion": { lasting: { until: "manual" }, note: true },
  "parrot-elixir": { lasting: { until: "manual" }, note: true },
  "suppression-potion": { lasting: { until: "manual" }, note: true },
  "demonblood-potion": { lasting: { until: "encounter" }, note: true },

  // Flasks. "On damage ... if the damage is reduced to 0, the effect is negated."
  "grapeshot-flask": { throw: { damage: 5, type: "physical", fullPierce: true } },
  "corrosive-flask": { throw: { damage: 1, type: "physical", lasting: { until: "manual", guard: -3 } } },
  "inky-oil-flask": { throw: { damage: 1, type: "physical", ifDamaged: true, lasting: { until: "manual", accuracy: -2 } } },
  "sticky-glue-flask": { throw: { damage: 1, type: "physical", ifDamaged: true, lasting: { until: "manual", evasion: -3 } } },
  "flame-oil-flask": { throw: { damage: 20, type: "fire", fullPierce: true, later: true } },
  "netting-flask": { throw: { condition: "rooted" } },
  "ice-flask": { throw: { condition: "slowed" } },
  "flashbang-flask": { throw: { condition: "dazed" } },
  "water-balloon": { throw: { condition: "soaked" } },
  "web-flask": { throw: { condition: "rooted", later: true } },
  "breaching-flask": { throw: { condition: "prone" }, note: true },

  // Poisons go on the weapon in hand.
  "isona-poison": { poison: { hits: 0, rounds: 12 } },
  "mage-s-blood": { poison: { hits: 1, rounds: 6 } },
  "marlone-jelly-poison": { poison: { hits: 1, rounds: 6 } },
  "stone-serpent-s-kiss": { poison: { hits: 1, rounds: 6 } },
  "weak-spider-poison": { poison: { hits: 2, rounds: 6 } },
  "weak-wyvern-poison": { poison: { hits: 1, rounds: 6 } }
});

const SYSTEM_ID = "lyrian-chronicles";

function slug(value) {
  return String(value ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** The key an owned or compendium consumable is listed under. */
export function consumableKey(item) {
  const official = item?.getFlag?.(SYSTEM_ID, "officialEquipment") ?? item?.flags?.[SYSTEM_ID]?.officialEquipment;
  const stable = String(item?.system?.stableId ?? "").replace(/^item--/, "");
  // Renamed or not: the ID first, then the name it had in the rulebook.
  return [stable, slug(official?.sourceName), slug(item?.name)].find((key) => Object.hasOwn(CONSUMABLE_EFFECTS, key)) ?? "";
}

/** What it does, or null when the text is all there is. */
export function consumableEffect(item) {
  return CONSUMABLE_EFFECTS[consumableKey(item)] ?? null;
}

/**
 * Boosts as one set of numbers. "Any effects with the same name do not stack,
 * only apply the highest value. Effects with a different number are still
 * considered the same effect."
 */
export function boostTotals(boosts = []) {
  const groups = new Map();
  for (const boost of boosts ?? []) {
    const stack = boost?.stack || boost?.key || boost?.name || "";
    const best = groups.get(stack) ?? {};
    for (const key of BOOST_KEYS) {
      const value = Number(boost?.changes?.[key]) || 0;
      if (value && Math.abs(value) > Math.abs(best[key] ?? 0)) best[key] = value;
    }
    groups.set(stack, best);
  }
  const out = Object.fromEntries(BOOST_KEYS.map((key) => [key, 0]));
  for (const group of groups.values()) {
    for (const [key, value] of Object.entries(group)) out[key] = key === "speed" ? Math.max(out.speed, value) : out[key] + value;
  }
  return out;
}

/** One saved boost, from an effect's `lasting`. */
export function boostRecord({ key, name, img = "", lasting, extra = {} }) {
  const { until, stack = key, regen = false, ...changes } = lasting;
  return { key, name, img, until, stack, regen, changes, ...extra };
}

/** The boosts after adding one: the same one again starts over. */
export function withBoost(boosts = [], boost) {
  return [...Array.from(boosts ?? []).filter((entry) => entry.key !== boost.key), boost];
}

/**
 * Split boosts at a moment that ends some of them.
 * @param {"turnStart"|"turnEnd"|"encounter"|"rest"|"mortalWound"} moment
 *   An encounter ending ends the shorter ones too; a rest ends everything
 *   timed, and a mortal wound everything there is.
 */
export function endBoosts(boosts = [], moment = "") {
  const ends = {
    turnStart: ["turnStart", "turnEnd"], turnEnd: ["turnEnd"],
    encounter: ["turnStart", "turnEnd", "encounter"], rest: ["turnStart", "turnEnd", "encounter", "rest"],
    mortalWound: ["turnStart", "turnEnd", "encounter", "rest", "manual"]
  }[moment] ?? [];
  const list = Array.from(boosts ?? []);
  return { kept: list.filter((entry) => !ends.includes(entry.until)), ended: list.filter((entry) => ends.includes(entry.until)) };
}
