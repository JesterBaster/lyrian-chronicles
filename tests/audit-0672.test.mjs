import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";
import { KEY_ABILITY_GRANTS, keyAbilityGrant, missingKeyAbilities } from "../module/rules/key-ability-grants.mjs";
import { alwaysOn, correctedTiming, paidWithRp } from "../module/rules/ability-timing.mjs";
import { CHARACTER_FILE_UPGRADES } from "../module/rules/character-transfer.mjs";
import { coveredBySalvo } from "../module/rules/resolved-attacks.mjs";
import { canBlockPetrified, isPetrified, petrifiedCannot } from "../module/rules/conditions.mjs";
import { convertOfficialEquipment } from "../module/rules/equipment-import.mjs";

const { LyrianActor, PACKS, evaluateItemRequirements } = await harness();
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const english = JSON.parse(read("lang/en.json"));
const content = (prefix) => readdirSync(new URL("../content/", import.meta.url))
  .filter((file) => file.startsWith(prefix)).flatMap((file) => JSON.parse(read(`content/${file}`)));
const abilities = content("player-abilities-");
const classes = content("classes-");
const byId = new Map(abilities.map((entry) => [entry.system.stableId, entry]));

/* 1: what a key ability gives ------------------------------------------- */

test("every ability a key ability names is in the table, and nothing else", () => {
  const printed = Object.fromEntries(abilities
    .filter((entry) => entry.system.stableId.startsWith("key-ability--") && entry.system.relationships.associated_ability)
    .map((entry) => {
      const given = entry.system.relationships.associated_ability;
      return [entry.system.stableId, [given, byId.get(given)._id]];
    }));
  assert.equal(Object.keys(printed).length, 93);
  assert.deepEqual({ ...KEY_ABILITY_GRANTS }, printed);
  assert.equal(classes.filter((entry) => keyAbilityGrant(entry.system)).length, 97);
});

function classOwner(names) {
  const made = [];
  const actor = new LyrianActor({
    items: names.map((name) => ({ ...structuredClone(classes.find((entry) => entry.name === name)), type: "class" }))
  });
  globalThis.fromUuid = async (uuid) => {
    const entry = abilities.find(({ _id }) => uuid.endsWith(`.${_id}`));
    return entry ? { toObject: () => structuredClone(entry) } : null;
  };
  return { actor, made, given: (id) => Array.from(actor.items).filter((item) => item.system.stableId === id) };
}

test("a class on the sheet gives the ability its key ability names, once", async () => {
  const saved = globalThis.fromUuid;
  try {
    const dragoon = classOwner(["Dragoon"]);
    assert.equal(missingKeyAbilities(dragoon.actor.items), true);
    await dragoon.actor.syncProgressionFeatures();
    assert.equal(dragoon.given("ability--jump").length, 1);
    assert.equal(missingKeyAbilities(dragoon.actor.items), false);
    await dragoon.actor.syncProgressionFeatures();
    assert.equal(dragoon.given("ability--jump").length, 1);

    // Three classes give Glide. When one goes, the same copy passes to another.
    const mages = classOwner(["Aeromancer", "Windbringer"]);
    await mages.actor.syncProgressionFeatures();
    const [glide] = mages.given("ability--glide");
    assert.equal(mages.given("ability--glide").length, 1);
    await mages.actor.deleteEmbeddedDocuments("Item", [Array.from(mages.actor.items).find((item) => item.name === "Aeromancer").id]);
    await mages.actor.syncProgressionFeatures();
    assert.deepEqual(mages.given("ability--glide").map((item) => item.id), [glide.id]);
    await mages.actor.deleteEmbeddedDocuments("Item", [Array.from(mages.actor.items).find((item) => item.name === "Windbringer").id]);
    await mages.actor.syncProgressionFeatures();
    assert.equal(mages.given("ability--glide").length, 0);
  } finally {
    globalThis.fromUuid = saved;
  }
});

/* 2: requirements ------------------------------------------------------- */

