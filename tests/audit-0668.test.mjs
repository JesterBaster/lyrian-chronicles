import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";

/** The bugs the audit of 0.6.68 found. */
const { LyrianActor, PACKS, action, evaluateItemRequirements, find, finish, itemData, owns, restore, wizard } = await harness();
test.after(restore);
const { convertOfficialEquipment } = await import("../module/rules/equipment-import.mjs");
const { abilityFamily, usedThisRound } = await import("../module/rules/ability-sections.mjs");
const { actorTransactionSnapshot, byText, selectActionAuthority } = await import("../module/rules/action-transactions.mjs");
const { applyCraftAction, canUseCraftAction, newCraftSession } = await import("../module/rules/crafting-session.mjs");
const { craftSkillFor, isAlchemyOutput, resolveCraftOutput } = await import("../module/rules/crafting.mjs");
const { offeredPrice, sellableItems, shopStock } = await import("../module/rules/shop.mjs");
const { carrierLoad } = await import("../module/rules/carriers.mjs");
const { downedTransition } = await import("../module/rules/damage.mjs");
const { adjustResourcePool } = await import("../module/rules/resource-utils.mjs");
const { pendingMigrationVersions } = await import("../module/rules/versioning.mjs");
const { skillCapViolations } = await import("../module/rules/skill-caps.mjs");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const gear = (pack, name) => convertOfficialEquipment(structuredClone(find(pack, name)));
const hero = (...items) => new LyrianActor({ items: items.flat() });
const classAt = (name, level = 1, choices = {}) => {
  const data = itemData("classes", name);
  Object.assign(data.system, { abilitiesUnlocked: level, choices });
  return data;
};
const status = async (actor, name) => (await evaluateItemRequirements(actor, { ...find("classes", name), type: "class" })).status;

/* ---- Playing -------------------------------------------------------------- */

