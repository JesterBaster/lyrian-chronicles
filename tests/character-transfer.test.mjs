import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  characterExportData,
  characterExportFileName,
  characterImportPlan,
  exportedSystemVersion,
  TRANSFER_FORMAT
} from "../module/rules/character-transfer.mjs";
import { VERSIONS } from "../migrations/migrate.mjs";

const SOURCE = {
  _id: "abcdefghijklmnop",
  name: "Mira Vell",
  type: "character",
  img: "worlds/a/mira.webp",
  system: { exp: { total: 400, spent: 300 }, skills: { athletics: { rank: 4, expertises: [] } }, clim: 120 },
  prototypeToken: { name: "Mira", texture: { src: "worlds/a/mira-token.webp" }, disposition: 1 },
  items: [
    { _id: "sword00000000001", name: "Katana", type: "weapon", system: {} },
    { _id: "mod0000000000001", name: "Sori Curve", type: "gear", system: {},
      flags: { "lyrian-chronicles": { installedMod: { targetItemId: "sword00000000001" } } } }
  ],
  effects: [{ _id: "effect0000000001", name: "Blessed" }],
  ownership: { default: 0, player1: 3 },
  folder: "folder0000000001",
  sort: 100,
  flags: { "lyrian-chronicles": { resolvedAttacks: { msg1: { defence: "none" } }, keepMe: 1 }, core: { sheetClass: "x" } }
};
const META = { systemVersion: "0.6.56", coreVersion: "14.371", world: "home", exportedAt: "2026-12-17T00:00:00.000Z" };

test("an export keeps the character and drops what belongs to the world", () => {
  const data = characterExportData(SOURCE, META);
  assert.equal(data.name, "Mira Vell");
  assert.equal(data.items.length, 2);
  assert.equal(data.items[1].flags["lyrian-chronicles"].installedMod.targetItemId, "sword00000000001");
  assert.equal(data.ownership, undefined);
  assert.equal(data.folder, undefined);
  assert.equal(data.sort, undefined);
  assert.equal(data.flags["lyrian-chronicles"].resolvedAttacks, undefined);
  assert.equal(data.flags["lyrian-chronicles"].keepMe, 1);
  assert.deepEqual(data.flags["lyrian-chronicles"].transfer, { format: TRANSFER_FORMAT, ...META });
  // The source is not touched.
  assert.ok(SOURCE.ownership && SOURCE.flags["lyrian-chronicles"].resolvedAttacks);
});

test("file names are safe on every system", () => {
  assert.equal(characterExportFileName("Mira Vell"), "lyrian-character-Mira-Vell.json");
  assert.equal(characterExportFileName("Ñoño/../<x>"), "lyrian-character-Nono-x.json");
  assert.equal(characterExportFileName(""), "lyrian-character-unnamed.json");
});

test("an exported character imports onto a character with its ids intact", () => {
  const text = JSON.stringify(characterExportData(SOURCE, META));
  const plan = characterImportPlan(text, { targetType: "character", minVersion: "0.6.40" });
  assert.equal(plan.ok, true);
  assert.equal(plan.name, "Mira Vell");
  assert.deepEqual(plan.update.system, SOURCE.system);
  assert.equal(plan.update.img, "worlds/a/mira.webp");
  assert.equal(plan.update.flags["lyrian-chronicles"].transfer, undefined);
  assert.equal(plan.update.flags.core.sheetClass, "x");
  // Mods name their host by id, so ids must survive.
  assert.deepEqual(plan.items.map((item) => item._id), ["sword00000000001", "mod0000000000001"]);
  assert.equal(plan.effects[0]._id, "effect0000000001");
  // The token keeps the receiving world's settings; only name and art move.
  assert.deepEqual(plan.tokenUpdate, {
    "prototypeToken.name": "Mira",
    "prototypeToken.texture.src": "worlds/a/mira-token.webp"
  });
  for (const key of ["ownership", "folder", "sort", "_id", "type"]) assert.equal(plan.update[key], undefined, key);
});