test("plural weapons, any melee weapon, and forms and stances are read right", async () => {
  const { localize } = game.i18n;
  game.i18n.localize = (key) => english[key] ?? key;
  try {
    const status = async (weapon, ability) => {
      const held = convertOfficialEquipment(structuredClone(PACKS.weapons.find((entry) => entry.name.startsWith(weapon))));
      const actor = new LyrianActor({ items: [held] });
      for (const item of actor.items) item.stored.equipped = true;
      actor.prepare();
      const entry = abilities.find(({ name }) => name === ability);
      return (await evaluateItemRequirements(actor, { ...entry, type: "ability" })).status;
    };
    assert.equal(await status("Light Sword", "Aurora Blade Style: Aurora Slash"), "pass");
    assert.equal(await status("Bow", "Aurora Blade Style: Aurora Slash"), "fail");
    assert.equal(await status("Heavy Blade", "Mordschlag"), "pass");
    assert.equal(await status("Katana", "Mordschlag"), "fail");
    assert.equal(await status("Longsword", "Deadly Venom"), "pass");
    assert.equal(await status("Set of Missiles", "Deadly Venom"), "pass");
    assert.equal(await status("Bow", "Deadly Venom"), "fail");
    // What form or stance somebody is in is for the table to say.
    assert.equal(await status("Katana", "Haunting Bark"), "manual");
    assert.equal(await status("Katana", "1st Sorrow: Distance Dies First"), "manual");
  } finally {
    game.i18n.localize = localize;
  }
});

/* 3 and 4: trades ------------------------------------------------------- */

async function table({ refuse = [], lose = [], keep = [], vanish = [], broke = [] } = {}) {
  const actors = {};
  const cards = [];
  const actor = (id, clim, items, owner) => {
    const live = (item) => Object.assign(structuredClone(item), { toObject() { const { toObject, id: _id, ...data } = this; return { _id, ...structuredClone(data) }; } });
    const list = items.map(live);
    let made = 0;
    actors[id] = {
      uuid: id, id, name: id, type: "character", system: { clim }, isOwner: true,
      testUserPermission: (user) => user.isGM || user.id === owner,
      items: Object.assign(list, {
        get: (key) => list.find((item) => item.id === key), has: (key) => list.some((item) => item.id === key)
      }),
      async update(changes) { if (broke.includes(id)) throw new Error("no"); if ("system.clim" in changes) this.system.clim = changes["system.clim"]; },
      async createEmbeddedDocuments(_type, data, { keepId } = {}) {
        // Somebody deletes their own side from the sheet meanwhile.
        for (const giver of vanish) actors[giver].items.length = 0;
        if (refuse.includes(id)) throw new Error("no");
        if (lose.includes(id)) return [];
        const created = data.map((entry) => live({ ...structuredClone(entry), id: keepId ? entry._id : `${id}-new-${made += 1}` }));
        list.push(...created);
        return created;
      },
      async updateEmbeddedDocuments() {},
      async deleteEmbeddedDocuments(_type, ids) {
        if (keep.includes(id) && ids.every((key) => !key.includes("new"))) return;
        for (const key of ids) list.splice(list.findIndex((item) => item.id === key), 1);
      }
    };
    return actors[id];
  };
  const gm = { id: "gm", isGM: true, active: true, role: 4 };
  const users = [gm, { id: "ann", active: true }, { id: "bob", active: true }, { id: "eve", active: true }];
  let listen;
  Object.assign(globalThis.game, {
    user: gm,
    users: Object.assign(users, { get: (id) => users.find((user) => user.id === id), activeGM: gm }),
    socket: { emit() {}, on: (_channel, handler) => { listen = handler; } }
  });
  globalThis.fromUuid = async (uuid) => actors[uuid] ?? null;
  globalThis.ChatMessage = { create: async () => ({}) };
  globalThis.foundry.applications.handlebars = { renderTemplate: async (_path, data) => { cards.push(data); return ""; } };
  const service = await import(`../module/trade/trade-service.mjs?audit=${Math.random()}`);
  service.initializeTrading();
  const names = (id) => actors[id].items.map((item) => item.name);
  return { actor, actors, service, cards, names, hear: (payload, from) => listen({ channel: "trade", ...payload }, from) };
}
const gear = (id, name) => ({ id, name, type: "gear", system: { quantity: 1 }, flags: {} });
const offer = (give, take = {}, id = "o1", fromUuid = "Ann") => ({
  id, fromUuid, toUuid: "Bob", give: { items: [], clim: 0, ...give }, take: { items: [], clim: 0, ...take }
});
const line = (itemId) => ({ items: [{ itemId, quantity: 1 }] });

