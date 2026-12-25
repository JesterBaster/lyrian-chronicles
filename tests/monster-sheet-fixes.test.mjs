import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installFoundryStub, makeActor, makeItem } from "./fixtures/foundry-stub.mjs";

const restore = installFoundryStub({ settings: { startingClim: 3000 } });
const { LyrianNPC, LyrianCharacter } = await import("../module/data/actor.mjs");
const { LyrianMonsterAbility } = await import("../module/data/item.mjs");
const { LyrianTradeOffer } = await import("../module/apps/trade-offer.mjs");
const { parseMonsterAttackProfile } = await import("../module/rules/monster-attack.mjs");
const { initiativeTargets } = await import("../module/rules/initiative.mjs");
const { availableUniversalAttacks } = await import("../module/rules/universal-attack.mjs");
const { sharingUpdate } = await import("../module/rules/sheet-sharing.mjs");
test.after(restore);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const json = (file) => JSON.parse(read(file));
const SHEET = read("module/sheets/actor-sheet.mjs");
const MONSTERS = [...json("content/monsters-01.json"), ...json("content/monsters-02.json")];

const OFFICIAL = {
  enabled: true, hp: 40, mana: 5, ap: 4, rp: 1, initiative: 3, evasion: 8, dodgeEvasion: 25,
  guard: 4, blockGuard: 9, movement: 30, lightAttack: "+3 Accuracy, 2d4+2", heavyAttack: "None"
};
const npc = (system = {}, items = []) => makeActor(LyrianNPC, {
  type: "monster", name: "Goblin", system: { official: OFFICIAL, ...system }, items
}).system;

/* ---------- Stat block ---------- */

test("an official monster with no bonuses shows exactly its printed numbers", () => {
  const s = npc();
  assert.deepEqual(
    [s.hp.max, s.mana.max, s.ap.max, s.rp.max, s.initiative.value, s.evasion, s.dodgeEvasion, s.guard, s.blockGuard, s.movement.total],
    [40, 5, 4, 1, 3, 8, 25, 4, 9, 30]
  );
});

test("every shipped monster still derives its printed numbers", () => {
  assert.equal(MONSTERS.length, 84);
  for (const monster of MONSTERS) {
    const o = monster.system.official;
    const s = makeActor(LyrianNPC, { type: "monster", name: monster.name, system: structuredClone(monster.system) }).system;
    assert.deepEqual(
      [s.hp.max, s.mana.max, s.ap.max, s.rp.max, s.evasion, s.dodgeEvasion, s.guard, s.blockGuard, s.movement.total],
      [o.hp, o.mana, o.ap, o.rp, o.evasion, o.dodgeEvasion, o.guard, o.blockGuard, o.movement],
      monster.name
    );
  }
});

test("the Bonuses panel applies on top of the stat block", () => {
  const s = npc({
    hp: { value: 40, maxBonus: 10 }, mana: { value: 5, maxBonus: 2 }, ap: { value: 4, bonus: 1 }, rp: { value: 1, bonus: 1 },
    initiative: { bonus: 2 }, movement: { speed: 20, bonus: 5 },
    defences: { guardBonus: 2, blockBonus: 3, evasionBonus: 1, accuracyBonus: 2 }
  });
  assert.deepEqual(
    [s.hp.max, s.mana.max, s.ap.max, s.rp.max, s.initiative.value, s.movement.total, s.guard, s.blockGuard, s.evasion, s.dodgeEvasion],
    [50, 7, 5, 2, 5, 35, 6, 12, 9, 26]
  );
  assert.equal(s.accuracy.standard, 5);
});

/* ---------- Attacks ---------- */

test("the attack text is read in any order, and official text is unchanged", () => {
  assert.deepEqual(parseMonsterAttackProfile("2d4+3, +5 Accuracy"), { accuracy: 5, damageFormula: "2d4+3" });
  assert.deepEqual(parseMonsterAttackProfile("5d6+12 damage, +3 to hit"), { accuracy: 3, damageFormula: "5d6+12" });
  assert.deepEqual(parseMonsterAttackProfile("+4, Accuracy, 2d4 +2"), { accuracy: 4, damageFormula: "2d4+2" });
  assert.equal(parseMonsterAttackProfile("None"), null);
  assert.equal(parseMonsterAttackProfile("2d6"), null);
  const lines = MONSTERS.flatMap((m) => [m.system.official.lightAttack, m.system.official.heavyAttack]);
  assert.equal(lines.filter((line) => parseMonsterAttackProfile(line)).length, 166);
});

test("a hand-made monster is offered basic attacks, an official one is not", () => {
  const attackTypes = { light: { ap: 1 } };
  assert.equal(availableUniversalAttacks({ actorType: "monster", attackTypes, apTotal: 1, allowed: true }).length, 1);
  assert.equal(availableUniversalAttacks({ actorType: "monster", attackTypes, apTotal: 1 }).length, 0);
});

