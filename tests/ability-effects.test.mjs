import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";
import { TestRoll } from "./fixtures/dice.mjs";

/** Using an ability does what the rulebook says: every one in the table, for real. */
const { LYRIAN, LyrianActor, PACKS, restore } = await harness();
test.after(restore);
const { ABILITY_EFFECTS } = await import("../module/rules/ability-effects-table.mjs");
const { abilityEffect, abilityStrike, hasTargetPart, normalizeUse } = await import("../module/rules/ability-effects.mjs");
const { applyAbilityTo, applyHitTo, askUse, cardAbility } = await import("../module/documents/ability-use.mjs");
const { legitimateAttackProfile } = await import("../module/rules/attack-verification.mjs");
const { CONDITIONS, conditionLabel } = await import("../module/rules/conditions.mjs");
const { convertOfficialEquipment } = await import("../module/rules/equipment-import.mjs");
Number.isNumeric ??= (value) => value !== null && value !== "" && Number.isFinite(Number(value));
globalThis.Item ??= class {};
globalThis.Combat ??= class {};
globalThis.Combatant ??= class {};
const { LyrianItem } = await import("../module/documents/item.mjs");
const { LyrianCombat } = await import("../module/documents/combat.mjs");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const LANG = JSON.parse(read("lang/en.json"));
const QUOTES = JSON.parse(read("tests/fixtures/ability-effect-quotes.json"));
const load = (prefix) => readdirSync(new URL("../content", import.meta.url)).filter((file) => file.startsWith(prefix))
  .flatMap((file) => JSON.parse(read(`content/${file}`)));
const ALL = new Map([...PACKS["player-abilities"], ...load("monster-abilities")].map((entry) => [entry.system.stableId, entry]));
const MONSTERS = load("monsters");

globalThis.Roll = TestRoll;
const cards = [];
globalThis.ChatMessage = {
  create: async (data) => { cards.push(data); return { id: `m${cards.length}`, ...data, setFlag: async () => {} }; },
  getSpeaker: () => ({}), applyMode: () => {}, applyRollMode: () => {}
};
globalThis.foundry.applications.handlebars ??= {};
globalThis.foundry.applications.handlebars.renderTemplate = async () => "";
globalThis.foundry.applications.ux ??= {};
globalThis.foundry.applications.ux.TextEditor = { implementation: { enrichHTML: async (html) => html } };
globalThis.foundry.utils.cleanHTML = (html) => html;

