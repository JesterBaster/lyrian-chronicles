import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";

/** What using a consumable really does, and the fixes from the 0.6.69 showcase. */
const { LYRIAN, LyrianActor, PACKS, find, itemData, owns, restore } = await harness();
test.after(restore);
const { convertOfficialEquipment } = await import("../module/rules/equipment-import.mjs");
const { CONSUMABLE_EFFECTS, boostTotals, consumableEffect, consumableKey, endBoosts, withBoost } =
  await import("../module/rules/consumable-effects.mjs");
const { HeldRender } = await import("../module/rules/held-render.mjs");
const { classPassiveRows, poolPoints, withPoolPoints } = await import("../module/rules/class-passives.mjs");
const { requirementText } = await import("../module/rules/requirements.mjs");
const { collectActorProficiencies } = await import("../module/rules/proficiencies.mjs");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const LANG = JSON.parse(read("lang/en.json"));

/** Somebody with consumables in the bag, and the cards they posted. */
function drinker(...names) {
  const actor = new LyrianActor({
    items: names.map((name) => convertOfficialEquipment(structuredClone(find("consumables", name))))
  });
  actor.statuses = new Set();
  actor.toggleStatusEffect = async (id, { active }) => { actor.statuses[active ? "add" : "delete"](id); };
  globalThis.game.settings = { get: () => true };
  globalThis.game.combat = null;
  globalThis.game.user.targets = new Set();
  const cards = [];
  for (const item of actor.items) {
    item.postToChat = async (data) => { cards.push(data); };
    item.delete = async () => { actor.items.delete(item.id); };
  }
  const use = async (name) => {
    await actor.update({ "system.ap.value": 4 });
    return actor.useConsumable(owns(actor, name)[0].id);
  };
  return { actor, cards, use };
}

test("every effect belongs to a consumable that ships, and says when it ends", () => {
  const keys = new Set(PACKS.consumables.map((entry) => consumableKey(entry)).filter(Boolean));
  assert.deepEqual(Object.keys(CONSUMABLE_EFFECTS).filter((key) => !keys.has(key)), []);
  for (const [key, effect] of Object.entries(CONSUMABLE_EFFECTS)) {
    for (const lasting of [effect.lasting, effect.throw?.lasting].filter(Boolean)) {
      assert.ok(LANG[`LYRIAN.Consumable.Until.${lasting.until}`], key);
      for (const change of Object.keys(lasting).filter((name) => !["until", "stack", "regen"].includes(name))) {
        assert.ok(LANG[`LYRIAN.Consumable.Change.${change}`], `${key}: ${change}`);
      }
    }
    if (effect.throw?.condition) assert.ok(LYRIAN.statusEffects.some((status) => status.id === effect.throw.condition), key);
  }
});

test("the numbers are the ones the rulebook text gives", () => {
  const text = (key) => {
    const entry = PACKS.consumables.find((candidate) => consumableKey(candidate) === key);
    return JSON.stringify(entry.system).replace(/<[^>]*>/g, " ");
  };
  for (const [key, effect] of Object.entries(CONSUMABLE_EFFECTS)) {
    const numbers = [effect.heal, effect.tempHp, effect.trueDamage, effect.loseHp, effect.throw?.damage, effect.lasting?.movement, effect.lasting?.speed]
      .filter(Boolean);
    for (const number of numbers) assert.match(text(key), new RegExp(`\\b${number}`), `${key}: ${number}`);
  }
});

test("a Healing Potion heals 15, never past the maximum, and is used up", async () => {
  const { actor, cards, use } = drinker("Healing Potion");
  const { max } = actor.system.hp;
  await actor.update({ "system.hp.value": max - 20 });
  await use("Healing Potion");
  assert.equal(actor.system.hp.value, max - 5);
  assert.equal(cards[0].used, true);
  assert.match(String(cards[0].results[0].value), /^15 /);
  assert.equal(owns(actor, "Healing Potion").length, 0);
});

