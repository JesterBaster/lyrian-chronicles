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

test("the sheet writes the actor before deleting anything, and keeps ids", () => {
  const sheet = readFileSync(new URL("../module/sheets/actor-sheet.mjs", import.meta.url), "utf8");
  const start = sheet.indexOf("static async #onImportCharacter");
  const body = sheet.slice(start, sheet.indexOf("static #onOpenCharacterCreation", start));
  const update = body.indexOf("actor.update(plan.update, { recursive: false, diff: false })");
  assert.ok(update > 0);
  assert.ok(body.indexOf("if (!updated)") > update);
  assert.ok(update < body.indexOf("deleteEmbeddedDocuments"), "a refused update must leave the items alone");
  assert.ok(body.indexOf("saveCharacterFile(actor, { backup: true })") < update, "the backup comes first");
  assert.ok(body.indexOf("DialogV2.confirm") < body.indexOf("saveCharacterFile(actor"));
  assert.match(body, /keepId: true, lyrianCharacterImport: true/);

  const item = readFileSync(new URL("../module/documents/item.mjs", import.meta.url), "utf8");
  assert.match(item, /!options\.lyrianCharacterImport/);
});