/** An actor whose items act like the real Item document. */
function creature({ type = "character", system = {}, items = [], name = "Hero" } = {}) {
  const actor = new LyrianActor({ type, name });
  actor.uuid = `Actor.${name}`;
  actor.statuses = new Set();
  actor.toggleStatusEffect = async (id, { active }) => { actor.statuses[active ? "add" : "delete"](id); };
  Object.assign(actor.source, structuredClone(system));
  actor.prepare();
  give(actor, items);
  const { max: hp } = actor.system.hp;
  for (const [pool, value] of Object.entries({ hp, ap: 12, rp: 12, mana: 12 })) actor.source[pool].value = value;
  actor.prepare();
  return actor;
}
function give(actor, items) {
  const made = actor.add(items.map(({ _id, ...data }) => structuredClone(data)));
  for (const item of made) {
    item.uuid = `${actor.uuid}.Item.${item.id}`;
    for (const method of ["getRollData", "postToChat", "chatText", "_rollAbility", "_prepareUse", "_refusal", "_attachRefund"]) {
      item[method] = LyrianItem.prototype[method].bind(item);
    }
  }
  actor.prepare();
  return made;
}
function setting(world = {}) {
  cards.length = 0;
  globalThis.game.settings = { get: (_, key) => (key === "enforceOncePerRound" ? false : key === "rollMode" ? "publicroll" : true) };
  globalThis.game.user = { isGM: true, targets: new Set(), id: "gm", name: "GM", ...world };
  globalThis.game.combat = null;
  globalThis.ui.notifications.warn = (message) => { throw new Error(`warned: ${message}`); };
}
const HERO = { stats: { power: { value: 4 }, focus: { value: 3 }, agility: { value: 3 }, toughness: { value: 5 } }, proficiencies: { weapons: ["Longsword", "Axe", "Light Sword"] } };
const sword = () => convertOfficialEquipment(structuredClone(PACKS.weapons.find((entry) => /^Longsword \(One/.test(entry.name))));
const known = new Map();
globalThis.fromUuid = async (uuid) => known.get(uuid) ?? null;
const know = (...documents) => documents.forEach((entry) => known.set(entry.uuid, entry));
const use = async (item, options = {}) => item._rollAbility({ ignoreRequirements: true, ...options });

test("every entry is a shipped ability, and rests on the words of its text", () => {
  const words = (text) => String(text).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  assert.deepEqual(Object.keys(QUOTES).sort(), Object.keys(ABILITY_EFFECTS).sort());
  for (const [id, quote] of Object.entries(QUOTES)) {
    const entry = ALL.get(id);
    assert.ok(entry, `${id} ships`);
    const { system } = entry;
    const text = words([system.description, system.benefits, system.rawKeywords, system.rawCost, system.requirement].join(" "));
    for (const part of quote.split(/\.\.\.|…|\s\/\s/).map(words).filter(Boolean)) assert.ok(text.includes(part), `${id}: "${part}"`);
  }
});

test("every condition, end and change in the table has a name", () => {
  for (const [id, effect] of Object.entries(ABILITY_EFFECTS)) {
    for (const entry of effect.effects ?? []) {
      if (entry.condition) assert.ok(CONDITIONS[entry.condition], `${id}: ${entry.condition}`);
      assert.ok(LANG[`LYRIAN.Consumable.Until.${entry.until}`], `${id}: ${entry.until}`);
      for (const key of Object.keys(entry.changes ?? {})) assert.ok(LANG[`LYRIAN.Consumable.Change.${key}`], `${id}: ${key}`);
    }
  }
  for (const id of Object.keys(CONDITIONS)) assert.ok(LANG[conditionLabel(id)], id);
  assert.equal(new Set(LYRIAN.statusEffects.map((status) => status.id)).size, LYRIAN.statusEffects.length);
});

test("every ability in the table can be used, and its cards pass the damage check", async () => {
  setting();
  const wolf = MONSTERS.find((entry) => entry.name === "Alpha Wolf");
  for (const [id, effect] of Object.entries(ABILITY_EFFECTS)) {
    for (const luck of [0.01, 1]) {
      TestRoll.luck = luck;
      cards.length = 0;
      const monster = id.startsWith("monster");
      const actor = creature(monster ? { type: "npc", system: wolf.system } : { system: HERO, items: [sword()] });
      if (!monster) await [...actor.items][0].update({ "system.equipped": true });
      const [item] = give(actor, [ALL.get(id)]);
      const target = creature({ name: "Target", system: HERO });
      know(actor, item, target, ...actor.items);
      globalThis.game.user.targets = new Set([{ actor: target, document: { uuid: "Token.t", getFlag: () => "none" }, name: "Target" }]);
      const types = effect.attack?.types ?? [undefined];
      for (const type of types) {
        const choice = normalizeUse(effect, { type, x: 2, options: (effect.options ?? []).map((_, index) => index) }, actor);
        const { useAutomated } = await import("../module/documents/ability-use.mjs");
        const outcome = await useAutomated(item, effect, choice, { spent: {} });
        assert.ok(outcome.message, `${id} posts a card`);
        for (const { message, damageRoll } of outcome.attacks) {
          const { attack } = message.flags["lyrian-chronicles"];
          const verified = await legitimateAttackProfile({ attack, RollClass: TestRoll });
          assert.ok(verified, `${id}: its attack can be verified`);
          assert.ok(damageRoll.total <= verified.ceiling, `${id}: ${damageRoll.total} is within ${verified.ceiling}`);
          assert.equal(verified.pierce.fullPierce, attack.pierce.full, id);
          assert.equal(verified.pierce.pinpoint, attack.pierce.pinpoint, id);
          await applyHitTo(target, attack, damageRoll.total);
        }
        const flags = cards.map((card) => card.flags?.["lyrian-chronicles"]?.ability).find(Boolean);
        assert.equal(Boolean(flags), hasTargetPart(effect), `${id}: a card for others when there is something for them`);
        if (flags) await applyAbilityTo(target, await cardAbility(flags), flags.rolled);
      }
      assert.ok(Number.isFinite(target.system.hp.value) && Number.isFinite(actor.system.hp.value), id);
      await target.refreshTurn();
      await target.endTurn();
      await target.endBoosts("mortalWound");
      assert.deepEqual(Array.from(target.system.boosts), [], id);
    }
  }
  TestRoll.luck = 0.5;
});

test("Magic Missile: a Precise arcane spell that costs what it says and doesn't pinpoint", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get("ability--magic-missile")]);
  await use(item);
  assert.equal(actor.system.mana.value, 12 - item.system.manaCost);
  const { attack } = cards.at(-1).flags["lyrian-chronicles"];
  assert.deepEqual([attack.attackType, attack.damageType, attack.pierce.pinpoint], ["precise", "arcane", 0]);
  assert.match(attack.damage.formula, /^2d4 \+ \(4\)$/);
});

test("an attack type the player picks decides the AP it costs", async () => {
  setting();
  const [id] = Object.entries(ABILITY_EFFECTS).find(([, effect]) => effect.attack?.costByType && effect.attack.types.includes("heavy"));
  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get(id)]);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ type: "heavy", variable: {}, options: [] }) };
  await use(item);
  assert.equal(actor.system.ap.value, 10);
  // Cancelled: nothing is paid and nothing is posted.
  cards.length = 0;
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => null };
  const refused = await use(item);
  assert.equal(refused.reason, "cancelled");
  assert.equal(actor.system.ap.value, 10);
  assert.equal(cards.length, 0);
  delete globalThis.foundry.applications.api.DialogV2;
});