test("a second offer can't take the place of one with the same id", async () => {
  const t = await table();
  t.actor("Ann", 500, [], "ann");
  t.actor("Bob", 500, [], "bob");
  t.actor("Eve", 0, [], "eve");
  const good = offer({ clim: 100 });
  await t.hear({ type: "offer", offer: good }, "ann");
  await t.hear({ type: "offer", offer: offer({}, { clim: 500 }, "o1", "Eve") }, "eve");
  await t.hear({ type: "settle", offer: good, authorityId: "gm" }, "bob");
  assert.deepEqual([t.actors.Ann.system.clim, t.actors.Bob.system.clim, t.actors.Eve.system.clim], [400, 600, 0]);
});

test("only what was accepted is settled", async () => {
  const t = await table();
  t.actor("Ann", 500, [], "ann");
  t.actor("Bob", 500, [], "bob");
  await t.hear({ type: "offer", offer: offer({}, { clim: 300 }) }, "ann");
  await t.hear({ type: "settle", offer: offer({ clim: 100 }), authorityId: "gm" }, "bob");
  assert.deepEqual([t.actors.Ann.system.clim, t.actors.Bob.system.clim], [500, 500]);
});

test("a trade that can't be finished leaves both sides as they were", async () => {
  // Bob's copy is made first, then Ann's fails, with an error or in silence.
  for (const problem of [{ refuse: ["Ann"] }, { lose: ["Ann"] }, { lose: ["Bob"] },
    { keep: ["Ann"] }, { keep: ["Bob"] }, { broke: ["Ann"] }, { broke: ["Bob"] }]) {
    const t = await table(problem);
    t.actor("Ann", 50, [gear("s", "Sword")], "ann");
    t.actor("Bob", 50, [gear("p", "Potion")], "bob");
    const { error } = console;
    console.error = () => {};
    try { await t.service.settleTrade(offer({ ...line("s"), clim: 10 }, line("p"))); } finally { console.error = error; }
    assert.deepEqual([t.names("Ann"), t.names("Bob")], [["Sword"], ["Potion"]], JSON.stringify(problem));
    assert.deepEqual([t.actors.Ann.system.clim, t.actors.Bob.system.clim], [50, 50]);
    assert.deepEqual([t.cards.at(-1).settled, t.cards.at(-1).retry], [false, true]);
  }
});

test("goods deleted from a sheet mid-trade don't leave the other side with both", async () => {
  const t = await table({ vanish: ["Ann"] });
  t.actor("Ann", 0, [gear("s", "Sword")], "ann");
  t.actor("Bob", 0, [gear("p", "Potion")], "bob");
  const { error } = console;
  console.error = () => {};
  try { await t.service.settleTrade(offer(line("s"), line("p"))); } finally { console.error = error; }
  assert.deepEqual([t.names("Ann"), t.names("Bob")], [[], ["Potion"]]);
});

test("if a trade can't be undone either, nobody's item is lost", async () => {
  const t = await table({ keep: ["Bob"], refuse: [] });
  const ann = t.actor("Ann", 0, [gear("s", "Sword")], "ann");
  t.actor("Bob", 0, [gear("p", "Potion")], "bob");
  const create = ann.createEmbeddedDocuments;
  ann.createEmbeddedDocuments = (type, data, options = {}) => {
    if (options.keepId) throw new Error("no");
    return create.call(ann, type, data, options);
  };
  const { error } = console;
  console.error = () => {};
  try { await t.service.settleTrade(offer(line("s"), line("p"))); } finally { console.error = error; }
  assert.ok(t.names("Bob").includes("Sword"));
  assert.ok(t.names("Bob").includes("Potion"));
  assert.deepEqual([t.cards.at(-1).settled, t.cards.at(-1).retry], [false, false]);
});

