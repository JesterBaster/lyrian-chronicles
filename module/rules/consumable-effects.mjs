import { CONDITIONS } from "./conditions.mjs";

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
  "power", "focus", "agility", "toughness", "movement", "speed", "hp", "ap", "rp", "guard", "block", "evasion", "dodge", "accuracy",
  "damage", "save", "potency"
]);

const ELIXIR = 11;
const elixir = (lasting, more = {}) => ({ trueDamage: ELIXIR, lasting: { until: "encounter", ...lasting }, ...more });
const marker = (more = {}) => elixir({}, { note: true, ...more });

export const CONSUMABLE_EFFECTS = Object.freeze({
  "healing-potion": { heal: 15 },
  "greater-healing-potion": { heal: 30 },
  "xl-healing-potion": { heal: 45 },
  // "15 temporary hit points that last until the start of your next turn"
  "shielding-potion": { tempHp: 15, lasting: { until: "turnStart" } },
  "greater-shielding-potion": { tempHp: 30, lasting: { until: "turnStart" } },
  // "increased by 20ft until the end of your turn"
  "speed-potion": { lasting: { until: "turnEnd", movement: 20 } },
  "greater-speed-potion": { lasting: { until: "turnEnd", movement: 50 } },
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
  // "Armor value" is both: Guard, and what it stops when Blocking.
  "corrosive-flask": { throw: { damage: 1, type: "physical", lasting: { until: "manual", guard: -3, block: -3 } } },
  "inky-oil-flask": { throw: { damage: 1, type: "physical", ifDamaged: true, condition: "blinded", value: 2 } },
  "sticky-glue-flask": { throw: { damage: 1, type: "physical", ifDamaged: true, lasting: { until: "manual", evasion: -3 } } },
  "flame-oil-flask": { throw: { damage: 20, type: "fire", fullPierce: true, later: true } },
  "netting-flask": { throw: { condition: "rooted", until: "sourceTurnStart" } },
  "ice-flask": { throw: { condition: "slowed", until: "sourceTurnStart" } },
  "flashbang-flask": { throw: { condition: "dazed" } },
  "water-balloon": { throw: { condition: "soaked", value: 5 } },
  "web-flask": { throw: { condition: "rooted", until: "turnStart", later: true } },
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
 * considered the same effect. For example, a +2 Power increase is considered
 * the same effect as +1 Power increase." So of everything that raises Power
 * only the best counts, and of everything that lowers it only the worst. A
 * named condition (Stagger, Sunder) is an effect of its own beside those.
 * @returns {object} The numbers, plus `half` (movement) and `caps` (maxima).
 */
export function boostTotals(boosts = []) {
  const groups = new Map();
  let half = false;
  const caps = {};
  for (const boost of boosts ?? []) {
    const rules = CONDITIONS[boost?.condition];
    half ||= Boolean(rules?.half);
    for (const [pool, cap] of Object.entries({ ...rules?.caps, ...boost?.caps })) caps[pool] = Math.min(caps[pool] ?? Infinity, cap);
    const changes = { ...rules?.changes?.(Number(boost.value) || 0), ...boost?.changes };
    for (const key of BOOST_KEYS) {
      const value = Number(changes[key]) || 0;
      if (!value) continue;
      const group = `${boost.condition ?? ""}|${key}|${Math.sign(value)}`;
      const best = groups.get(group);
      if (!best || Math.abs(value) > Math.abs(best.value)) groups.set(group, { key, value });
    }
  }
  const out = { ...Object.fromEntries(BOOST_KEYS.map((key) => [key, 0])), half, caps };
  for (const { key, value } of groups.values()) out[key] = key === "speed" ? Math.max(out.speed, value) : out[key] + value;
  return out;
}

/** One saved boost, from an effect's `lasting`. */
export function boostRecord({ key, name, img = "", lasting, extra = {} }) {
  const { until, stack: _stack, regen = false, ...changes } = lasting;
  return { key, name, img, until, regen, changes, ...extra };
}

/** The boosts after adding one: the same one again starts over. */
export function withBoost(boosts = [], boost) {
  return [...Array.from(boosts ?? []).filter((entry) => entry.key !== boost.key), boost];
}

const size = (boost) => Object.values(boost?.changes ?? {}).reduce((sum, value) => sum + Math.abs(Number(value) || 0), 0);

/**
 * Whether an effect does anything for somebody who has the same one already.
 * "Only apply the highest value": a weaker one leaves the stronger alone. A
 * condition with another number, end or cause has a key of its own, so it
 * stays beside the first and the highest of them counts while they last.
 */
export function outranks(boost, boosts = []) {
  const had = Array.from(boosts ?? []).find((entry) => entry.key === boost.key);
  return !had || Boolean(boost.condition) || size(boost) >= size(had);
}

/** The conditions that act on a turn: of several with one name only the highest. */
export function strongestConditions(boosts = []) {
  const best = new Map();
  for (const boost of boosts ?? []) {
    const had = best.get(boost?.condition);
    if (boost?.condition && (!had || (Number(boost.value) || 0) > (Number(had.value) || 0))) best.set(boost.condition, boost);
  }
  return [...best.values()];
}

/**
 * "The end of your next turn" becomes the end of this one when that turn starts.
 * @param {string} [source] Only the ones this creature caused, by its turn.
 */
export function advanceBoosts(boosts = [], source = "") {
  const [from, to] = source ? ["sourceNextTurnEnd", "sourceTurnEnd"] : ["nextTurnEnd", "turnEnd"];
  return Array.from(boosts ?? []).map((boost) =>
    (boost.until === from && (!source || boost.source === source) ? { ...boost, until: to } : boost));
}

const TURNS = ["turnStart", "turnEnd", "nextTurnEnd", "sourceTurnStart", "sourceTurnEnd", "sourceNextTurnEnd"];
const ENDS = Object.freeze({
  turnStart: ["turnStart", "turnEnd"], turnEnd: ["turnEnd"],
  sourceTurnStart: ["sourceTurnStart", "sourceTurnEnd"], sourceTurnEnd: ["sourceTurnEnd"],
  // The one who caused it left the fight, so their next turn never comes.
  sourceEncounter: [...TURNS, "encounter"],
  sourceMortal: [...TURNS, "encounter", "rest", "manual"],
  sourceGone: ["sourceTurnStart", "sourceTurnEnd", "sourceNextTurnEnd"],
  encounter: [...TURNS, "encounter"], rest: [...TURNS, "encounter", "rest"],
  mortalWound: [...TURNS, "encounter", "rest", "manual"]
});
/**
 * Split boosts at a moment that ends some of them.
 * @param {string} moment  turnStart, turnEnd, encounter, rest or mortalWound for the holder;
 *   sourceTurnStart or sourceTurnEnd for whoever caused it (`source`).
 *   An encounter ending ends the shorter ones too; a rest ends everything
 *   timed, and a mortal wound everything there is.
 */
export function endBoosts(boosts = [], moment = "", source = "") {
  const ends = (boost) => (ENDS[moment] ?? []).includes(boost.until)
    && (!moment.startsWith("source") || boost.source === source);
  const list = Array.from(boosts ?? []);
  return { kept: list.filter((boost) => !ends(boost)), ended: list.filter(ends) };
}