test("a weapon technique uses the weapon in hand, and a monster its printed attack", () => {
  const actor = creature({ system: HERO, items: [sword()] });
  const [weapon] = [...actor.items];
  weapon.stored.equipped = true;
  actor.prepare();
  const [item] = give(actor, [ALL.get("ability--power-strike")]);
  const effect = abilityEffect(item);
  const strike = abilityStrike({ item, actor, weapon, use: normalizeUse(effect, { type: "heavy" }, actor) });
  assert.equal(strike.weapon, weapon);
  assert.equal(strike.formula, "5d6 + (8)", "a longsword with the other hand free");
  const wolf = creature({ type: "npc", system: MONSTERS.find((entry) => entry.name === "Alpha Wolf").system });
  const [bite] = give(wolf, [ALL.get(Object.keys(ABILITY_EFFECTS).find((id) => id.startsWith("monster") && ABILITY_EFFECTS[id].attack?.types.includes("light")
    && !ABILITY_EFFECTS[id].attack.damageBonus && !ABILITY_EFFECTS[id].attack.damage && !ABILITY_EFFECTS[id].attack.multiply))]);
  assert.match(abilityStrike({ item: bite, actor: wolf, use: normalizeUse(abilityEffect(bite), { type: "light" }, wolf) }).formula, /^2d4\+4/);
});

test("an attack set up by hand, or the switch on the item, wins over the table", () => {
  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get("ability--magic-missile")]);
  assert.ok(abilityEffect(item));
  assert.equal(abilityEffect({ system: { ...item.system, hasAttack: true } }), null);
  assert.equal(abilityEffect({ system: { ...item.system, automate: false } }), null);
  assert.equal(abilityEffect({ system: { stableId: "constructor" } }), null);
});

test("made-up choices on a card are thrown out", () => {
  const actor = creature({ system: HERO });
  const effect = { attack: { types: ["light"], damageType: "fire" }, options: [{ label: "a", count: 1 }, { label: "b", repeat: true }] };
  const cleaned = normalizeUse(effect, { type: "heavy", damageType: "holy", x: 9999, options: [0, 0, 1, 1, 7, "x"] }, actor);
  assert.deepEqual([cleaned.type, cleaned.damageType, cleaned.options], ["light", "fire", [0, 1, 1]]);
  assert.ok(cleaned.x < 100);
});

/* ---- Conditions ----------------------------------------------------------- */

test("conditions move the numbers they say, and stop when they end", async () => {
  setting();
  const actor = creature({ system: HERO });
  const before = { evasion: actor.system.evasion, guard: actor.system.guard, move: actor.system.movement.total, ap: actor.system.ap.max };
  await actor.addCondition("stagger", { value: 2 });
  await actor.addCondition("slowed");
  await actor.addCondition("shaken");
  assert.deepEqual([actor.system.evasion, actor.system.movement.total, actor.system.ap.max],
    [before.evasion - 2, Math.floor(before.move / 2), before.ap - 1]);
  assert.ok(actor.statuses.has("slowed"));
  // "Only apply the highest value."
  await actor.addCondition("stagger", { value: 1 });
  assert.equal(actor.system.evasion, before.evasion - 2);
  await actor.addCondition("stagger", { value: 4, until: "turnEnd" });
  assert.equal(actor.system.evasion, before.evasion - 4);
  await actor.endTurn();
  assert.equal(actor.system.evasion, before.evasion - 2, "the longer one is still there");
  await actor.endBoosts("rest");
  assert.equal(actor.system.evasion, before.evasion - 2, "removed by hand means by hand");
  await actor.endBoosts("", { key: "condition--slowed--0--manual--" });
  assert.equal(actor.system.movement.total, before.move);
  assert.equal(actor.statuses.has("slowed"), false);
});

test("Daze takes 1 AP now or from the next turn, once", async () => {
  setting();
  const actor = creature({ system: HERO });
  await actor.addCondition("dazed");
  assert.equal(actor.system.ap.value, 11);
  await actor.addCondition("dazed");
  assert.equal(actor.system.ap.value, 11, "immune until the end of their next turn");
  await actor.refreshTurn();
  assert.equal(actor.system.ap.value, actor.system.ap.max);
  await actor.endTurn();
  assert.equal(actor.system.boosts.length, 0);
  await actor.update({ "system.ap.value": 0 });
  await actor.addCondition("dazed");
  await actor.refreshTurn();
  assert.equal(actor.system.ap.value, actor.system.ap.max - 1);
});

test("Stun empties AP and RP and gives the RP back", async () => {
  setting();
  const actor = creature({ system: HERO });
  await actor.update({ "system.rp.value": 3 });
  await actor.addCondition("stunned", { until: "encounter" });
  assert.deepEqual([actor.system.ap.max, actor.system.ap.value, actor.system.rp.value], [0, 0, 0]);
  await actor.refreshTurn();
  assert.equal(actor.system.ap.value, 0);
  await actor.endBoosts("encounter");
  assert.equal(actor.system.rp.value, 3);
});

test("bleeding, burning and regrowth act on their own turn", async () => {
  setting();
  const actor = creature({ system: HERO });
  const { max } = actor.system.hp;
  await actor.update({ "system.hp.value": max - 20 });
  await actor.addCondition("regrowth", { value: 6 });
  await actor.refreshTurn();
  assert.equal(actor.system.hp.value, max - 14);
  await actor.endBoosts("", { condition: "regrowth" });
  await actor.addCondition("burning", { value: 12 });
  await actor.refreshTurn();
  assert.equal(actor.system.hp.value, max - 14, "not at the start");
  await actor.endTurn();
  assert.equal(actor.system.hp.value, max - 14 - Math.max(1, 12 - actor.system.guard));
});