test("a trade waits for somebody in the middle of an action", async () => {
  const { runExclusiveActorAction } = await import("../module/rules/action-transactions.mjs");
  const t = await table();
  const ann = t.actor("Ann", 0, [gear("p", "Potion")], "ann");
  t.actor("Bob", 0, [], "bob");
  // Ann is drinking the only potion while the trade is settled.
  let finish;
  const drinking = runExclusiveActorAction(ann, () => new Promise((resolve) => { finish = resolve; }));
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  const trade = t.service.settleTrade(offer(line("p")));
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.deepEqual(t.names("Bob"), []);
  await ann.deleteEmbeddedDocuments("Item", ["p"]);
  finish();
  await drinking;
  await trade;
  assert.deepEqual([t.names("Ann"), t.names("Bob")], [[], []]);
  assert.equal(t.cards.at(-1).settled, false);
});

/* 5: text typed by others ----------------------------------------------- */

test("names and requirements are shown as text, never run as HTML", async () => {
  const { confirmItemRequirements } = await import("../module/rules/requirements.mjs");
  const { confirm } = foundry.applications.api.DialogV2;
  const { user } = game;
  const { escapeHTML } = foundry.utils;
  foundry.utils.escapeHTML = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let shown = "";
  foundry.applications.api.DialogV2.confirm = async ({ content: html }) => { shown = html; return true; };
  game.user = { isGM: true };
  try {
    await confirmItemRequirements(new LyrianActor({ items: [] }), {
      name: "<img src=x onerror=alert(1)>", type: "ability", system: { requirement: "<scr<b></b>ipt>bad</scr<b></b>ipt> within range" }
    });
  } finally {
    foundry.applications.api.DialogV2.confirm = confirm;
    game.user = user;
    foundry.utils.escapeHTML = escapeHTML;
  }
  assert.ok(shown.includes("&lt;img"));
  assert.doesNotMatch(shown, /<img|<script/i);
  assert.match(read("module/sheets/item-sheet.mjs"), /\? foundry\.utils\.cleanHTML\(String\(content\)\)/);
});

/* 6: timing ------------------------------------------------------------- */

test("key abilities and always-on traits are passive, and 0 RP is a reaction", () => {
  const timing = (id) => byId.get(id).system.timing;
  assert.ok(abilities.filter((entry) => entry.system.stableId.startsWith("key-ability--"))
    .every((entry) => entry.system.timing === "passive"));
  for (const id of ["nightvision", "hover", "last-rites", "armorsmith-basics"]) assert.equal(timing(`ability--${id}`), "passive", id);
  for (const id of ["aftershock", "empty-body", "counter-potion", "glide"]) assert.equal(timing(`ability--${id}`), "reaction", id);
  // No cost printed, but something to do.
  for (const id of ["repair-armor", "summon-lesser-eidolon", "graceful-service", "detailed-finish"]) assert.equal(timing(`ability--${id}`), "action", id);
  assert.equal(paidWithRp({ apCost: "0", rpCost: "1" }), false);
  assert.equal(paidWithRp({ apCost: "", rpCost: "0" }), true);
  // Nothing the system automates is left without a button.
  const automated = read("module/rules/ability-effects-table.mjs");
  for (const { system } of abilities) if (alwaysOn(system.stableId)) assert.ok(!automated.includes(`"${system.stableId}":`), system.stableId);
});

test("copies already on sheets are corrected to what the compendium says now", () => {
  for (const entry of [...abilities, ...content("monster-abilities-")]) {
    if (entry.system.timing === "action") assert.equal(correctedTiming(entry.system), "", entry.name);
    else if (["passive", "reaction"].includes(entry.system.timing)) {
      const wasAction = alwaysOn(entry.system.stableId) || !(entry.system.rpCost > 0);
      if (wasAction && entry.system.kind !== "passive") {
        assert.equal(correctedTiming({ ...entry.system, timing: "action" }), entry.system.timing, entry.name);
      }
    }
  }
  // Set by hand, or given an attack by hand: left alone.
  assert.equal(correctedTiming({ stableId: "ability--hover", timing: "encounterStart" }), "");
  assert.equal(correctedTiming({ stableId: "ability--hover", timing: "action", hasAttack: true }), "");
  assert.equal(correctedTiming({ stableId: "ability--parry", timing: "action", rawCost: "1 RP", apCost: 1 }), "");
  for (const items of [[null], {}, undefined]) CHARACTER_FILE_UPGRADES["0.6.73"]({ items });
});

