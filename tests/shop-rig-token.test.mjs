import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";

/** The 0.6.66 bug list: the alchemy rig, NPC shops, linked tokens, old files. */
const { LyrianActor, PACKS, owns, restore } = await harness();
test.after(restore);
const { convertOfficialEquipment } = await import("../module/rules/equipment-import.mjs");
const { carriedKind, carrierLoad, unitsAfter } = await import("../module/rules/carriers.mjs");
const { askingPrice, listedPrice, offeredPrice, planPurchase, planSale, shopStock } = await import("../module/rules/shop.mjs");

const gear = (pack, name, system = {}) => {
  const data = convertOfficialEquipment(structuredClone(PACKS[pack].find((entry) => entry.name === name)));
  assert.ok(data, name);
  Object.assign(data.system, system);
  return data;
};
const potions = (quantity, inCarrier = 0) => gear("consumables", "Healing Potion", { quantity, inCarrier });

/* ---- Alchemy rig --------------------------------------------------------- */

test("potions in an alchemy rig weigh nothing, up to its 2 burden", async () => {
  const actor = new LyrianActor({ items: [gear("gear-kits", "Alchemy Rig"), potions(5)] });
  assert.equal(actor.system.burden, 6, "the rig's 1 and five potions");
  const [stack] = owns(actor, "Healing Potion");
  assert.equal(unitsAfter(stack, actor.items, 1), 1);
  await stack.update({ "system.inCarrier": unitsAfter(stack, actor.items, Infinity) });
  assert.equal(stack.system.inCarrier, 2);
  assert.equal(actor.system.burden, 4);
  assert.equal(unitsAfter(stack, actor.items, 1), 2, "it is full");
  await stack.update({ "system.inCarrier": unitsAfter(stack, actor.items, -1) });
  assert.equal(actor.system.burden, 5);
});

test("the Deluxe rig holds 5, only one rig counts, and losing it brings the weight back", async () => {
  const actor = new LyrianActor({ items: [
    gear("gear-kits", "Alchemy Rig"), gear("gear-kits", "Alchemy Rig (Deluxe)"), potions(9, 9)
  ] });
  assert.equal(actor.system.burden, 1 + 2 + 9 - 5);
  await actor.deleteEmbeddedDocuments("Item", [owns(actor, "Alchemy Rig (Deluxe)")[0].id]);
  assert.equal(actor.system.burden, 1 + 9 - 2);
  await actor.deleteEmbeddedDocuments("Item", [owns(actor, "Alchemy Rig")[0].id]);
  assert.equal(actor.system.burden, 9);
});

test("a rig takes potions, elixirs and flasks, a cartridge pack takes shells, and neither takes the other's", () => {
  const kind = (pack, name) => carriedKind(gear(pack, name));
  assert.equal(kind("consumables", "Healing Potion"), "alchemy");
  assert.equal(kind("consumables", "Bear Elixir"), "alchemy");
  assert.equal(kind("consumables", "Ice Flask"), "alchemy");
  assert.equal(kind("consumables", "Isona Poison"), "", "the rig's text doesn't list poisons");
  assert.equal(kind("gear-kits", "Torch"), "adventuring");
  assert.equal(kind("gear-kits", "Medical Kit"), "", "the Adventurer's Kit doesn't hold kits");
  assert.equal(kind("gear-kits", "Backpack"), "");
  assert.equal(kind("gear-kits", "Alchemy Rig"), "");
  const shell = { ...gear("gear-kits", "Torch"), name: "Medium Shell", flags: {} };
  Object.assign(shell.system, { burden: 2, quantity: 12, inCarrier: 12, countsAsBurden: true });
  const load = carrierLoad([
    { id: "p", ...gear("gear-kits", "Fuel Cartridge Pack") }, { id: "s", ...shell }, { id: "h", ...potions(3, 3) }
  ]);
  assert.deepEqual(load.inside, { s: 10 });
  assert.equal(load.saved, 20);
});

/* ---- Shop ---------------------------------------------------------------- */