test("until the start of your next turn means the turn of whoever did it", async () => {
  setting();
  const [attacker, victim] = [creature({ system: HERO, name: "A" }), creature({ system: HERO, name: "V" })];
  await victim.addCondition("slowed", { until: "sourceTurnStart", source: attacker });
  await victim.addCondition("rooted", { until: "sourceNextTurnEnd", source: attacker });
  const combat = new LyrianCombat();
  const [a, v] = [{ actor: attacker }, { actor: victim }];
  combat.combatants = [a, v];
  await combat._onEndTurn(a, {});
  await combat._onStartTurn(v, {});
  await combat._onEndTurn(v, {});
  assert.deepEqual([...victim.statuses].sort(), ["rooted", "slowed"]);
  await combat._onStartTurn(a, {});
  assert.deepEqual([...victim.statuses], ["rooted"]);
  await combat._onEndTurn(a, {});
  assert.deepEqual([...victim.statuses], []);
});

test("nothing to choose means no window", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get("ability--magic-missile")]);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => { throw new Error("asked"); } };
  assert.equal((await askUse(item, abilityEffect(item))).type, "precise");
  delete globalThis.foundry.applications.api.DialogV2;
});

/* ---- Found in review ------------------------------------------------------ */

test("Heavy costs what that ability's text says, and X attacks need an X", async () => {
  setting();
  const { abilityCost } = await import("../module/rules/ability-effects.mjs");
  const cost = (id, type) => {
    const [item] = give(creature({ system: HERO }), [ALL.get(id)]);
    return abilityCost(item, abilityEffect(item), { type, options: [] });
  };
  assert.equal(cost("ability--charge", "light").ap, 2);
  assert.equal(cost("ability--charge", "heavy").ap, 4);
  assert.equal(cost("ability--expand-boundary", "heavy").ap, 4);
  assert.deepEqual([cost("ability--no-getting-past", "light").rp, cost("ability--no-getting-past", "heavy").rp], [0, 1]);
  assert.equal(cost("ability--aurora-blade-style-secret-art-permafrost-guilotine", "light").ap, 0);

  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get("ability--infinite-punches")]);
  const said = [];
  globalThis.ui.notifications.warn = (message) => said.push(message);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ variable: { ap: 0 }, options: [] }) };
  assert.equal((await use(item)).reason, "cancelled");
  assert.equal(said.length, 1);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ variable: { ap: 3 }, options: [] }) };
  assert.equal((await use(item)).attacks.length, 3);
  assert.equal(actor.system.ap.value, 9);
  delete globalThis.foundry.applications.api.DialogV2;
});

test("Surge of Elements makes one attack of each element", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [item] = give(actor, [ALL.get("ability--secret-art-surge-of-elements")]);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ variable: {}, options: [0] }) };
  const { attacks } = await use(item);
  delete globalThis.foundry.applications.api.DialogV2;
  assert.deepEqual(attacks.map(({ message }) => message.flags["lyrian-chronicles"].attack.damageType),
    ["arcane", "fire", "water", "frost", "wind", "lightning", "earth", "holy", "dark"]);
});

test("Regrowth heals 3 + Focus, and Cat Form's Guard stays 0 when used again", async () => {
  setting();
  const { useAutomated } = await import("../module/documents/ability-use.mjs");
  const actor = creature({ system: HERO });
  const [cat, growth] = give(actor, [ALL.get("ability--cat-form"), ALL.get("ability--regrowth")]);
  for (let time = 0; time < 2; time += 1) await useAutomated(cat, abilityEffect(cat), normalizeUse(abilityEffect(cat), {}, actor));
  assert.equal(actor.system.guard, 0);
  await applyAbilityTo(actor, { item: growth, effect: abilityEffect(growth), use: {}, source: actor, data: { ...growth.getRollData(), x: 0 } });
  assert.equal(Array.from(actor.system.boosts).find((boost) => boost.condition === "regrowth").value, 6);
});

test("Rooted dodges at 13 + Agility", async () => {
  const actor = creature({ system: HERO });
  assert.equal(actor.system.dodgeEvasion, 23);
  await actor.addCondition("rooted");
  assert.equal(actor.system.dodgeEvasion, 16);
});

test("a condition from two sources lasts as long as the longer", async () => {
  const actor = creature({ system: HERO });
  await actor.addCondition("shaken", { until: "encounter" });
  await actor.addCondition("shaken", { until: "nextTurnEnd" });
  await actor.refreshTurn();
  await actor.endTurn();
  assert.ok(actor.statuses.has("shaken"));
});

test("RP that Stun and Weakened took comes back when both are over", async () => {
  const actor = creature({ system: HERO });
  await actor.update({ "system.rp.value": 5 });
  await actor.addCondition("stunned", { until: "turnEnd" });
  await actor.addCondition("weakened", { until: "encounter" });
  await actor.endTurn();
  assert.equal(actor.system.rp.value, 1);
  await actor.endBoosts("encounter");
  assert.equal(actor.system.rp.value, 5);
});

