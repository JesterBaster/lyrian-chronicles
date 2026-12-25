import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFoundryStub, makeActor } from "./fixtures/foundry-stub.mjs";

/**
 * Sharing a monster or NPC sheet with chosen players. The GM ticks players;
 * they get Foundry's Observer level and can read the sheet but not change it.
 */

const restore = installFoundryStub({
  settings: {
    autoApplyGuard: true,
    announceExpSpending: true,
    craftingConsumesMaterials: true,
    startingClim: 3000,
    craftingPlayerProjects: false,
    contentSeedVersion: "",
    autoSeedContent: true,
    lastMigration: "",
    enforceOncePerRound: true
  }
});

const {
  effectiveLevel,
  sharedWithEveryone,
  sharingRows,
  sharingUpdate,
  viewerNames
} = await import("../module/rules/sheet-sharing.mjs");
const { LyrianCharacter, LyrianNPC } = await import("../module/data/actor.mjs");
const { LyrianActorSheet } = await import("../module/sheets/actor-sheet.mjs");

test.after(restore);

const LEVELS = { INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 };
const USERS = [
  { id: "gm", name: "Gamemaster", isGM: true },
  { id: "p-bea", name: "Bea", isGM: false },
  { id: "p-ari", name: "Ari", isGM: false },
  { id: "p-cal", name: "Cal", isGM: false }
];

test("a player's level is their own entry, else the default", () => {
  assert.equal(effectiveLevel({ default: 0, "p-ari": 2 }, "p-ari", LEVELS), 2);
  assert.equal(effectiveLevel({ default: 2 }, "p-ari", LEVELS), 2);
  assert.equal(effectiveLevel({ default: 2, "p-ari": -1 }, "p-ari", LEVELS), 2, "INHERIT reads the default");
  assert.equal(effectiveLevel({}, "p-ari", LEVELS), 0);
});

test("the share dialog lists players only, sorted, with owners marked", () => {
  const rows = sharingRows({ default: 0, "p-bea": 2, "p-cal": 3, gm: 3 }, USERS, LEVELS);
  assert.deepEqual(rows.map((row) => row.name), ["Ari", "Bea", "Cal"]);
  assert.deepEqual(rows.map((row) => row.viewer), [false, true, true]);
  assert.deepEqual(rows.map((row) => row.owner), [false, false, true]);
});

test("sharing with chosen players gives them view-only access", () => {
  assert.deepEqual(
    sharingUpdate({ default: 0, gm: 3 }, { viewers: ["p-ari", "p-bea"] }, USERS, LEVELS),
    { "p-ari": 2, "p-bea": 2 }
  );
});

test("unticking a player hides the sheet from them again, Limited included", () => {
  assert.deepEqual(
    sharingUpdate({ default: 0, "p-ari": 2, "p-bea": 1 }, { viewers: [] }, USERS, LEVELS),
    { "p-ari": 0, "p-bea": 0 }
  );
});

test("a player who owns the actor keeps owning it", () => {
  assert.deepEqual(sharingUpdate({ default: 0, "p-cal": 3 }, { viewers: [] }, USERS, LEVELS), {});
  assert.deepEqual(sharingUpdate({ default: 2, "p-cal": 3 }, { viewers: [] }, USERS, LEVELS), { default: 0 });
});

test("'all players' sets the default, and turning it off keeps only the ticked players", () => {
  assert.deepEqual(sharingUpdate({ default: 0 }, { everyone: true }, USERS, LEVELS), { default: 2 });
  assert.deepEqual(
    sharingUpdate({ default: 2 }, { everyone: false, viewers: ["p-bea"] }, USERS, LEVELS),
    { default: 0, "p-bea": 2 }
  );
  assert.equal(sharedWithEveryone({ default: 2 }, LEVELS), true);
  assert.equal(sharedWithEveryone({ default: 0 }, LEVELS), false);
});

test("saving the dialog unchanged writes nothing", () => {
  assert.deepEqual(sharingUpdate({ default: 0, "p-bea": 2 }, { viewers: ["p-bea"] }, USERS, LEVELS), {});
});

test("the header names the players who can view, not owners or GMs", () => {
  assert.deepEqual(viewerNames({ default: 0, "p-bea": 2, "p-cal": 3, gm: 3 }, USERS, LEVELS), ["Bea"]);
});

test("helpers fall back to Foundry's standard levels when none are given", () => {
  assert.deepEqual(sharingUpdate({ default: 0 }, { viewers: ["p-ari"] }, USERS), { "p-ari": 2 });
});

/* -------------------------------------------- */
/*  The sheet                                    */
/* -------------------------------------------- */

test("the GM sees a share control on a monster sheet, hidden by default", async () => {
  const actor = makeActor(LyrianNPC, { type: "monster", name: "Grub" });
  actor.ownership = { default: 0, "user-gm": 3 };
  const context = await new LyrianActorSheet({ document: actor })._prepareContext({ parts: ["header"] });
  assert.deepEqual(context.sharing, { everyone: false, viewers: "", visible: false });
});

test("a character sheet has no share control", async () => {
  const actor = makeActor(LyrianCharacter, { type: "character", name: "Hero" });
  actor.ownership = { default: 0 };
  const context = await new LyrianActorSheet({ document: actor })._prepareContext({ parts: ["header"] });
  assert.equal(context.sharing, undefined);
});

test("a player with only Limited access sees the name and picture, nothing else", () => {
  const limited = new LyrianActorSheet({ document: { type: "monster", limited: true } });
  assert.deepEqual(Object.keys(limited._configureRenderParts({})), ["limited"]);
  const full = new LyrianActorSheet({ document: { type: "monster", limited: false } });
  const parts = Object.keys(full._configureRenderParts({}));
  assert.ok(parts.includes("main") && parts.includes("header"));
  assert.ok(!parts.includes("limited"));
});

test("a player who owns the actor through the default is never demoted", () => {
  assert.deepEqual(sharingUpdate({ default: 3 }, { viewers: [] }, USERS, LEVELS), {});
  assert.deepEqual(sharingUpdate({ default: 3 }, { everyone: true }, USERS, LEVELS), {});
});

test("a view-only reader keeps tabs and item reading, and loses everything else", () => {
  const css = readFileSync(new URL("../styles/lyrian.css", import.meta.url), "utf8");
  const rule = css.match(/\.is-readonly[^{]*\[data-action\][^{]*\{/)?.[0] ?? "";
  assert.match(rule, /\.window-content/, "the window's own close and menu buttons stay clickable");
  assert.doesNotMatch(rule, /postItem/, "posting to chat needs an owner");
  const sheet = readFileSync(new URL("../module/sheets/actor-sheet.mjs", import.meta.url), "utf8");
  assert.match(sheet, /const READONLY_ALLOWED = '\[data-action="tab"\], \[data-action="editItem"\], \[data-action="openShop"\]';/);
});

test("a sheet the GM hides from a player closes instead of re-rendering", () => {
  let closed = false;
  const sheet = new LyrianActorSheet({
    document: { type: "monster", testUserPermission: () => false }
  });
  Object.defineProperty(sheet, "rendered", { get: () => true });
  sheet.close = () => { closed = true; };
  const savedUser = game.user;
  game.user = { ...savedUser, isGM: false };
  try {
    assert.equal(sheet._canRender({}), false);
    assert.equal(closed, true);
  } finally {
    game.user = savedUser;
  }
});