test("a healing potion gets somebody at 0 HP back up", async () => {
  const { actor, use } = drinker("Greater Healing Potion");
  await actor.update({ "system.hp.value": -10 });
  actor.statuses.add("downed");
  await use("Greater Healing Potion");
  assert.equal(actor.system.hp.value, 20);
  assert.equal(actor.statuses.has("downed"), false);
});

test("a shield is gone at the next turn, and other temporary HP is not", async () => {
  const { actor, use } = drinker("Shielding Potion");
  await actor.update({ "system.hp.temp": 6 });
  await use("Shielding Potion");
  assert.equal(actor.system.hp.temp, 15);
  await actor.refreshTurn();
  assert.equal(actor.system.hp.temp, 6);
  assert.deepEqual(Array.from(actor.system.boosts), []);
});

test("an elixir costs 11 true damage and lasts until the encounter ends", async () => {
  const { actor, use } = drinker("Reaper Elixir");
  const [hp, power] = [actor.system.hp.max, actor.system.stats.power.total];
  await actor.update({ "system.hp.value": hp, "system.hp.temp": 5 });
  await use("Reaper Elixir");
  assert.equal(actor.system.hp.value, hp - 11, "true damage goes past temporary HP");
  assert.equal(actor.system.stats.power.total, power + 1);
  await actor.refreshTurn();
  assert.equal(actor.system.stats.power.total, power + 1);
  await actor.endBoosts("encounter");
  assert.equal(actor.system.stats.power.total, power);
});

test("a second Bear Elixir is refused before it is paid for", async () => {
  const { actor, use } = drinker("Bear Elixir");
  await owns(actor, "Bear Elixir")[0].update({ "system.quantity": 2 });
  await actor.update({ "system.hp.value": actor.system.hp.max, "system.rp.value": 0 });
  const { max } = actor.system.rp;
  await use("Bear Elixir");
  assert.deepEqual([actor.system.rp.max, actor.system.rp.value], [max + 1, 1]);
  const hp = actor.system.hp.value;
  await use("Bear Elixir");
  assert.equal(actor.system.hp.value, hp);
  assert.equal(actor.system.ap.value, 4);
  assert.equal(owns(actor, "Bear Elixir")[0].system.quantity, 1);
});

test("Blood Elixir takes 15 off current and maximum HP until a rest", async () => {
  const { actor, use } = drinker("Blood Elixir");
  const { max } = actor.system.hp;
  await actor.update({ "system.hp.value": max, "system.mana.value": 0 });
  await use("Blood Elixir");
  assert.deepEqual([actor.system.hp.value, actor.system.hp.max, actor.system.mana.value], [max - 15, max - 15, 3]);
  globalThis.ChatMessage = { create: async () => ({}), getSpeaker: () => ({}) };
  await actor.takeRest();
  assert.deepEqual([actor.system.hp.value, actor.system.hp.max], [max, max]);
});

test("a Speed Potion ends with the turn", async () => {
  const { actor, use } = drinker("Speed Potion", "Greater Speed Potion");
  const { total } = actor.system.movement;
  await use("Speed Potion");
  assert.equal(actor.system.movement.total, total + 20);
  await use("Greater Speed Potion");
  assert.equal(actor.system.movement.total, total + 50, "the same effect: the higher number only");
  await actor.endBoosts("turnEnd");
  assert.equal(actor.system.movement.total, total);
});

test("poison needs a weapon to go on, and asks before it is paid for", async () => {
  const name = PACKS.consumables.find((entry) => consumableEffect(entry)?.poison).name;
  const { actor, use, cards } = drinker(name);
  await use(name);
  assert.equal(cards.length, 0);
  assert.equal(actor.system.ap.value, 4);
  assert.equal(owns(actor, name).length, 1);
});