test("a turn ends once a round, and a defeated creature's effects still run out", async () => {
  setting();
  const [attacker, victim] = [creature({ system: HERO, name: "A" }), creature({ system: HERO, name: "V" })];
  const flagged = (actor, extra = {}) => {
    const flags = {};
    return { actor, getFlag: (_, key) => flags[key], setFlag: async (_, key, value) => { flags[key] = value; }, ...extra };
  };
  const combat = new LyrianCombat();
  combat.round = 1;
  const [a, v] = [flagged(attacker, { defeated: true }), flagged(victim)];
  combat.combatants = [a, v];
  await victim.addCondition("burning", { value: 12 });
  const before = victim.system.hp.value;
  await combat._onEndTurn(v, {});
  const once = victim.system.hp.value;
  assert.ok(once < before);
  await combat._onEndTurn(v, {});
  assert.equal(victim.system.hp.value, once);
  await victim.addCondition("slowed", { until: "sourceTurnStart", source: attacker });
  await combat._onStartTurn(a, { skipped: true, round: 2 });
  assert.equal(victim.statuses.has("slowed"), false);
  await victim.addCondition("slowed", { until: "sourceTurnStart", source: attacker });
  combat.combatants = [v];
  await combat.farewell(a);
  assert.equal(victim.statuses.has("slowed"), false);
});

test("AP or RP means one of them, and granted RP goes over the maximum", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [cure, shield] = give(actor, [ALL.get("ability--cure-water"), ALL.get("ability--earth-shield")]);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ pay: 1, variable: {}, options: [] }) };
  await use(cure);
  assert.deepEqual([actor.system.ap.value, actor.system.rp.value], [12, 11]);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ pay: 0, variable: {}, options: [] }) };
  await use(cure);
  assert.deepEqual([actor.system.ap.value, actor.system.rp.value], [10, 11]);
  delete globalThis.foundry.applications.api.DialogV2;
  const ally = creature({ system: HERO, name: "Ally" });
  await ally.update({ "system.rp.value": ally.system.rp.max });
  const effect = abilityEffect(shield);
  await applyAbilityTo(ally, { item: shield, effect, use: normalizeUse(effect, {}, actor), source: actor, data: { ...shield.getRollData(), x: 0 } });
  assert.equal(ally.system.rp.value, ally.system.rp.max + 1);
});

test("Guard and Block move as printed", async () => {
  setting();
  const { useAutomated } = await import("../module/documents/ability-use.mjs");
  const actor = creature({ system: HERO });
  const { guard, blockGuard } = actor.system;
  const [armor] = give(actor, [ALL.get("ability--earth-armor")]);
  const effect = abilityEffect(armor);
  const { changes } = effect.effects[0];
  if (effect.effects[0].who === "self") await useAutomated(armor, effect, normalizeUse(effect, {}, actor));
  else await applyAbilityTo(actor, { item: armor, effect, use: {}, source: actor, data: { ...armor.getRollData(), x: 0 } });
  assert.deepEqual([actor.system.guard - guard, actor.system.blockGuard - blockGuard], [Number(changes.guard), Number(changes.block)]);
});

test("the player picks between two held weapons, and hears when there is none", async () => {
  setting();
  const said = [];
  globalThis.ui.notifications.info = (message) => said.push(message);
  const axe = convertOfficialEquipment(structuredClone(PACKS.weapons.find((entry) => /^Axe \(One/.test(entry.name))));
  const blade = convertOfficialEquipment(structuredClone(PACKS.weapons.find((entry) => /^Light Sword \(One/.test(entry.name))));
  const actor = creature({ system: HERO, items: [axe, blade] });
  for (const item of actor.items) item.stored.equipped = true;
  actor.prepare();
  const [strike] = give(actor, [ALL.get("ability--power-strike")]);
  const second = actor.system.equipment.weapons[1];
  assert.ok(second);
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ type: "light", weapon: second.id, variable: {}, options: [] }) };
  const { attacks } = await use(strike);
  delete globalThis.foundry.applications.api.DialogV2;
  assert.equal(attacks[0].weapon, second);
  assert.equal(said.length, 0);
  const bare = creature({ system: HERO, name: "Bare" });
  const [punch] = give(bare, [ALL.get("ability--power-strike")]);
  await use(punch);
  assert.equal(said.length, 1);
});

test("a refund gives back AP over the maximum when the use took it there", async () => {
  const { refundRecord, refundUpdates } = await import("../module/rules/ability-refund.mjs");
  const actor = creature({ system: HERO });
  await actor.update({ "system.ap.value": actor.system.ap.max + 2 });
  const spent = await actor.spendResources({ ap: 2 });
  const record = refundRecord({ actorUuid: "a", itemUuid: "i", itemName: "n", spent, window: {} });
  assert.equal(refundUpdates(record, actor.system).actor["system.ap.value"], actor.system.ap.max + 2);
});

/* ---- The 0.6.71 audit ------------------------------------------------------ */

const { isHelpful, circuitReady, abilityCost } = await import("../module/rules/ability-effects.mjs");
const { carryOutHelp } = await import("../module/documents/ability-cards.mjs");
const choose = (answer) => { globalThis.foundry.applications.api.DialogV2 = { prompt: async () => ({ variable: {}, options: [], ...answer }) }; };
const noWindow = () => { delete globalThis.foundry.applications.api.DialogV2; };

test("Circuit takes 1 Mana off the first such ability of a fight", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [aura] = give(actor, [ALL.get("ability--steel-aura")]);
  const { manaCost } = aura.system;
  await use(aura);
  assert.equal(actor.system.mana.value, 12 - manaCost, "not outside a fight");
  globalThis.game.combat = { id: "c", started: true, round: 1, turn: 0 };
  await use(aura);
  assert.equal(actor.system.mana.value, 12 - manaCost - (manaCost - 1));
  await use(aura);
  assert.equal(actor.system.mana.value, 12 - manaCost - (manaCost - 1) - manaCost, "once");
  await actor.startEncounter();
  assert.equal(circuitReady(aura, actor, true), true);
});