const OPEN = { open: true, unlimited: false, buys: true, sellPercent: 100, buyPercent: 50 };
function market({ settings = OPEN, clim = 1000, shopClim = 500, stock = null, bag = [] } = {}) {
  const shop = new LyrianActor({ type: "npc", name: "Olga", items: stock ?? [
    potions(5), convertOfficialEquipment(structuredClone(PACKS.weapons.find((entry) => entry.name === "Katana (One-Handed)")), { assumeProficient: true })
  ] });
  shop.source.shop = { ...settings };
  shop.source.clim = shopClim;
  shop.prepare();
  const buyer = new LyrianActor({ name: "Ann", items: bag });
  buyer.source.clim = clim;
  buyer.prepare();
  Object.assign(shop, { id: "olga", uuid: "Actor.olga" });
  Object.assign(buyer, { id: "ann", uuid: "Actor.ann", testUserPermission: (user) => user.isGM || user.id === "player" });
  return { shop, buyer };
}
async function counter(world) {
  const gm = { id: "gm", isGM: true, active: true };
  const player = { id: "player", isGM: false, active: true };
  const other = { id: "other", isGM: false, active: true };
  const users = [gm, player, other];
  const sent = [];
  const cards = [];
  let hear;
  Object.assign(globalThis.game, {
    user: gm, users: Object.assign(users, { get: (id) => users.find((user) => user.id === id) }),
    socket: { emit: (_channel, payload) => sent.push(payload), on: (_channel, handler) => { hear = handler; } }
  });
  globalThis.fromUuid = async (uuid) => ({ "Actor.olga": world.shop, "Actor.ann": world.buyer })[uuid] ?? null;
  globalThis.ChatMessage = { create: async (data) => { cards.push(data); }, getSpeaker: () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async (_path, data) => data.text };
  const service = await import(`../module/trade/shop-service.mjs?${Math.random()}`);
  service.initializeShops();
  const ask = (type, itemId, quantity = 1, from = "player") => hear({
    channel: "shop", type, authorityId: "gm", shopUuid: "Actor.olga", actorUuid: "Actor.ann", itemId, quantity
  }, from);
  return { ask, sent, cards, service, hear: (message, from) => hear(message, from), player };
}
const idOf = (actor, name) => owns(actor, name)[0].id;

test("a player buys without anyone having to accept", async () => {
  const world = market();
  const { ask, cards } = await counter(world);
  await ask("buy", idOf(world.shop, "Healing Potion"), 3);
  assert.equal(owns(world.buyer, "Healing Potion")[0].system.quantity, 3);
  assert.equal(owns(world.shop, "Healing Potion")[0].system.quantity, 2);
  assert.equal(world.buyer.system.clim, 1000 - 450);
  assert.equal(world.shop.system.clim, 500 + 450);
  assert.equal(cards.length, 1);
  // More of the same go on the same row.
  await ask("buy", idOf(world.shop, "Healing Potion"), 2);
  assert.deepEqual(owns(world.buyer, "Healing Potion").map((item) => item.system.quantity), [5]);
  assert.equal(owns(world.shop, "Healing Potion").length, 0);
});

test("a bought weapon does not bring the shopkeeper's training", async () => {
  const world = market();
  const { ask } = await counter(world);
  await ask("buy", idOf(world.shop, "Katana (One-Handed)"));
  assert.equal(owns(world.buyer, "Katana (One-Handed)")[0].system.proficient, false);
  assert.equal(owns(world.shop, "Katana (One-Handed)").length, 0);
});

test("a shop that never runs out keeps its shelf and its money as they are", async () => {
  const world = market({ settings: { ...OPEN, unlimited: true }, clim: 5000 });
  const { ask } = await counter(world);
  await ask("buy", idOf(world.shop, "Healing Potion"), 12);
  await ask("buy", idOf(world.shop, "Katana (One-Handed)"), 2);
  assert.equal(owns(world.buyer, "Healing Potion")[0].system.quantity, 12);
  assert.equal(owns(world.buyer, "Katana (One-Handed)").length, 2);
  assert.equal(owns(world.shop, "Healing Potion")[0].system.quantity, 5);
  assert.equal(world.shop.system.clim, 500);
  assert.equal(world.buyer.system.clim, 5000 - 12 * 150 - 2 * 500);
});

