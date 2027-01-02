import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFoundryStub, makeActor, makeItem } from "./fixtures/foundry-stub.mjs";

/** The 0.6.64 audit: combat, trading, seeding and migration findings. */
test.after(installFoundryStub());

const { LYRIAN } = await import("../module/config.mjs");
const { LyrianCharacter } = await import("../module/data/actor.mjs");
const { LyrianWeapon } = await import("../module/data/item.mjs");
const { resolveDefence } = await import("../module/rules/defence-resolution.mjs");
const { dualWieldApSaved, dualWieldFollowUp, dualWieldHands } = await import("../module/rules/dual-wield.mjs");
const { equippedWeaponSlots } = await import("../module/rules/weapon-slots.mjs");
const { refundUpdates } = await import("../module/rules/ability-refund.mjs");
const { legitimateAttackProfile } = await import("../module/rules/attack-verification.mjs");

const weapon = (system) => makeItem(LyrianWeapon, { type: "weapon", name: "W", system: { hands: "one", ...system } });

test("a weapon you are not proficient in is an improvised one without group bonuses", () => {
  const katana = weapon({ group: "katana", hands: "two", proficient: false });
  const actor = makeActor(LyrianCharacter, { type: "character", items: [katana] });
  assert.equal(katana.system.effectiveCrit, 20);
  assert.deepEqual(katana.system.getDamageFormula("heavy", 5), { formula: "2d6", flat: 5 });
  // Learning it afterwards is enough; the item is not prepared again.
  actor.system.proficiencies.weapons = ["Katana"];
  katana.system.proficient = true;
  assert.equal(katana.system.effectiveCrit, 19);
  assert.deepEqual(katana.system.getDamageFormula("heavy", 5), { formula: "5d6", flat: 10 });
  const polearm = weapon({ group: "polearm", hands: "two", proficient: false });
  assert.equal(polearm.system.range, LYRIAN.meleeRange);
});

test("Lock On ignores the dodge bonus and Trick Attack doubles the RP", () => {
  const dodge = { defence: "dodge", attackTotal: 18, dodgeEvasion: 25, evasion: 12 };
  assert.deepEqual(resolveDefence(dodge), { hits: false, rpCost: 1, reason: "dodged" });
  assert.equal(resolveDefence({ ...dodge, lockOn: true }).hits, true);
  assert.equal(resolveDefence({ ...dodge, trickAttack: true }).rpCost, 2);
  assert.equal(resolveDefence({ defence: "block", trickAttack: true }).rpCost, 2);
  assert.equal(resolveDefence({ originalHit: true, trickAttack: true }).rpCost, 0);
});

test("a multi-attack does not charge for the free off-hand swing", () => {
  const equipment = { mainHand: { id: "a" }, offHand: { id: "b" }, dualWielding: true };
  const saved = (weaponId, attacks, turn = {}) => dualWieldApSaved({ attacks, weaponId, equipment, turn });
  assert.equal(saved("b", ["light"], { dualWieldOpenerId: "a" }), 1);
  assert.equal(saved("b", ["light", "light"], { dualWieldOpenerId: "a" }), 1);
  assert.equal(saved("b", ["light"], { dualWieldOpenerId: "a", dualWieldUsed: true }), 0);
  assert.equal(saved("b", ["light"]), 0);
});

test("a Twinblade is its own pair, and two slings are not one", () => {
  const held = (...weapons) => equippedWeaponSlots(weapons.map((system, index) => ({
    id: `w${index}`, type: "weapon", system: { equipped: true, ...system }
  })));
  const twin = held({ hands: "two", group: "twinblade" });
  assert.equal(twin.held.length, 1);
  const hands = dualWieldHands(twin);
  const first = dualWieldFollowUp({ attackType: "light", weaponId: "w0", ...hands });
  assert.equal(first.free, false);
  assert.equal(dualWieldFollowUp({ attackType: "light", weaponId: "w0", ...hands, ...first }).free, true);
  assert.equal(held({ hands: "one", group: "sling" }, { hands: "one", group: "sling" }).dualWielding, false);
  assert.equal(held({ hands: "one", group: "sling" }, { hands: "one", group: "lightSword" }).dualWielding, true);
});

test("a refund never lowers a pool that is above its maximum", () => {
  const record = { pools: { mana: { temp: 0, value: 2 } } };
  assert.equal(refundUpdates(record, { mana: { value: 13, max: 11 } }).actor["system.mana.value"], 13);
  assert.equal(refundUpdates(record, { mana: { value: 10, max: 11 } }).actor["system.mana.value"], 11);
});