test("a discount is an extra with a price below nothing", () => {
  const actor = creature({ system: HERO });
  const [cut] = give(actor, [ALL.get("ability--strata-cut")]);
  const effect = abilityEffect(cut);
  const chosen = normalizeUse(effect, { options: [0] }, actor, cut);
  assert.deepEqual(chosen.options, [0]);
  assert.equal(abilityCost(cut, effect, chosen).mana, Math.max(0, cut.system.manaCost - 1));
});

test("what an ability gave its own user goes back with a refund", async () => {
  setting();
  const { refundAbilityUse } = await import("../module/chat-refund.mjs");
  const actor = creature({ system: HERO });
  await actor.update({ "system.ap.value": 4, "system.hp.value": 20 });
  const [accel] = give(actor, [ALL.get("ability--secret-art-double-accel")]);
  let record = null;
  accel._attachRefund = async (_message, value) => { record = value; };
  await use(accel);
  assert.equal(actor.system.ap.value, 8);
  assert.equal(record.undo.changes["ap.value"], 4);
  known.set(actor.uuid, actor); known.set(accel.uuid, accel);
  const message = { getFlag: () => record, setFlag: async (_scope, _flag, value) => { record = value; } };
  await refundAbilityUse(message);
  assert.equal(actor.system.ap.value, 4);
  assert.equal(actor.system.encounter.secretArtUsed, false);
  assert.equal(actor.system.boosts.length, 0);
});

test("a window is only opened when the ability can be paid and is not used up", async () => {
  setting();
  const actor = creature({ system: HERO });
  const [drill] = give(actor, [ALL.get("ability--aqua-drill")]);
  await actor.update({ "system.ap.value": 0, "system.rp.value": 0 });
  let asked = 0;
  globalThis.foundry.applications.api.DialogV2 = { prompt: async () => { asked += 1; return null; } };
  globalThis.ui.notifications.warn = () => {};
  assert.equal((await use(drill)).reason, "payment");
  assert.equal(asked, 0);
  await actor.update({ "system.rp.value": 1 });
  assert.equal((await use(drill)).reason, "cancelled", "the RP way can be paid");
  assert.equal(asked, 1);
  noWindow();
});

test("a healer's player may help a friend through the GM, and only help", async () => {
  setting();
  const [healer, friend] = [creature({ system: HERO, name: "Healer" }), creature({ system: HERO, name: "Friend" })];
  const [cure, bolt] = give(healer, [ALL.get("ability--cure-touch"), ALL.get("ability--shatter") ?? ALL.get("ability--magic-missile")]);
  know(healer, friend, cure, bolt);
  assert.equal(isHelpful(abilityEffect(cure)), true);
  assert.equal(isHelpful(abilityEffect(bolt)), false);
  assert.equal(isHelpful(ABILITY_EFFECTS["monster-action--full-petrify"]), false);
  const player = { id: "p1" };
  healer.testUserPermission = (user) => user === player;
  friend.getFlag = () => ({});
  known.set("Token.f", { actor: friend, uuid: "Token.f" });
  await friend.update({ "system.hp.value": 10 });
  const card = (author, extra = {}) => ({ author: { id: author }, flags: { "lyrian-chronicles": {
    ability: { itemUuid: cure.uuid, use: {}, rolled: { heal: 999 }, targets: ["Token.f"] }, ...extra } } });
  globalThis.game.messages = new Map([["m", card("p1")], ["other", card("p2")], ["refunded", card("p1", { refund: { refunded: true } })]]);
  assert.equal((await carryOutHelp({ messageId: "other", actorUuid: friend.uuid }, player)).ok, undefined);
  assert.equal((await carryOutHelp({ messageId: "refunded", actorUuid: friend.uuid }, player)).ok, undefined);
  assert.equal((await carryOutHelp({ messageId: "m", actorUuid: healer.uuid }, player)).ok, undefined, "not a target of the card");
  assert.equal(friend.system.hp.value, 10);
  assert.equal((await carryOutHelp({ messageId: "m", actorUuid: friend.uuid }, player)).ok, true);
  assert.equal(friend.system.hp.value, 10 + 11 + 2 * 4, "never more than it can heal");
});

test("a monster's trait keeps a condition away, and sets what its attacks do", async () => {
  setting();
  const { immunity, naturalCrit, naturalDamageType } = await import("../module/rules/monster-traits.mjs");
  const trait = (id) => ALL.get(`monster-ability--${id}`);
  const slime = creature({ type: "npc", name: "Slime", system: MONSTERS[0].system, items: [trait("fire-type-ii"), trait("superboss-resistance"), trait("mindless")] });
  assert.equal(await slime.addCondition("burning", { value: 9 }), false);
  assert.equal(await slime.addCondition("stunned"), false);
  assert.equal(await slime.addCondition("slowed"), true);
  assert.ok(immunity(slime, "charmed", { system: { rawKeywords: "Mind Affecting" } }));
  const efreet = creature({ type: "npc", name: "Efreet", system: MONSTERS[0].system, items: [trait("creature-of-fire"), trait("keen-ii")] });
  assert.equal(naturalDamageType(efreet), "fire");
  assert.equal(naturalCrit(efreet), 18);
});