test("Esoteric Art shares the one Secret Art per encounter", () => {
  const make = (rawKeywords) => {
    const item = makeItem(LyrianMonsterAbility, { type: "monsterAbility", name: "All Out", system: { rawKeywords } });
    item.system.prepareDerivedData();
    return item.system.isSecretArt;
  };
  assert.equal(make("Esoteric Art"), true);
  assert.equal(make("Rapid"), false);
});

/* ---------- Content ---------- */

test("every monster active action ships its rules text", () => {
  const source = json("content-source/approved/0.13.3/monster-abilities-01.json");
  const shipped = new Map(json("content/monster-abilities-01.json").map((a) => [a.system.stableId, a]));
  const active = source.filter((entry) => entry.data.descriptions);
  assert.equal(active.length, 163);
  for (const entry of active) {
    const doc = [...shipped.values()].find((a) => a.name === entry.data.name && a.system.description.includes(entry.data.descriptions));
    assert.ok(doc, entry.data.name);
  }
});

/* ---------- Tokens ---------- */

test("an unlinked token's initiative goes to that token only", () => {
  const combatants = ["a", "b", "c"].map((id) => ({ actorId: "goblin", tokenId: id }));
  assert.deepEqual(
    initiativeTargets({ combatants, actorId: "goblin", tokenId: "a", controlledTokenIds: ["b"] }).map((c) => c.tokenId), ["a"]
  );
  assert.equal(initiativeTargets({ combatants, actorId: "goblin" }).length, 3);
});

test("trade lists fallen tokens to loot, but never a hidden one to a player", async () => {
  const hero = makeActor(LyrianCharacter, { type: "character", name: "Ann" });
  const seen = makeActor(LyrianNPC, { type: "monster", name: "Goblin" });
  const ambush = makeActor(LyrianNPC, { type: "monster", name: "Goblin" });
  const unseen = makeActor(LyrianNPC, { type: "monster", name: "Goblin" });
  const scenes = game.scenes;
  const isGM = game.user.isGM;
  game.scenes = { viewed: { tokens: [
    { actorLink: false, actor: seen, name: "Goblin", hidden: false, id: "t1", object: { visible: true } },
    { actorLink: false, actor: unseen, name: "Goblin", hidden: false, id: "t3", object: { visible: false } },
    { actorLink: false, actor: ambush, name: "Ambusher", hidden: true, id: "t2", object: { visible: false } }
  ] } };
  try {
    game.user.isGM = false;
    const partners = async () => (await new LyrianTradeOffer({ actor: hero })._prepareContext()).partners.map((p) => p.uuid);
    const asPlayer = await partners();
    assert.ok(!asPlayer.includes(seen.uuid), "one still standing is not a trade partner");
    for (const goblin of [seen, ambush, unseen]) goblin.statuses = new Set(["dead"]);
    const looting = await partners();
    assert.ok(looting.includes(seen.uuid));
    assert.ok(!looting.includes(ambush.uuid) && !looting.includes(unseen.uuid));
    assert.ok(!asPlayer.includes(ambush.uuid));
    assert.ok(!asPlayer.includes(unseen.uuid), "behind a wall or fog");
    game.user.isGM = true;
    assert.ok((await partners()).includes(ambush.uuid));
  } finally {
    game.scenes = scenes;
    game.user.isGM = isGM;
  }
});

/* ---------- Sheet ---------- */

test("turning All players off hides the sheet from players not named", () => {
  const levels = { INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 };
  const users = [{ id: "a", isGM: false }, { id: "b", isGM: false }];
  assert.deepEqual(sharingUpdate({ default: 2 }, { viewers: [], everyone: false }, users, levels), { default: 0 });
  assert.match(SHEET, /if \(!everyone\) return row\.viewer;/);
});

test("the GM's notes stay off a shared sheet, and a merchant has a purse", () => {
  const bio = read("templates/actor/tab-biography.hbs");
  // Read-only for a GM in a locked compendium; never for a player.
  assert.match(bio, /\{\{else if isGM\}\}[\s\S]*\{\{\{enrichedTactics\}\}\}[\s\S]*\{\{\{enrichedRunningMonster\}\}\}/);
  assert.equal(bio.split("{{{enrichedTactics}}}").length, 2);
  const purse = read("templates/actor/tab-inventory.hbs").split('<div class="lyr-purse">')[0].trimEnd();
  assert.ok(!purse.endsWith("{{#if isCharacter}}"));
});

test("a monster has size and encounter details to edit, and refuses character-only drops", () => {
  const main = read("templates/actor/tab-main.hbs");
  for (const field of ["system.size", "system.details.strongAgainst", "system.details.weakAgainst",
    "system.details.appearance", "system.details.habitat", "system.details.recommended"]) {
    assert.ok(main.includes(`name="${field}"`), field);
  }
  assert.match(SHEET, /this\.document\.type !== "character" && \["class", "breakthrough", "race"\]\.includes\(item\.type\)/);
});