test("a strike is checked against the weapon that made it, held or not", async () => {
  const blade = {
    type: "weapon", uuid: "W", actor: { uuid: "A" },
    system: { getDamageFormula: () => ({ formula: "4d6", flat: 2 }) }
  };
  const ability = {
    type: "ability", uuid: "I", actor: { uuid: "A" }, system: { attackType: "heavy", usesWeapon: true, keywords: [] }
  };
  const actor = { uuid: "A", system: { stats: {}, equipment: { weapons: [] } } };
  const documents = { A: actor, W: blade, I: ability, X: { ...blade, actor: { uuid: "B" } } };
  const check = (weaponUuid) => legitimateAttackProfile({
    attack: { actorUuid: "A", sourceUuid: "I", sourceKind: "item", attackType: "heavy", weaponUuid },
    resolveUuid: async (uuid) => documents[uuid] ?? null,
    RollClass: class { constructor() { this.total = 26; } async evaluate() { return this; } }
  });
  assert.equal((await check("W"))?.ceiling, 26);
  assert.equal(await check("X"), null, "someone else's weapon proves nothing");
  assert.equal(await check("gone"), null);
});

/* ---- Trading ------------------------------------------------------------- */

async function table() {
  const actors = {};
  const actor = (id, clim, items = [], owners = []) => {
    const live = (item) => ({ ...item, toObject: () => ({ ...structuredClone(item), _id: item.id }) });
    const list = items.map(live);
    actors[id] = {
      uuid: id, id, name: id, type: "character", system: { clim }, isOwner: true,
      testUserPermission: (user) => user.isGM || owners.includes(user.id),
      items: Object.assign(list, { get: (key) => list.find((item) => item.id === key) }),
      async update(changes) { await null; if ("system.clim" in changes) this.system.clim = changes["system.clim"]; },
      async createEmbeddedDocuments(_type, data) {
        await null;
        const made = data.map((entry, index) => ({ ...structuredClone(entry), id: `${id}-${list.length + index}` }));
        list.push(...made);
        return made;
      },
      async updateEmbeddedDocuments(_type, updates) {
        for (const { _id, ...change } of updates) list.find((item) => item.id === _id).system.quantity = change["system.quantity"];
      },
      async deleteEmbeddedDocuments(_type, ids) {
        for (const key of ids) {
          const index = list.findIndex((item) => item.id === key);
          if (index < 0) throw new Error(`missing ${key}`);
          list.splice(index, 1);
        }
      }
    };
    return actors[id];
  };
  const gm = { id: "gm", isGM: true, active: true, role: 4 };
  const users = [gm, { id: "ann", active: true }, { id: "bob", active: true }];
  const sent = [];
  let listen;
  Object.assign(globalThis.game, {
    user: gm,
    users: Object.assign(users, { get: (id) => users.find((user) => user.id === id), activeGM: gm }),
    socket: { emit: (_channel, payload) => sent.push(payload), on: (_channel, handler) => { listen = handler; } }
  });
  globalThis.fromUuid = async (uuid) => actors[uuid] ?? null;
  globalThis.ChatMessage = { create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async () => "" };
  const service = await import(`../module/trade/trade-service.mjs?table=${Math.random()}`);
  service.initializeTrading();
  return { actor, actors, service, sent, hear: (payload, from) => listen({ channel: "trade", ...payload }, from) };
}
const offerOf = (give, id = "o1", to = "Bob") => ({
  id, fromUuid: "Ann", toUuid: to, give: { items: [], clim: 0, ...give }, take: { items: [], clim: 0 }
});

test("a trade settles once: the GM's leftover window cannot put it through again", async () => {
  const t = await table();
  t.actor("Ann", 500, [], ["ann"]);
  t.actor("Bob", 0, [], ["bob"]);
  const offer = offerOf({ clim: 100 });
  await t.hear({ type: "offer", offer }, "ann");
  await t.hear({ type: "settle", offer, authorityId: "gm" }, "bob");
  assert.deepEqual([t.actors.Ann.system.clim, t.actors.Bob.system.clim], [400, 100]);
  await t.service.respondToTrade(offer, true);
  await t.service.settleTrade(offer);
  assert.deepEqual([t.actors.Ann.system.clim, t.actors.Bob.system.clim], [400, 100]);
  assert.ok(t.sent.some((payload) => payload.type === "closed"));
});