test("the stunned do nothing, and the dead don't heal", async () => {
  setting();
  const actor = creature({ system: HERO });
  await actor.update({ "system.ap.temp": 2 });
  await actor.addCondition("stunned");
  globalThis.ui.notifications.warn = () => {};
  assert.equal(await actor.spendResources({ ap: 1 }), false);
  const grunt = creature({ type: "npc", name: "Grunt", system: MONSTERS[0].system });
  await grunt.update({ "system.hp.value": 1 });
  grunt.system.diesWhenDropped = true;
  await grunt.addCondition("bleeding");
  await grunt.addCondition("regrowth", { value: 20 });
  grunt.statuses.add("dead");
  await grunt.refreshTurn();
  assert.equal(grunt.system.hp.value, 1);
});

test("a fight's effects end on those who left it, and on bystanders", async () => {
  setting();
  const [caster, gone, bystander] = ["C", "G", "B"].map((name) => creature({ system: HERO, name }));
  know(caster, gone, bystander);
  globalThis.fromUuidSync = (uuid) => known.get(uuid) ?? null;
  globalThis.game.actors = [caster, gone, bystander];
  await gone.addCondition("shaken", { until: "encounter" });
  await bystander.addCondition("slowed", { until: "sourceTurnStart", source: caster });
  await bystander.addCondition("shaken", { until: "encounter" });
  const combat = new LyrianCombat();
  Object.assign(combat, { round: 1, combatants: [{ actor: caster }], getFlag: (_, key) => (key === "joined" ? [caster.uuid, gone.uuid] : undefined) });
  await combat._onStartTurn({ actor: caster }, {});
  assert.equal(bystander.statuses.has("slowed"), false);
  combat._onDelete({}, "gm");
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(gone.statuses.has("shaken"), false);
  assert.equal(bystander.statuses.has("shaken"), true, "nothing to do with this fight");
  delete globalThis.game.actors;
});

test("a condition that stacks adds up, and a weaker effect leaves the stronger", async () => {
  setting();
  const { useAutomated } = await import("../module/documents/ability-use.mjs");
  const basilisk = creature({ type: "npc", name: "Basilisk", system: MONSTERS[0].system });
  const [gaze] = give(basilisk, [ALL.get("monster-action--focused-gaze")]);
  const victim = creature({ system: HERO, name: "V" });
  know(basilisk, gaze, victim);
  const effect = abilityEffect(gaze);
  for (let time = 0; time < 3; time += 1) {
    await applyAbilityTo(victim, { item: gaze, effect, use: {}, source: basilisk, data: gaze.getRollData() });
  }
  assert.equal(victim.system.stats.agility.total, 0);
  await victim.addBoost({ key: "k", name: "k", until: "encounter", changes: { accuracy: -6 } });
  assert.equal(await victim.addBoost({ key: "k", name: "k", until: "encounter", changes: { accuracy: -2 } }), false);
  assert.ok(useAutomated);
});

test("Shielding Fist blocks better with a hand free, and not behind a shield", () => {
  const fist = ALL.get("key-ability--shielding-fist");
  assert.ok(fist);
  const plain = creature({ system: HERO });
  const trained = creature({ system: HERO, items: [fist] });
  assert.equal(trained.system.blockGuard, plain.system.blockGuard + 4);
});

test("Magic Blast offers the elements the caster has mastered", async () => {
  const { damageTypeOptions } = await import("../module/rules/ability-effects.mjs");
  const actor = creature({ system: HERO });
  const [blast] = give(actor, [ALL.get("ability--magic-blast")]);
  assert.deepEqual(damageTypeOptions(blast, abilityEffect(blast), actor), ["arcane"]);
  actor.system.elements = ["fire"];
  assert.deepEqual(damageTypeOptions(blast, abilityEffect(blast), actor), ["arcane", "fire"]);
});

/* ---- Found in the 0.6.72 review ------------------------------------------- */

test("two Stuns from two enemies give the RP back once", async () => {
  setting();
  const [one, two] = [creature({ system: HERO, name: "One" }), creature({ system: HERO, name: "Two" })];
  const actor = creature({ system: HERO });
  await actor.update({ "system.rp.value": 3 });
  await actor.addCondition("stunned", { until: "encounter", source: one });
  await actor.addCondition("stunned", { until: "encounter", source: two });
  await actor.endBoosts("encounter");
  assert.equal(actor.system.rp.value, 3);
  // Saved by 0.6.71, under its old key.
  await actor.update({ "system.boosts": [{ key: "condition--slowed", condition: "slowed", value: 0, until: "manual", source: "", name: "Slowed", changes: {} }] });
  await actor.addCondition("slowed");
  assert.equal(actor.system.boosts.length, 1);
});

test("stacks of one condition are one row", async () => {
  setting();
  const actor = creature({ system: HERO });
  const agility = actor.system.stats.agility.total;
  for (const value of [1, 2, 3]) await actor.addCondition("calcification", { value, stack: true });
  assert.equal(actor.system.boosts.length, 1);
  assert.equal(actor.system.stats.agility.total, agility - 3);
});