test("effects of one kind don't add up, and others do", () => {
  const boost = (key, stack, changes, until = "encounter") => ({ key, stack, changes, until });
  // "A +2 Power increase is considered the same effect as +1 Power increase."
  assert.equal(boostTotals([boost("a", "a", { power: 1 }), boost("b", "b", { power: 2 })]).power, 2);
  assert.equal(boostTotals([boost("a", "a", { power: 2 }), boost("b", "b", { power: -1 })]).power, 1, "a loss is another effect");
  const stagger = { key: "s", condition: "stagger", value: 2, until: "manual" };
  assert.equal(boostTotals([stagger, boost("g", "g", { evasion: -3 })]).evasion, -5, "a named condition is another effect too");
  assert.equal(boostTotals([boost("a", "same", { movement: 20 }), boost("b", "same", { movement: 50 })]).movement, 50);
  assert.equal(withBoost([boost("a", "a", {})], boost("a", "a", { power: 1 })).length, 1);
  assert.equal(endBoosts([boost("a", "a", {}, "manual"), boost("b", "b", {}, "turnEnd")], "rest").kept.length, 1);
});

test("a class bonus is spent a point at a time and never past its size", () => {
  assert.deepEqual(withPoolPoints([], 5, "skills.magic", 1), ["skills.magic", "", "", "", ""]);
  assert.deepEqual(withPoolPoints(["a", "b"], 3, "b", 9), ["a", "b", "b"]);
  assert.deepEqual(withPoolPoints(["a", "", "b", "a"], 5, "a", -1), ["a", "b", "", "", ""]);
  assert.deepEqual(withPoolPoints(["a"], 2, "b", -1), ["a", ""]);
  const data = itemData("classes", "Rogue");
  Object.assign(data.system, { abilitiesUnlocked: 1, choices: { key0: ["skills.roguecraft", "skills.roguecraft"] } });
  const actor = new LyrianActor({ items: [data] });
  const row = classPassiveRows([...actor.items].find((item) => item.type === "class")).find((entry) => entry.key === "key0");
  assert.deepEqual([row.pool.left, row.pool.picked[0].points], [3, 2]);
  assert.ok(!row.pool.more.some((option) => option.value === "skills.roguecraft"));
});

test("a redraw waits for an open list, and then happens once", async () => {
  let open = true;
  const drawn = [];
  const held = new HeldRender({ rendered: true, element: { querySelector: () => (open ? {} : null) } }, (options) => drawn.push(options));
  held.render({ parts: ["main"] });
  held.render({ parts: ["header"] });
  assert.equal(drawn.length, 0);
  open = false;
  await new Promise((resolve) => { setTimeout(resolve, 150); });
  assert.deepEqual(drawn, [{ parts: ["main", "header"] }]);
  held.render({ force: true });
  assert.equal(drawn.length, 2);
  // A browser that doesn't know ":open" draws at once.
  const old = new HeldRender({ rendered: true, element: { querySelector() { throw new Error("syntax"); } } }, () => drawn.push("old"));
  old.render();
  assert.equal(drawn.at(-1), "old");
});

test("a proficiency somebody has already can't be picked twice", () => {
  const actor = new LyrianActor({ items: [itemData("races", "Human")] });
  const before = collectActorProficiencies(actor);
  const choice = before.sources.flatMap((source) => source.choices).find((entry) => entry.slots[0].options.length > 1);
  if (!choice) return;
  const owned = new Set(before.groups[choice.kind].map((entry) => entry.key));
  for (const option of choice.slots[0].options.filter((entry) => !entry.selected)) {
    assert.equal(option.taken, owned.has(option.value.toLowerCase()), option.value);
  }
});

test("a requirement is shown as words, and not at all when there is none", () => {
  assert.equal(requirementText("<p>-</p>"), "");
  assert.equal(requirementText("None."), "");
  assert.equal(requirementText("<p>Must be the target of an attack</p>"), "Must be the target of an attack");
});

test("the hit is shown before what it caused", () => {
  const source = read("module/lyrian.mjs");
  assert.match(source, /fallenLater: true/);
  assert.ok(source.indexOf("critBlocked: Boolean(blockRoll)") < source.lastIndexOf("result.fallen"));
});