test("selling pays the shop's percentage and hands the goods over", async () => {
  const world = market({ bag: [potions(4, 2)] });
  const { ask } = await counter(world);
  await ask("sell", idOf(world.buyer, "Healing Potion"), 2);
  assert.equal(world.buyer.system.clim, 1000 + 150);
  assert.equal(world.shop.system.clim, 500 - 150);
  assert.equal(owns(world.buyer, "Healing Potion")[0].system.quantity, 2);
  assert.equal(owns(world.shop, "Healing Potion").reduce((total, item) => total + item.system.quantity, 0), 7);
  assert.ok(owns(world.shop, "Healing Potion").every((item) => item.system.inCarrier === 0));
});

test("what can't be paid for, isn't there or isn't theirs is refused, and nothing moves", async () => {
  const world = market({ clim: 100, shopClim: 10, bag: [potions(1)] });
  const { ask, sent } = await counter(world);
  const reasons = async (...request) => { sent.length = 0; await ask(...request); return sent.map((entry) => entry.result?.reason); };
  assert.deepEqual(await reasons("buy", idOf(world.shop, "Healing Potion")), ["Clim"]);
  assert.deepEqual(await reasons("buy", "nothing"), ["Gone"]);
  assert.deepEqual(await reasons("buy", idOf(world.shop, "Healing Potion"), 0), ["Quantity"]);
  assert.deepEqual(await reasons("sell", idOf(world.buyer, "Healing Potion")), ["ShopClim"]);
  assert.deepEqual(await reasons("buy", idOf(world.shop, "Healing Potion"), 1, "other"), ["Gone"], "someone else's purse");
  await world.shop.update({ "system.shop.open": false });
  assert.deepEqual(await reasons("buy", idOf(world.shop, "Healing Potion")), ["Closed"]);
  assert.equal(world.buyer.system.clim, 100);
  assert.equal(owns(world.shop, "Healing Potion")[0].system.quantity, 5);
});

test("nothing can be bought and sold back for a profit", async () => {
  for (const settings of [{ ...OPEN, unlimited: true }, { ...OPEN, unlimited: true, sellPercent: 40, buyPercent: 90 }]) {
    const world = market({ settings });
    owns(world.shop, "Healing Potion")[0].flags["lyrian-chronicles"].shopPrice = settings.sellPercent === 100 ? 20 : undefined;
    const { ask } = await counter(world);
    await ask("buy", idOf(world.shop, "Healing Potion"), 5);
    await ask("sell", idOf(world.buyer, "Healing Potion"), 5);
    assert.ok(world.buyer.system.clim <= 1000, String(world.buyer.system.clim));
    assert.equal(owns(world.buyer, "Healing Potion").length, 0);
  }
});

test("a sale waits its turn behind what the character is doing", async () => {
  const { runExclusiveActorAction } = await import("../module/rules/action-transactions.mjs");
  const world = market({ bag: [potions(5)] });
  const { ask, sent } = await counter(world);
  let release;
  const drinking = runExclusiveActorAction(world.buyer, () => new Promise((resolve) => { release = resolve; }));
  await ask("sell", idOf(world.buyer, "Healing Potion"), 4);
  assert.equal(sent.at(-1).result.reason, "Busy");
  release();
  await drinking;
  assert.equal(owns(world.buyer, "Healing Potion")[0].system.quantity, 5);
});

test("a sale that fails half way gives nothing away, and says so", async () => {
  const world = market();
  const { ask, sent } = await counter(world);
  const notifications = globalThis.ui.notifications;
  const error = console.error;
  globalThis.ui.notifications = { ...notifications, error() {}, warn() {}, info() {} };
  console.error = () => {};
  try {
    world.buyer.createEmbeddedDocuments = async () => { throw new Error("refused"); };
    await ask("buy", idOf(world.shop, "Healing Potion"), 2);
  } finally {
    globalThis.ui.notifications = notifications;
    console.error = error;
  }
  assert.equal(sent.at(-1).result.reason, "Failed");
  assert.equal(world.buyer.system.clim, 1000);
  assert.equal(owns(world.shop, "Healing Potion")[0].system.quantity, 5);
});

test("a player's click waits for the GM's answer", async () => {
  const world = market();
  const { service, sent, hear, player } = await counter(world);
  game.user = player;
  const done = service.requestShop({ type: "buy", shopUuid: "Actor.olga", actorUuid: "Actor.ann", itemId: "x", quantity: 1 });
  const { requestId } = sent[0];
  await hear({ channel: "shop", type: "result", userId: "player", requestId, result: { ok: true } }, "other");
  await hear({ channel: "shop", type: "result", userId: "player", requestId, result: { ok: true } }, "gm");
  assert.deepEqual(await done, { ok: true });
});