test("a declined trade is over for the GM too, but only the person asked can decline it", async () => {
  const t = await table();
  t.actor("Ann", 500, [], ["ann"]);
  t.actor("Bob", 0, [], ["bob"]);
  const offer = offerOf({ clim: 100 }, "o2");
  await t.hear({ type: "offer", offer }, "ann");
  await t.hear({ type: "declined", offer }, "ann");
  await t.hear({ type: "declined", offer }, "bob");
  await t.service.respondToTrade(offer, true);
  assert.equal(t.actors.Ann.system.clim, 500);
});

test("two trades for one sword give it to one person", async () => {
  const t = await table();
  t.actor("Ann", 0, [{ id: "s", type: "weapon", name: "Sword", system: {} }], ["ann"]);
  t.actor("Bob", 0);
  t.actor("Cat", 0);
  const line = { items: [{ itemId: "s", quantity: 1 }] };
  await Promise.all([
    t.service.settleTrade(offerOf(line, "o3")), t.service.settleTrade(offerOf(line, "o4", "Cat"))
  ]);
  assert.deepEqual([t.actors.Ann.items.length, t.actors.Bob.items.length, t.actors.Cat.items.length], [0, 1, 0]);
});

test("one Mod out of a stack is one Mod", async () => {
  const t = await table();
  t.actor("Ann", 0, [{ id: "m", type: "equipment", name: "Recurve", system: { quantity: 3 } }], ["ann"]);
  t.actor("Bob", 0);
  await t.service.settleTrade(offerOf({ items: [{ itemId: "m", quantity: 1 }] }, "o5"));
  assert.equal(t.actors.Ann.items[0].system.quantity, 2);
  assert.equal(t.actors.Bob.items[0].system.quantity, 1);
});

test("a sold weapon does not bring the seller's training", async () => {
  const t = await table();
  t.actor("Ann", 0, [{ id: "k", type: "weapon", name: "Katana", system: { group: "katana", proficient: true } }], ["ann"]);
  t.actor("Bob", 0);
  await t.service.settleTrade(offerOf({ items: [{ itemId: "k", quantity: 1 }] }, "o6"));
  assert.equal(t.actors.Bob.items[0].system.proficient, false);
});

test("a GM closing their copy leaves the offer with the player who was asked", async () => {
  const t = await table();
  t.actor("Ann", 500, [], ["ann"]);
  t.actor("Bob", 0, [], ["bob"]);
  const offer = offerOf({ clim: 100 }, "o7");
  await t.hear({ type: "offer", offer }, "ann");
  await t.service.respondToTrade(offer, false);
  assert.ok(!t.sent.some((payload) => payload.type === "declined"));
  await t.hear({ type: "settle", offer, authorityId: "gm" }, "bob");
  assert.equal(t.actors.Bob.system.clim, 100, "and the player can still accept");
});

/* ---- Seeding and migrations ---------------------------------------------- */

test("empty packs are filled even in a world that says they were", async () => {
  const { seedSystemPacks, CONTENT_VERSION } = await import("../module/content/seed-packs.mjs");
  const index = JSON.parse(readFileSync("content/compendium-index.json", "utf8"));
  const run = async (size) => {
    globalThis.game.user = { isGM: true };
    globalThis.game.settings = { get: () => CONTENT_VERSION, set: async () => {} };
    globalThis.game.packs = new Map(Object.keys(index.packs).map((name) => [`lyrian-chronicles.${name}`, { index: { size } }]));
    globalThis.fetch = async (url) => url.endsWith("compendium-index.json")
      ? { ok: true, json: async () => index } : { ok: false, status: 404 };
    return seedSystemPacks();
  };
  assert.deepEqual(await run(5), { skipped: "up-to-date" });
  assert.equal("skipped" in await run(0), false);
});

test("a new world is stamped before anything is written to it", async () => {
  const { stampNewWorld } = await import("../migrations/migrate.mjs");
  const saved = {};
  Object.assign(globalThis.game, {
    user: { isGM: true }, actors: { size: 0 }, items: { size: 0 }, scenes: { size: 0 },
    settings: { get: (_id, key) => saved[key] ?? "", set: async (_id, key, value) => { saved[key] = value; } }
  });
  assert.equal(await stampNewWorld("lyrian-chronicles", "9.9.9"), true);
  assert.equal(saved.lastMigration, "9.9.9");
  delete saved.lastMigration;
  globalThis.game.actors = { size: 1 };
  assert.equal(await stampNewWorld("lyrian-chronicles", "9.9.9"), false);
  const ready = readFileSync("module/lyrian.mjs", "utf8");
  assert.ok(ready.indexOf("await stampNewWorld") < ready.indexOf("await seedSystemPacks()"));
});
