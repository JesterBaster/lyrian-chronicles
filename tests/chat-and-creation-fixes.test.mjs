import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { harness } from "./fixtures/creation-harness.mjs";
import { attackOutcome, resultCardContext } from "../module/rules/result-card.mjs";
import { spentSummary } from "../module/rules/ability-refund.mjs";

/** The 0.6.65 bug list: stat lists, expertise, result cards, used or shown. */
const { action, restore, wizard, LYRIAN, LyrianCharacterCreation } = await harness();
test.after(restore);
const LANG = JSON.parse(readFileSync("lang/en.json", "utf8"));

test("a value another stat has is not offered again", async () => {
  const run = wizard();
  run.state.mainAssign = { agility: 5 };
  run.state.subAssign = { reason: 5, fitness: 1 };
  const context = await run.app._prepareContext();
  const options = (list, key) => context[list].find((stat) => stat.key === key).options;
  assert.deepEqual(options("mainStats", "power"), [4, 3]);
  assert.deepEqual(options("mainStats", "agility"), [5, 4, 3]);
  assert.deepEqual(options("subStats", "cunning"), [4, 3, 2]);
  run.state.mainAssign = { agility: 4 };
  assert.deepEqual((await run.app._prepareContext()).mainStats.find((stat) => stat.key === "power").options, [5, 4, 3],
    "the array has two 4s, so one is left");
});

test("typing an expertise does not redraw the window, so the click on Add lands", async () => {
  const run = wizard();
  let renders = 0;
  run.app.render = () => { renders += 1; return run.app; };
  const change = LyrianCharacterCreation.DEFAULT_OPTIONS.form.handler;
  await change.call(run.app, { target: { name: "newExpertise.skill", value: "athletics" } });
  await change.call(run.app, { target: { name: "newExpertise.name", value: "Climbing" } });
  assert.equal(renders, 0);
  run.state.skillSpend = {};
  await action(run.app, "addExpertise", {});
  assert.equal(renders, 1);
  assert.deepEqual(run.state.expertises, [{ skill: "athletics", name: "Climbing", points: 1 }]);
});

test("Add reads the boxes themselves, for a name confirmed with Enter", async () => {
  const run = wizard();
  run.state.skillSpend = {};
  const boxes = { skill: { value: "stealth" }, name: { value: "Shadows" } };
  run.app.element = { querySelector: (selector) => boxes[selector.match(/newExpertise\.(\w+)/)[1]] };
  await action(run.app, "addExpertise", {});
  assert.deepEqual(run.state.expertises, [{ skill: "stealth", name: "Shadows", points: 1 }]);
});

test("each way an attack can end has its own card", () => {
  assert.equal(attackOutcome({ hits: false, defence: "dodge", reason: "dodged" }), "dodged");
  assert.equal(attackOutcome({ hits: false, reason: "missed" }), "missed");
  assert.equal(attackOutcome({ hits: true, defence: "dodge" }), "dodgeFailed");
  assert.equal(attackOutcome({ hits: true, defence: "block" }), "blocked");
  assert.equal(attackOutcome({ hits: true, defence: "none" }), "hit");
  for (const outcome of ["hit", "dodgeFailed", "blocked", "dodged", "missed", "healed", "downed", "mortal"]) {
    assert.ok(LANG[resultCardContext({ outcome }).label], outcome);
  }
  const blockedAll = resultCardContext({ outcome: "blocked", amount: 0, guard: 9 });
  assert.equal(blockedAll.hasAmount, true, "a block that stops everything says 0");
  assert.equal(resultCardContext({ outcome: "dodged" }).hasAmount, false);
});

test("a use says so with its cost, and Show in Chat says it was not used", () => {
  assert.equal(spentSummary({ ap: { value: 1, temp: 1 }, mana: { value: 2, temp: 0 } }), "2 AP, 2 Mana");
  assert.equal(spentSummary(null), "");
  const item = readFileSync("module/documents/item.mjs", "utf8");
  const sheet = readFileSync("module/sheets/actor-sheet.mjs", "utf8");
  assert.match(item, /this\.postToChat\(\{ used: true, spent \}\)/);
  assert.match(sheet.slice(sheet.indexOf("static async #onPostItem")), /await item\?\.postToChat\(\);/);
  assert.match(LANG["LYRIAN.Result.Shows"], /Not used/);
  assert.ok(LYRIAN.attackTypes.light.label);
});