test("more than 99 at once is refused rather than cut down", async () => {
  const world = market({ clim: 99999, stock: [potions(200)] });
  const { ask, sent } = await counter(world);
  await ask("buy", idOf(world.shop, "Healing Potion"), 150);
  assert.equal(sent.at(-1).result.reason, "TooMany");
});

test("two players after the last one: one gets it", async () => {
  const world = market({ stock: [potions(1)] });
  const { ask } = await counter(world);
  const id = idOf(world.shop, "Healing Potion");
  await Promise.all([ask("buy", id), ask("buy", id)]);
  assert.equal(owns(world.buyer, "Healing Potion")[0].system.quantity, 1);
  assert.equal(world.buyer.system.clim, 850);
});

test("the GM's own price wins, and hidden, worn and priceless things are not on the shelf", () => {
  const { shop, buyer } = market();
  const [potion] = owns(shop, "Healing Potion");
  const [katana] = owns(shop, "Katana (One-Handed)");
  assert.equal(listedPrice(potion), 150);
  assert.equal(askingPrice(potion, { sellPercent: 120 }), 180);
  assert.equal(offeredPrice(potion, { buyPercent: 50 }), 75);
  potion.flags["lyrian-chronicles"].shopPrice = 20;
  assert.equal(askingPrice(potion, { sellPercent: 120 }), 20);
  const names = (options) => shopStock(shop.items, OPEN, options).map((row) => row.name);
  assert.equal(names().length, 2);
  katana.system.equipped = true;
  assert.deepEqual(names(), ["Healing Potion"]);
  potion.flags["lyrian-chronicles"].shopHidden = true;
  assert.deepEqual(names(), []);
  assert.deepEqual(names({ all: true }), ["Healing Potion"]);
  assert.equal(planPurchase({ shop, buyerClim: 999, itemId: potion.id }).reason, "Gone");
  assert.equal(planSale({ shop: { ...shop, system: { shop: { ...OPEN, buys: false } } }, seller: buyer }).reason, "NotBuying");
});

/* ---- Tokens and old files ------------------------------------------------- */

test("old character tokens are linked to their sheet, except ones holding things of their own", async () => {
  const { runMigration } = await import("../migrations/0.6.67.mjs");
  const updates = [];
  const actors = new Map([["a", { id: "a", type: "character", prototypeToken: { actorLink: false }, update: async (change) => updates.push(change) }],
    ["b", { id: "b", type: "character", prototypeToken: { actorLink: false }, update: async () => assert.fail("bandits stay apart") }],
    ["m", { id: "m", type: "monster", prototypeToken: { actorLink: false }, update: async () => assert.fail("monsters keep their copies") }]]);
  const linked = [];
  const token = (id, actorId, delta = {}, actorLink = false) => ({ id, actorId, actorLink, name: id, delta: { _source: delta } });
  const saved = { actors: game.actors, scenes: game.scenes };
  game.actors = { [Symbol.iterator]: () => actors.values(), get: (id) => actors.get(id) };
  game.scenes = [{ name: "Cave", updateEmbeddedDocuments: async (_type, list) => linked.push(...list),
    tokens: [token("t1", "a", { system: { hp: { value: 3 } } }), token("t3", "m"), token("t4", "a", {}, true)] },
    { name: "Tower", updateEmbeddedDocuments: async () => assert.fail("it holds things"), tokens: [token("t2", "a", { items: [{ _id: "x" }] })] },
    { name: "Road", updateEmbeddedDocuments: async () => assert.fail("bandits stay apart"), tokens: [token("b1", "b"), token("b2", "b")] }];
  const warned = [];
  const notifications = globalThis.ui.notifications;
  globalThis.ui.notifications = { info() {}, warn: (text) => warned.push(text) };
  try {
    await runMigration();
  } finally {
    Object.assign(game, saved);
    globalThis.ui.notifications = notifications;
  }
  assert.deepEqual(updates, [{ "prototypeToken.actorLink": true }]);
  assert.deepEqual(linked, [{ _id: "t1", actorLink: true }]);
  assert.match(warned[0], /b1 \(Road\)/);
  assert.match(warned[0], /t2 \(Tower\)/);
});