test("bad files are refused before anything is written", () => {
  const plan = (input, options = { targetType: "character" }) => characterImportPlan(input, options);
  assert.deepEqual(plan("not json"), { ok: false, error: "NotJson" });
  assert.equal(plan("[]").error, "NotActor");
  assert.equal(plan("{}").error, "NotActor");
  assert.equal(plan({ name: "X", type: "character" }).error, "NotActor");
  assert.equal(plan({ name: "Goblin", type: "npc", system: {} }).error, "WrongType");
  assert.equal(plan({ name: "Goblin", type: "npc", system: {} }, { targetType: "npc" }).error, "WrongType");
  assert.equal(plan({ name: "Sword", type: "weapon", system: {} }).error, "WrongType");
  assert.equal(plan({ name: "Mira", type: "character", system: {} }).ok, true);
});

test("files from before the latest migration are refused", () => {
  const old = { name: "Mira", type: "character", system: {}, flags: { exportSource: { systemVersion: "0.5.2" } } };
  const plan = characterImportPlan(old, { targetType: "character", minVersion: VERSIONS.at(-1) });
  assert.deepEqual(plan, { ok: false, error: "TooOld", version: "0.5.2" });
  assert.equal(exportedSystemVersion(old), "0.5.2");
  // Our own stamp wins over Foundry's.
  const ours = characterExportData(old, { systemVersion: "0.6.56" });
  assert.equal(exportedSystemVersion(ours), "0.6.56");
  assert.equal(characterImportPlan(ours, { targetType: "character", minVersion: VERSIONS.at(-1) }).ok, true);
  // A hand-made file that does not say is let through.
  assert.equal(characterImportPlan({ name: "M", type: "character", system: {} },
    { targetType: "character", minVersion: "0.6.40" }).ok, true);
});

test("malformed embedded entries are dropped and bad ids are left for Foundry to assign", () => {
  const plan = characterImportPlan({
    name: "Mira", type: "character", system: {},
    items: [null, 3, [], { _id: "short", name: "A", type: "gear" }, { _id: "ok00000000000001", name: "B", type: "gear" }],
    effects: "nope"
  }, { targetType: "character" });
  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0]._id, undefined);
  assert.equal(plan.items[1]._id, "ok00000000000001");
  assert.deepEqual(plan.effects, []);
});