test("ids sort the same for everyone, whatever language their browser is in", () => {
  assert.deepEqual(["b", "Y", "a", "I", "B"].sort(byText), ["B", "I", "Y", "a", "b"]);
  assert.equal(selectActionAuthority([{ id: "b", active: true, isGM: true }, { id: "Y", active: true, isGM: true }]).id, "Y");
  assert.doesNotMatch(read("module/rules/action-transactions.mjs").replace(/\/\*[\s\S]*?\*\//g, ""), /localeCompare/);
  assert.equal(typeof (actorTransactionSnapshot ?? (() => "")), "function");
});

test("damage temporary HP takes is still damage dealt, and Guard never stops more than the attack", async () => {
  const actor = hero();
  actor.toggleStatusEffect = async () => {};
  actor.statuses = new Set();
  globalThis.game.settings = { get: () => true };
  await actor.update({ "system.hp.value": 50, "system.hp.temp": 10 });
  const guard = actor.system.guard;
  const hit = await actor.applyDamage(guard + 6);
  assert.deepEqual([hit.dealt, hit.absorbed, hit.applied, hit.guardUsed], [6, 6, 0, guard]);
  assert.equal(actor.system.hp.value, 50);
  const scratch = await actor.applyDamage(1);
  assert.deepEqual([scratch.dealt, scratch.guardUsed], [1, 0]);
  const blocked = await actor.applyDamage(2, { defence: "block" });
  assert.deepEqual([blocked.dealt, blocked.guardUsed], [0, 2]);
});

test("someone put at 0 HP by hand is downed by the next hit, once", () => {
  assert.equal(downedTransition({ previous: 0, hp: -4, max: 50, marked: false }).downed, true);
  assert.equal(downedTransition({ previous: 0, hp: -4, max: 50, marked: true }).downed, false);
  assert.equal(downedTransition({ previous: 10, hp: 0, max: 50 }).downed, true);
});

test("an upgraded ability and its base share one use a round", () => {
  assert.equal(abilityFamily("Fireball II"), abilityFamily("Fireball"));
  assert.notEqual(abilityFamily("Vampire Bite"), abilityFamily("Vampire"));
  const spell = (id, name, used = false) => ({ id, name, type: "ability", system: { usedThisRound: used } });
  const items = [spell("1", "Fireball", true), spell("2", "Fireball II"), spell("3", "Ice Lance")];
  assert.equal(usedThisRound(items[1], items), true);
  assert.equal(usedThisRound(items[2], items), false);
  // A class's key ability has the name of an ability it teaches.
  const key = { id: "k", name: "Jump", type: "ability", system: { stableId: "key-ability--jump", usedThisRound: true } };
  const jump = { id: "j", name: "Jump", type: "ability", system: { stableId: "ability--jump", usedThisRound: false } };
  assert.equal(usedThisRound(jump, [key, jump]), false);
  jump.system.usedThisRound = true;
  key.system.usedThisRound = false;
  assert.equal(usedThisRound(key, [key, jump]), false);
});

test("the encounter's end is announced once it has ended, and frees every ability", async () => {
  const ended = [];
  globalThis.Combatant = class {};
  globalThis.Combat = class {
    constructor(combatants) { Object.assign(this, { round: 2, combatants }); }
    _onDelete() { ended.push("deleted"); }
  };
  const { LyrianCombat } = await import("../module/documents/combat.mjs");
  assert.equal(Object.hasOwn(LyrianCombat.prototype, "endCombat"), false, "core asks first");
  globalThis.ChatMessage = { create: async () => { ended.push("said"); } };
  const actor = { isOwner: true, clearRoundLocks: async () => { ended.push("freed"); } };
  const combat = new LyrianCombat([{ actor }, { actor }]);
  combat._onDelete({}, "somebody else");
  combat._onDelete({}, globalThis.game.user.id);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(ended, ["deleted", "deleted", "said", "freed"]);
  // Two tokens of a latecomer added together, then one taken out and put back.
  let started = 0;
  const late = { id: "late", actor: { uuid: "Actor.late", startEncounter: async () => { started += 1; } } };
  const fight = new LyrianCombat([late, { ...late, id: "late2" }]);
  const flags = {};
  fight.getFlag = (_scope, name) => flags[name];
  fight.setFlag = async (_scope, name, value) => { flags[name] = value; };
  await Promise.all(fight.combatants.map((combatant) => fight.welcome(combatant)));
  await fight.welcome(late);
  assert.deepEqual([started, flags.joined], [1, ["Actor.late"]]);
  const waiting = new LyrianCombat([late]);
  waiting.round = 0;
  await waiting.welcome(late);
  assert.equal(started, 1);
});

test("the minus button never heals somebody far below zero", () => {
  assert.equal(adjustResourcePool({ value: -60, temp: 0 }, -5, { floor: -50 }).value, -60);
  assert.equal(adjustResourcePool({ value: -48, temp: 0 }, -5, { floor: -50 }).value, -50);
});

/* ---- Items ---------------------------------------------------------------- */

test("a weapon with its crit box cleared crits on a 20", () => {
  const data = gear("weapons", "Axe (One-Handed)");
  data.system.critThreshold = null;
  const [sword] = [...hero(data).items];
  assert.equal(sword.system.effectiveCrit, 20);
});

test("a Shock Stick and a Stun Gun deal lightning to anyone trained in any melee weapon or firearm", () => {
  const proficient = (name, weapons) => {
    const actor = hero(gear("artifices", name));
    actor.source.proficiencies = { ...actor.source.proficiencies, weapons };
    actor.prepare();
    return owns(actor, name)[0].system;
  };
  assert.equal(proficient("Shock Stick", ["Axe"]).proficient, true);
  assert.equal(proficient("Shock Stick", ["Bow"]).proficient, false);
  assert.equal(proficient("Shock Stick", []).proficient, false);
  assert.equal(proficient("Stun Gun", ["Shotgun"]).proficient, true);
  assert.equal(proficient("Stun Gun", ["Axe"]).proficient, false);
  assert.deepEqual([proficient("Shock Stick", []).damageType, proficient("Shock Stick", []).isRanged], ["lightning", false]);
});

test("a Refractor Gun weighs and costs its musket too, and a Shell Converter counts as a kit", () => {
  const gun = gear("artifices", "Refractor Gun").system;
  assert.deepEqual([gun.burden, gun.value], [2, 2000]);
  assert.equal(gear("artifices", "Adjustable Lens Refractor Gun").system.value, 4000);
  assert.equal(gear("artifices", "Shell Converter").system.isKit, true);
});

test("an Adventurer's Kit holds 5 burden of adventuring gear, but no kits", () => {
  const torches = gear("gear-kits", "Torch");
  Object.assign(torches.system, { quantity: 6, inCarrier: 6 });
  const actor = hero(gear("gear-kits", "Adventurer's Kit"), torches);
  assert.equal(actor.system.burden, 1 + 6 - 5);
  const stored = gear("gear-kits", "Adventurer's Kit");
  stored.system.stored = true;
  assert.equal(carrierLoad(hero(stored, torches).items).saved, 0);
});

/** An item with a Mod in it. */
function fitted(hostData, modName) {
  const actor = hero(hostData);
  const [host] = [...actor.items];
  const file = ["01", "02", "03", "04", "05", "06", "07", "08"].map((n) => JSON.parse(read(`content/mods-${n}.json`))).flat()
    .find((entry) => entry.name === modName);
  const mod = { id: "mod", name: modName, type: "gear", system: { ...file.system, quantity: 1 }, flags: {
    "lyrian-chronicles": { installedMod: { targetItemId: host.id, stableId: file.system.stableId } }
  } };
  mod.getFlag = (scope, key) => mod.flags[scope]?.[key];
  return { actor, host, mod, items: [host, mod] };
}

test("burden and speed Mods count", async () => {
  const { wearerModTotals } = await import("../module/rules/mod-effects.mjs");
  const totals = (data, name) => {
    const { host, items } = fitted(data, name);
    return wearerModTotals({ items, activeHostIds: new Set([host.id]) }).totals;
  };
  const shield = gear("armor-shields", "Shield");
  assert.equal(totals(shield, "Tower Shield").burden, 1);
  assert.equal(totals(gear("weapons", "Axe (One-Handed)"), "Versatile").burden, 1);
  assert.equal(totals(gear("artifices", "Blaster Weapon"), "Lightweight").burden, -1);
  assert.equal(totals(gear("armor-shields", "Armor (Clothing)"), "Cloud Robes").speed, 5);
});

test("a shop counts the Mods in what it buys and sells, and says how many", () => {
  const { host, mod, items } = fitted(gear("weapons", "Katana (One-Handed)"), "Perfect Edge");
  const each = Number(mod.system.craftingPoints) * 25;
  assert.ok(each > 0);
  const shop = { open: true, buys: true, sellPercent: 100, buyPercent: 50 };
  const bare = offeredPrice(host, shop);
  const [row] = sellableItems(items, shop);
  assert.deepEqual([row.mods, row.price], [1, bare + Math.floor(each / 2)]);
  assert.equal(shopStock(items, shop)[0].price, bare * 2 + each);
  // Bought at the GM's own low price, it doesn't sell back for more.
  host.flags["lyrian-chronicles"].shopPrice = 300;
  const mine = { ...host, id: host.id, flags: { "lyrian-chronicles": { ...host.flags["lyrian-chronicles"], shopPrice: undefined } } };
  assert.equal(offeredPrice(mine, shop, items, [mine, mod]), 300);
});

test("a craft copies one of an item, not the stack, and knows alchemy and its skill", () => {
  const potion = gear("consumables", "Healing Potion");
  Object.assign(potion.system, { quantity: 10, inCarrier: 2 });
  const { data } = resolveCraftOutput({ base: { toObject: () => structuredClone(potion) } });
  assert.deepEqual([data.system.quantity, data.system.inCarrier], [1, 0]);
  const katana = gear("weapons", "Katana (One-Handed)");
  katana.system.equipped = true;
  assert.equal(resolveCraftOutput({ base: { toObject: () => structuredClone(katana) } }).data.system.equipped, false);
  assert.deepEqual([isAlchemyOutput(potion), isAlchemyOutput(katana)], [true, false]);
  assert.deepEqual([craftSkillFor(potion), craftSkillFor(find("weapons", "Katana (One-Handed)")), craftSkillFor(find("weapons", "Bow (Two-Handed)"))],
    ["alchemist", "blacksmith", "carpenter"]);
});

test("a class's own crafting ability can be typed in, but not for free as the first action", () => {
  let session = newCraftSession({ requiredPoints: 30, craftingDice: 3 });
  session = applyCraftAction(session, "otherAbility", { dice: 0, points: 12 }).session;
  assert.deepEqual([session.points, session.diceSpent], [12, 1]);
  session = applyCraftAction(session, "otherAbility", { dice: 0, points: 5 }).session;
  assert.deepEqual([session.points, session.diceSpent], [17, 1]);
  assert.equal(canUseCraftAction(session, "otherAbility", { dice: 3 }).reason, "dice");
});

/* ---- Startup -------------------------------------------------------------- */

test("one GM fills the packs and migrates, and the misnumbered beta is where it really was", () => {
  const ready = read("module/lyrian.mjs");
  const start = ready.indexOf("if (prepared || game.users.activeGM?.id !== game.user.id || isStaleBuild(");
  assert.ok(start > 0 && ready.indexOf("await seedSystemPacks()") > start && ready.indexOf("await runMigrations(") > start);
  assert.deepEqual(pendingMigrationVersions("0.7.0-beta", "0.6.69", ["0.6.10", "0.6.25", "0.6.67"]), ["0.6.25", "0.6.67"]);
  assert.deepEqual(pendingMigrationVersions("0.6.40", "0.6.69", ["0.6.25", "0.6.67"]), ["0.6.67"]);
});

/* ---- Characters ----------------------------------------------------------- */

const pick = (run, name, on = true) => run.input("classPick", find("classes", name)._id, on);
const level = (run, name, value) => run.input(`classLevel.${find("classes", name)._id}`, String(value));
const settled = (actor) => [actor.system.exp.total, actor.system.exp.spent, actor.system.exp.available];

test("a class or breakthrough deleted on the sheet isn't charged for again by a rerun", async () => {
  const first = wizard();
  level(first, "Fighter", 3);
  const kit = find("breakthroughs", "Kit Expert");
  first.state.breakthroughIds = [kit._id];
  const actor = await finish(first);
  await actor.deleteEmbeddedDocuments("Item", [owns(actor, "Fighter")[0].id, owns(actor, "Kit Expert")[0].id]);
  const again = wizard(actor);
  pick(again, "Fighter", false);
  pick(again, "Rogue");
  level(again, "Rogue", 8);
  await finish(again);
  assert.deepEqual(settled(actor), [800, 800, 0]);
});

test("a rerun keeps EXP spent on other things, also when the breakthroughs carry no mark", async () => {
  const first = wizard();
  first.state.breakthroughIds = [find("breakthroughs", "Kit Expert")._id];
  const actor = await finish(first);
  await owns(actor, "Kit Expert")[0].update({ "flags.lyrian-chronicles.creationPick": undefined });
  delete actor.flags["lyrian-chronicles"].characterCreation.breakthroughPaid;
  const spent = actor.system.exp.spent;
  await actor.update({ "system.exp.total": actor.system.exp.total + 200, "system.exp.spent": spent + 200 });
  await finish(Object.assign(wizard(actor), {}));
  assert.equal(actor.system.exp.spent, spent + 200);
});

test("a class unlocked in play and then picked costs its Interlude Point once", async () => {
  const actor = await finish(wizard());
  assert.equal(actor.system.interlude.points, 2);
  await actor.createEmbeddedDocuments("Item", [classAt("Mage")]);
  await actor.update({ "system.interlude.points": 1 });
  const again = wizard(actor);
  pick(again, "Mage");
  await finish(again);
  assert.equal(actor.system.interlude.points, 1);
});

test("points of a class being dropped don't stop a rerun", async () => {
  const { isGM } = globalThis.game.user;
  globalThis.game.user.isGM = false;
  try {
    const first = wizard();
    pick(first, "Fighter", false);
    pick(first, "Rogue");
    level(first, "Rogue", 3);
    const actor = await finish(first);
    await owns(actor, "Rogue")[0].update({
      "system.choices.key0": Array(5).fill("skills.roguecraft"), "system.choices.skills0": Array(5).fill("skills.roguecraft")
    });
    const again = wizard(actor);
    pick(again, "Rogue", false);
    pick(again, "Fighter");
    again.state.skillSpend = { roguecraft: 10 };
    await finish(again);
    assert.equal(actor.system.skills.roguecraft.points ?? 0, 0);
    assert.equal(actor.system.skills.roguecraft.rank, 10);
  } finally {
    globalThis.game.user.isGM = isGM;
  }
});

test("a Nio has Stoneskin's numbers, and the wizard shows them", async () => {
  const nio = hero(itemData("races", "Nio")).system;
  const oni = hero(itemData("races", "Oni")).system;
  assert.deepEqual([nio.guard - oni.guard, nio.blockGuard - oni.blockGuard, nio.evasion - oni.evasion, nio.dodgeEvasion - oni.dodgeEvasion],
    [1, 4, -2, -2]);
  const run = wizard();
  run.input("raceId", find("races", find("races", "Nio").system.primaryRace)._id);
  run.input("ancestryId", find("races", "Nio")._id);
  const shown = Object.fromEntries((await run.app._prepareContext()).preview.map((entry) => [entry.label.split(".").at(-1), entry.value]));
  const actor = await finish(run);
  assert.deepEqual([shown.Guard, shown.Evasion], [actor.system.guard, actor.system.evasion]);
});

test("Dragoon, Thief, Mist Veil Elegy and Trickster ask for what they need", async () => {
  const run = wizard();
  const locked = async (name) => (await run.app._prepareContext()).classGroups.flatMap((group) => group.classes)
    .find((entry) => entry.name === name).requirementLocked;
  for (const name of ["Dragoon", "Thief", "Mist Veil Elegy"]) assert.equal(await locked(name), true, name);
  assert.equal(await status(hero(), "Thief"), "fail");
  assert.notEqual(await status(hero(itemData("races", "Rabbitfolk")), "Thief"), "fail");
  const lancer = [classAt("Fighter", 8), classAt("Lancer", 8)];
  assert.equal(await status(hero(lancer), "Dragoon"), "fail", "a Lancer still needs Jumping or to be a Jiangshi");
  assert.equal(await status(hero(itemData("races", "Jiangshi"), lancer), "Dragoon"), "pass");
  const jumper = hero(lancer);
  jumper.source.skills.athletics.expertises = [{ name: "Jump", rank: 10 }];
  jumper.prepare();
  assert.equal(await status(jumper, "Dragoon"), "manual", "a hand-typed name is asked about, not refused");
  assert.equal(await status(hero(classAt("Fighter", 8), classAt("Mage", 8)), "Trickster"), "fail");
  assert.equal(await status(hero(classAt("Fighter", 8), classAt("Lancer", 8)), "Trickster"), "pass");
});

test("free classes go with the house or race that gave them, unless taken further", async () => {
  const demon = itemData("races", "Demon");
  demon.system.selectedVariant = "un";
  const actor = hero(demon);
  await actor.grantStartingClasses();
  assert.equal(owns(actor, "Maid").length, 1);
  const [race] = owns(actor, "Demon");
  await race.update({ "system.selectedVariant": "vi" });
  assert.deepEqual(await actor.revokeStartingClasses(), ["Maid"]);
  await actor.grantStartingClasses();
  await owns(actor, "Medic")[0].update({ "system.abilitiesUnlocked": 3 });
  await race.update({ "system.selectedVariant": "lu" });
  assert.deepEqual(await actor.revokeStartingClasses(), []);
});

test("a rank over the cap may always be lowered", () => {
  const system = { exp: { spent: 0 }, skills: { roguecraft: { rank: 10, points: 10 } } };
  assert.equal(skillCapViolations(system, { "system.skills.roguecraft.rank": 9 }).length, 0);
  assert.equal(skillCapViolations(system, { "system.skills.roguecraft.rank": 11 }).length, 1);
});

test("every fix with no document behind it is wired in", () => {
  const sheet = read("module/sheets/actor-sheet.mjs");
  assert.match(sheet, /if \(this\.#overSkillCap\(choiceKey, saved, values\)\) return this\.render\(\);/);
  assert.match(read("templates/item/body.hbs"), /\(eq type "monsterAbility"\)\}\}\s+<div class="lyr-field-grid">\s+<label>\{\{localize "LYRIAN\.UI\.Timing"\}\}/);
  assert.match(read("templates/chat/result-card.hbs"), /LYRIAN\.Result\.TempHp/);
  assert.match(read("module/apps/shop.mjs"), /secrets: game\.user\.isGM/);
  assert.equal(typeof action, "function");
  assert.ok(PACKS.artifices.length);
});