test("a new character's token is linked, unless whoever made it chose otherwise", () => {
  const source = readFileSync("module/documents/actor.mjs", "utf8");
  assert.match(source, /data\?\.prototypeToken\?\.actorLink === undefined \|\| options\?\.fromCompendium/);
});

test("a browser running another version's files is told so", async () => {
  const { BUILD_VERSION, isStaleBuild } = await import("../module/build.mjs");
  const { version } = JSON.parse(readFileSync("system.json", "utf8"));
  assert.equal(BUILD_VERSION, version, "change module/build.mjs together with system.json");
  assert.equal(isStaleBuild(version), false);
  assert.equal(isStaleBuild(`v${version}`), false);
  assert.equal(isStaleBuild("9.9.9"), true);
  assert.equal(isStaleBuild(""), false);
});

test("the shop window shows a player the shelf and the GM the prices", async () => {
  const { LyrianShop } = await import("../module/apps/shop.mjs");
  const { shop, buyer } = market({ clim: 200 });
  const saved = { actors: game.actors, user: game.user };
  shop.flags = {};
  owns(shop, "Katana (One-Handed)")[0].flags["lyrian-chronicles"].shopHidden = true;
  game.actors = [shop, buyer];
  try {
    game.user = { id: "player", isGM: false };
    const app = new LyrianShop({ shop });
    let context = await app._prepareContext();
    assert.equal(context.actor, buyer);
    assert.deepEqual(context.rows.map((row) => [row.name, row.price, row.stock, row.blocked]), [["Healing Potion", 150, 5, false]]);
    assert.equal(context.canPrice, false);
    app.side = "sell";
    context = await app._prepareContext();
    assert.equal(context.selling, true);
    game.user = { id: "gm", isGM: true };
    context = await new LyrianShop({ shop })._prepareContext();
    assert.equal(context.canPrice, true);
    assert.equal(context.rows.length, 2);
    assert.equal(context.rows.find((row) => row.hidden).blocked, true);
  } finally {
    Object.assign(game, saved);
  }
});

test("a percentage saved while the shop window opens still reaches its prices", async () => {
  const saved = Object.fromEntries(["Hooks", "document"].map((key) => [key, globalThis[key]]));
  const listeners = [];
  globalThis.Hooks = { on: (name, handler) => { listeners.push([name, handler]); return handler; }, off() {}, callAll() {} };
  globalThis.document = { activeElement: null };
  const { debounce } = foundry.utils;
  foundry.utils.debounce = (handler) => () => setTimeout(handler, 1);
  try {
    const { LyrianShop } = await import("../module/apps/shop.mjs");
    const shop = {
      uuid: "Actor.s", name: "S", type: "npc", items: [], system: { clim: 0, shop: { ...OPEN, sellPercent: 100 } }
    };
    game.actors = [shop];
    const app = new LyrianShop({ shop });
    Object.defineProperty(app, "rendered", { get: () => true });
    app.element = { contains: () => false, addEventListener() {} };
    let drawn = 0;
    app.render = () => { drawn += 1; };
    await app._prepareContext();
    app._onFirstRender({}, {});
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(drawn, 0, "nothing changed meanwhile");
    // Read the prices, then the change arrives, and only then it starts to listen.
    await app._prepareContext();
    shop.system.shop.sellPercent = 150;
    app._onFirstRender({}, {});
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(drawn, 1);
    // From then on every change is followed.
    listeners.filter(([name]) => name === "updateActor").at(-1)[1](shop, { system: { shop: { sellPercent: 120 } } });
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    assert.equal(drawn, 2);
  } finally {
    foundry.utils.debounce = debounce;
    Object.assign(globalThis, saved);
  }
});

test("the GM is told when a percentage can't do what it says", async () => {
  const { LyrianShop } = await import("../module/apps/shop.mjs");
  const shop = { uuid: "Actor.s", name: "S", type: "npc", items: [], system: { clim: 0, shop: { ...OPEN, sellPercent: 100, buyPercent: 120 } } };
  game.actors = [shop];
  assert.equal((await new LyrianShop({ shop })._prepareContext()).buyCapped, true);
  shop.system.shop.buyPercent = 100;
  assert.equal((await new LyrianShop({ shop })._prepareContext()).buyCapped, false);
});