test("a character that starts with nothing typed in starts at full HP", async () => {
  const actor = new LyrianActor();
  const set = {};
  actor.updateSource = (changes) => Object.assign(set, changes);
  Object.getPrototypeOf(LyrianActor.prototype)._preCreate ??= async () => {};
  await actor._preCreate({}, {}, {});
  assert.equal(set["system.hp.value"], actor.system.hp.max);
  Object.keys(set).forEach((key) => delete set[key]);
  await actor._preCreate({ system: { hp: { value: 3 } } }, {}, {});
  assert.equal("system.hp.value" in set, false);
});

/* ---- Found in review ------------------------------------------------------ */

test("a second shield does not make the first one permanent", async () => {
  const { actor, use } = drinker("Shielding Potion", "Greater Shielding Potion");
  await use("Shielding Potion");
  await use("Greater Shielding Potion");
  assert.equal(actor.system.hp.temp, 30);
  await actor.refreshTurn();
  assert.equal(actor.system.hp.temp, 0);
  const other = drinker("Shielding Potion");
  await other.use("Shielding Potion");
  await other.actor.update({ "system.hp.temp": 30 });
  await other.actor.refreshTurn();
  assert.equal(other.actor.system.hp.temp, 30, "more than the shield gave came from elsewhere");
});

test("Blood Elixir can down somebody, and the card for it comes after the elixir's", async () => {
  const { actor, cards, use } = drinker("Blood Elixir");
  globalThis.ChatMessage = { create: async () => { cards.push("downed"); }, getSpeaker: () => ({}) };
  globalThis.foundry.applications.handlebars ??= {};
  globalThis.foundry.applications.handlebars.renderTemplate = async () => "";
  await actor.update({ "system.hp.value": 10 });
  await use("Blood Elixir");
  assert.equal(actor.system.hp.value, -5);
  assert.ok(actor.statuses.has("downed"));
  assert.equal(cards.length, 2);
  assert.equal(cards[1], "downed");
});

test("poison goes on the weapon in hand and wears off after the fight", async () => {
  const name = PACKS.consumables.find((entry) => consumableEffect(entry)?.poison?.hits === 2).name;
  const { actor, use } = drinker(name);
  const [weapon] = await actor.createEmbeddedDocuments("Item", [convertOfficialEquipment(structuredClone(PACKS.weapons[0]))]);
  await weapon.update({ "system.equipped": true });
  await use(name);
  assert.deepEqual([weapon.system.poison.name, weapon.system.poison.hitsRemaining], [name, 2]);
  await actor.clearPoisons();
  assert.equal(weapon.system.poison.name, "");
});

test("points in a skill the class doesn't offer don't block the pool", () => {
  const data = itemData("classes", "Rogue");
  Object.assign(data.system, { abilitiesUnlocked: 1, choices: { key0: ["skills.bogus", "skills.roguecraft"] } });
  const actor = new LyrianActor({ items: [data] });
  assert.deepEqual(poolPoints([...actor.items][0], "key0"), ["skills.roguecraft"]);
});

test("glue and oil reach a monster's printed attacks", () => {
  assert.match(read("module/documents/actor.mjs"), /injuryPenalty\?\.accuracy\) \|\| 0\)\s+\+ \(Number\(this\.system\.boost\?\.accuracy\)/);
});

test("a mortally wounded character's effects vanish at the start of their turn", async () => {
  const { actor, use } = drinker("Axolotl Elixir");
  await actor.update({ "system.hp.value": actor.system.hp.max });
  await use("Axolotl Elixir");
  assert.equal(actor.system.boosts.length, 1);
  await actor.update({ "system.hp.value": -100 });
  actor.statuses.add("mortalWound");
  await actor.refreshTurn();
  assert.equal(actor.system.boosts.length, 0);
  assert.equal(actor.system.hp.value, -100);
});