test("the 0.6.73 migration goes on past a sheet that can't be written", async () => {
  const { runMigration } = await import("../migrations/0.6.73.mjs");
  const saved = { actors: game.actors, items: game.items, scenes: game.scenes, packs: game.packs };
  const written = [];
  const sheet = (name, fails) => ({
    name, uuid: name, items: [{ id: "h", type: "ability", system: { stableId: "ability--hover", timing: "action" } },
      { id: "x", type: "gear", system: {} }],
    async updateEmbeddedDocuments(_type, updates) { if (fails) throw new Error("broken"); written.push([name, updates]); }
  });
  const loose = { name: "Loose", uuid: "l", type: "ability", system: { stableId: "ability--aftershock", timing: "action", rawCost: "0 RP, 1 Mana" },
    async update(changes) { written.push(["Loose", changes]); } };
  Object.assign(game, { actors: [sheet("Bad", true), sheet("Good")], items: [loose], scenes: [], packs: [] });
  const { error } = console;
  console.error = () => {};
  try { await runMigration(); } finally { console.error = error; Object.assign(game, saved); }
  assert.deepEqual(written, [
    ["Good", [{ _id: "h", "system.timing": "passive" }]], ["Loose", { "system.timing": "reaction" }]
  ]);
});

/* 7 and 8: salvos and Petrified ------------------------------------------ */

test("one Dodge or Block covers the rest of its salvo, and only that", () => {
  const resolved = { m1: { defence: "block", at: 1, salvo: "s1" }, m2: { defence: "dodge", at: 2 } };
  assert.equal(coveredBySalvo({ resolved, salvo: "s1", defence: "block" }), true);
  assert.equal(coveredBySalvo({ resolved, salvo: "s1", defence: "dodge" }), false);
  assert.equal(coveredBySalvo({ resolved, salvo: "s2", defence: "block" }), false);
  assert.equal(coveredBySalvo({ resolved, salvo: "", defence: "dodge" }), false);
  assert.equal(coveredBySalvo({ resolved: { m1: { defence: "none", salvo: "s1" } }, salvo: "s1", defence: "none" }), false);
});

test("the attacks of one Salvo share an id", async () => {
  const { salvoId, buildAttackPayload } = await import("../module/rules/attack-card.mjs");
  const salvo = abilities.filter((entry) => entry.system.keywords.includes("Salvo")).map((entry) => entry.name);
  assert.equal(salvo.length, 5);
  assert.ok(salvoId({ system: { keywords: new Set(["Salvo"]) } }));
  assert.equal(salvoId({ system: { keywords: new Set(["rapid"]) } }), "");
  assert.equal(buildAttackPayload({ salvo: "s1" }).salvo, "s1");
  assert.equal("salvo" in buildAttackPayload({}), false);
  const use = read("module/documents/ability-use.mjs");
  assert.ok(use.indexOf("const salvo = salvoId(item)") < use.indexOf("for (let strike = 0; strike < count"));
});

test("a petrified target is always hit and can't react, except to Block in Statue Form", () => {
  const actor = { statuses: new Set(["petrified"]), system: { boosts: [] } };
  assert.equal(isPetrified(actor), true);
  assert.equal(isPetrified({ statuses: new Set() }), false);
  assert.equal(canBlockPetrified(actor), false);
  actor.system.boosts.push({ key: "ability--statue-form--0" });
  assert.equal(canBlockPetrified(actor), true);
  const main = read("module/lyrian.mjs");
  assert.deepEqual(["none", "dodge", "block"].map((defence) => petrifiedCannot(actor, defence)), [false, true, false]);
  actor.system.boosts = [];
  assert.equal(petrifiedCannot(actor, "block"), true);
  assert.match(read("module/documents/ability-cards.mjs"), /petrifiedCannot\(actor, "block"\)/);
  assert.ok(main.indexOf("petrifiedCannot(actor, defence)") < main.indexOf("actor.spendResources({ rp: outcome.rpCost })"), "nothing is paid first");
  assert.match(main, /hit: target\.hit \|\| petrified/);
});