test("the sheet checks first, backs up, and writes the actor before deleting anything", () => {
  const sheet = readFileSync(new URL("../module/sheets/actor-sheet.mjs", import.meta.url), "utf8");
  const start = sheet.indexOf("static async #onImportCharacter");
  const handler = sheet.slice(start, sheet.indexOf("static #onOpenCharacterCreation", start));
  assert.match(handler, /if \(actor\.isToken\)/);
  assert.ok(handler.indexOf("characterImportPlan(") < handler.indexOf("DialogV2.confirm"));
  assert.ok(handler.indexOf("DialogV2.confirm") < handler.indexOf("saveCharacterFile(actor, { backup: true })"));
  assert.ok(handler.indexOf("saveCharacterFile(actor, { backup: true })") < handler.indexOf("replaceCharacter(actor, plan"));
  // This world's answered attack cards stay with the actor.
  assert.match(handler, /resolvedAttacks = foundry\.utils\.deepClone\(answered\)/);
  // A failure part way puts the character back.
  assert.match(handler, /replaceCharacter\(actor, restorePlan\(previous\)/);

  const replace = sheet.slice(sheet.indexOf("async function replaceCharacter"), sheet.indexOf("function restorePlan"));
  const update = replace.indexOf("actor.update(plan.update, { ...options, recursive: false, diff: false })");
  assert.ok(update > 0);
  assert.ok(replace.indexOf('if (!updated) return "refused"') > update);
  assert.ok(update < replace.indexOf("deleteEmbeddedDocuments"), "a refused update must leave the items alone");
  assert.match(replace, /keepId: true/);
  assert.match(replace, /lyrianCharacterImport: \{ ambitionExp \}/);
  assert.match(replace, /await actor\.syncProgressionFeatures/);

  const item = readFileSync(new URL("../module/documents/item.mjs", import.meta.url), "utf8");
  assert.match(item, /!options\.lyrianCharacterImport/);
  const entry = readFileSync(new URL("../module/lyrian.mjs", import.meta.url), "utf8");
  assert.match(entry, /if \(args\.at\(-2\)\?\.lyrianCharacterImport\) return;/);
  const actor = readFileSync(new URL("../module/documents/actor.mjs", import.meta.url), "utf8");
  assert.match(actor, /const baseline = imported \? importCapBaseline\(changes, imported\) : this\.system;/);
  assert.match(actor, /const held = imported \? null : skyboundTrialViolation/);
});

test("version stamps are read from every place Foundry and we put them", () => {
  assert.equal(exportedSystemVersion({ _stats: { exportSource: { systemVersion: "0.6.41" } } }), "0.6.41");
  assert.equal(exportedSystemVersion({ _stats: { systemVersion: "0.6.45" } }), "0.6.45");
  assert.equal(exportedSystemVersion({}), "");
  const base = { name: "Mira", type: "character", system: {} };
  const options = { targetType: "character", minVersion: "0.6.40", maxVersion: "0.6.56" };
  assert.equal(characterImportPlan({ ...base, _stats: { exportSource: { systemVersion: "0.5.0" } } }, options).error, "TooOld");
  assert.deepEqual(characterImportPlan({ ...base, _stats: { systemVersion: "0.7.0" } }, options),
    { ok: false, error: "TooNew", version: "0.7.0" });
  assert.equal(characterImportPlan({ ...base, _stats: { systemVersion: "0.6.56" } }, options).ok, true);
});

test("unknown item types, repeated ids and another world's art are handled before writing", () => {
  const plan = (data, options = {}) => characterImportPlan(
    { name: "Mira", type: "character", system: {}, ...data }, { targetType: "character", ...options });
  assert.deepEqual(
    plan({ items: [{ type: "weapon" }, { type: "hoverboard" }] }, { itemTypes: ["weapon", "armor"] }),
    { ok: false, error: "UnknownItems", types: ["hoverboard"] });
  const repeated = plan({ items: [
    { _id: "same000000000001", type: "gear" }, { _id: "same000000000001", type: "gear" }
  ] });
  assert.deepEqual(repeated.items.map((item) => item._id), ["same000000000001", undefined]);
  const art = plan({ img: "worlds/old/mira.webp", prototypeToken: { texture: { src: "worlds/old/t.webp" } } },
    { worldId: "new" });
  assert.equal(art.update.img, undefined);
  assert.equal(art.tokenUpdate["prototypeToken.texture.src"], undefined);
  const shared = plan({ img: "systems/lyrian-chronicles/icons/a.webp", prototypeToken: { texture: { src: "worlds/new/t.webp" } } },
    { worldId: "new" });
  assert.equal(shared.update.img, "systems/lyrian-chronicles/icons/a.webp");
  assert.equal(shared.tokenUpdate["prototypeToken.texture.src"], "worlds/new/t.webp");
});

test("an import is held to its own skill caps, not the replaced character's", async () => {
  const { skillCapViolations, importCapBaseline } = await import("../module/rules/skill-caps.mjs");
  const plan = characterImportPlan({
    name: "Mira", type: "character", system: {},
    items: [{ type: "race", system: { raceKind: "primary", ambition: "Gain an additional 100 EXP" } }]
  }, { targetType: "character" });
  assert.equal(plan.ambitionExp, 100);

  // 5,050 spent (the 100 ambition EXP among it) = 5,050 Spirit Core: the cap
  // is 20, not 15. Ambition EXP counts once spent, not on top of what is spent.
  const changes = { system: { exp: { spent: 5050 }, skills: { athletics: { rank: 18, expertises: [] } } } };
  assert.deepEqual(skillCapViolations(importCapBaseline(changes, { ambitionExp: 100 }), changes), []);
  // Unspent ambition EXP doesn't raise the cap: 4,950 spent is still under 5,000.
  const short = { system: { exp: { spent: 4950 }, skills: { athletics: { rank: 18, expertises: [] } } } };
  assert.ok(skillCapViolations(importCapBaseline(short, { ambitionExp: 100 }), short).length > 0);

  // Re-importing a lower-EXP backup is not checked against the ranks being thrown away.
  const backup = { system: { exp: { spent: 1000 }, skills: { athletics: { rank: 10, expertises: [] } } } };
  const current = { exp: { spent: 6000 }, ambitionExp: 0, spiritCore: 6000, skills: { athletics: { rank: 18 } } };
  assert.ok(skillCapViolations(current, backup).length > 0);
  assert.deepEqual(skillCapViolations(importCapBaseline(backup, {}), backup), []);
  // A file over its own cap is still refused.
  const cheat = { system: { exp: { spent: 0 }, skills: { athletics: { rank: 30, expertises: [] } } } };
  assert.ok(skillCapViolations(importCapBaseline(cheat, {}), cheat).length > 0);
});