test("ending one fight leaves somebody alone who is in another", async () => {
  setting();
  const [caster, traveller] = ["C2", "T2"].map((name) => creature({ system: HERO, name }));
  know(caster, traveller);
  globalThis.fromUuidSync = (uuid) => known.get(uuid) ?? null;
  await traveller.addCondition("shaken", { until: "encounter" });
  const first = new LyrianCombat();
  Object.assign(first, { round: 1, combatants: [{ actor: caster }], getFlag: (_, key) => (key === "joined" ? [caster.uuid, traveller.uuid] : undefined) });
  const second = new LyrianCombat();
  Object.assign(second, { round: 1, combatants: [{ actor: traveller }] });
  globalThis.game.combats = [first, second];
  first._onDelete({}, "gm");
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(traveller.statuses.has("shaken"), true);
  delete globalThis.game.combats;
});

test("what a GM has selected never decides whom a player's request heals", async () => {
  setting();
  const [healer, victim] = [creature({ system: HERO, name: "H3" }), creature({ system: HERO, name: "V3" })];
  const [cure] = give(healer, [ALL.get("ability--cure-touch")]);
  know(healer, victim, cure);
  const player = { id: "p1" };
  healer.testUserPermission = () => true;
  const message = (targets) => ({ author: { id: "p1" }, flags: { "lyrian-chronicles": { ability: { itemUuid: cure.uuid, use: {}, rolled: { heal: 10 }, targets } } } });
  globalThis.game.messages = new Map([["none", message([])], ["gone", message(["Token.deleted"])]]);
  globalThis.canvas = { tokens: { controlled: [{ document: { actor: victim, uuid: "Token.v" } }] } };
  for (const id of ["none", "gone"]) {
    assert.equal((await carryOutHelp({ messageId: id, actorUuid: victim.uuid }, player)).ok, undefined);
  }
  delete globalThis.canvas;
});

test("a refund on the first card counts for all cards of that use", async () => {
  const { isRefunded } = await import("../module/documents/ability-cards.mjs");
  const flags = (value) => ({ flags: { "lyrian-chronicles": value } });
  globalThis.game.messages = new Map([["first", flags({ refund: { refunded: true } })]]);
  assert.equal(isRefunded(flags({ refundCard: "first" })), true);
  assert.equal(isRefunded(flags({})), false);
});

test("a refund leaves everything as it was before, for every ability with a part for its user", async () => {
  setting();
  const { refundAbilityUse } = await import("../module/chat-refund.mjs");
  const numbers = (actor) => ({
    ...Object.fromEntries(["hp", "ap", "rp", "mana"].flatMap((pool) => [[`${pool}`, actor.system[pool].value], [`${pool}Temp`, actor.system[pool].temp], [`${pool}Max`, actor.system[pool].max]])),
    guard: actor.system.guard, evasion: actor.system.evasion, boosts: Array.from(actor.system.boosts, (boost) => boost.key).sort().join(),
    statuses: [...actor.statuses].sort().join(), secret: actor.system.encounter.secretArtUsed, downed: actor.system.encounter.downedThisEncounter
  });
  noWindow();
  globalThis.ui.notifications.warn = () => {};
  let checked = 0;
  for (const [id, effect] of Object.entries(ABILITY_EFFECTS)) {
    const own = effect.selfDamage || ["heal", "tempHp", "gain"].some((key) => effect[key] && effect[key].who !== "target") || effect.effects?.some((entry) => entry.who === "self");
    if (!own || id.startsWith("monster") || effect.attack?.count === "@x") continue;
    for (const start of [{}, { "system.hp.value": 5, "system.ap.value": 4, "system.rp.value": 5, "system.mana.value": 8 }]) {
      const actor = creature({ system: HERO });
      actor.source.ap.value = actor.system.ap.max; actor.source.rp.value = actor.system.rp.max; actor.source.mana.value = actor.system.mana.max;
      actor.prepare();
      await actor.update(start);
      await actor.addBoost({ key: "old", name: "old", until: "encounter", changes: {}, tempHp: 3, tempBefore: 0 });
      await actor.update({ "system.hp.temp": 3 });
      const [item] = give(actor, [ALL.get(id)]);
      let record = null;
      item._attachRefund = async (_message, value) => { record = value; };
      const before = numbers(actor);
      const result = await use(item);
      if (result.ok === false || result.reason) continue;
      known.set(actor.uuid, actor); known.set(item.uuid, item);
      await refundAbilityUse({ getFlag: () => record, setFlag: async (_scope, _flag, value) => { record = value; } });
      assert.deepEqual(numbers(actor), before, id);
      checked += 1;
    }
  }
  assert.ok(checked > 50, String(checked));
});

test("a hand-made formula with a dotted name still passes the damage check", async () => {
  setting();
  const actor = creature({ system: HERO });
  const data = structuredClone(ALL.get("ability--magic-missile"));
  Object.assign(data.system, { hasAttack: true, damageFormula: "2d6 + @stats.power.total", stableId: "" });
  const [item] = give(actor, [data]);
  know(actor, item);
  const verified = await legitimateAttackProfile({ attack: { actorUuid: actor.uuid, sourceUuid: item.uuid, sourceKind: "item", attackType: "light" }, RollClass: TestRoll });
  assert.equal(verified.ceiling, 16);
});
