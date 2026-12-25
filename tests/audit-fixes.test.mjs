import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { againstDowned, coverGuardBonus, downedTransition, guardForDamage } from "../module/rules/damage.mjs";
import { healedHp } from "../module/rules/healing.mjs";

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const COVER = {
  none: { evasion: 0, guard: 0 },
  low: { evasion: 4, guard: 0 },
  high: { evasion: 6, guard: 1 },
  full: { evasion: 0, guard: 0, untargetable: true }
};

/* Healing ------------------------------------------------------------------ */

test("healing tops HP up to max but never lowers an overheal", () => {
  assert.equal(healedHp({ value: 10, max: 25, amount: 5 }), 15);
  assert.equal(healedHp({ value: 22, max: 25, amount: 5 }), 25);
  // Overhealed to 30/25: a heal used to drop this to 25.
  assert.equal(healedHp({ value: 30, max: 25, amount: 5 }), 30);
  assert.equal(healedHp({ value: -4, max: 25, amount: 5 }), 1);
  assert.equal(healedHp({ value: 10, max: 25, amount: 0 }), 10);
  assert.equal(healedHp({ value: 10, max: 25, amount: -3 }), 10);
});

test("the actor heals and rests through the non-lowering rule", () => {
  const actor = source("module/documents/actor.mjs");
  const heal = actor.slice(actor.indexOf("async applyHealing"), actor.indexOf("async _checkDowned"));
  assert.match(heal, /healedHp\(\{/);
  assert.doesNotMatch(heal, /Math\.min\(this\.system\.hp\.max/);
  const rest = actor.slice(actor.indexOf("async takeRest"), actor.indexOf("async rollInjury"));
  assert.match(rest, /Math\.max\(this\.system\.hp\.value, this\.system\.hp\.max\)/);
  assert.match(rest, /Math\.max\(this\.system\.mana\.value, this\.system\.mana\.max\)/);
});

/* Cover -------------------------------------------------------------------- */

test("High Cover adds 1 Guard against damage; the other covers add none", () => {
  assert.equal(coverGuardBonus(COVER, "high"), 1);
  assert.equal(coverGuardBonus(COVER, "low"), 0);
  assert.equal(coverGuardBonus(COVER, "none"), 0);
  assert.equal(coverGuardBonus(COVER, "bogus"), 0);
  // Pierce still ignores it, because it is part of the Guard passed in.
  assert.equal(guardForDamage({ guard: 3 + coverGuardBonus(COVER, "high") }), 4);
  assert.equal(guardForDamage({ guard: 4, fullPierce: true }), 0);
});

test("applying damage from a card passes the target's cover to the Guard step", () => {
  const entry = source("module/lyrian.mjs");
  const handler = entry.slice(entry.indexOf("async function onChatAction"), entry.indexOf("/*  Hotbar macros"));
  assert.match(handler, /coverGuard: coverGuardBonus\(LYRIAN\.cover, cover\)/);
  assert.match(handler, /for \(const \{ actor, target, cover \} of defenders\)/);
  const actor = source("module/documents/actor.mjs");
  const damage = actor.slice(actor.indexOf("async #applyDamage"), actor.indexOf("async applyHealing"));
  assert.match(damage, /guard: s\.guard \+ cover/);
  assert.match(damage, /blockGuard: s\.blockGuard \+ cover/);
});

/* Downed ------------------------------------------------------------------- */

test("only crossing 0 HP downs a character, and only crossing -max wounds them", () => {
  assert.deepEqual(downedTransition({ previous: 5, hp: 0, max: 25 }), { mortal: false, downed: true });
  // Already down: hit again, not downed again.
  assert.deepEqual(downedTransition({ previous: -3, hp: -8, max: 25 }), { mortal: false, downed: false });
  assert.deepEqual(downedTransition({ previous: -3, hp: -25, max: 25 }), { mortal: true, downed: false });
  assert.deepEqual(downedTransition({ previous: 10, hp: -30, max: 25 }), { mortal: true, downed: true });
  assert.deepEqual(downedTransition({ previous: -30, hp: -40, max: 25 }), { mortal: false, downed: false });
  assert.deepEqual(downedTransition({ previous: 10, hp: 3, max: 25 }), { mortal: false, downed: false });
  // Callers that do not know the old HP keep the old behaviour.
  assert.deepEqual(downedTransition({ hp: -1, max: 25 }), { mortal: false, downed: true });
});

test("damage passes the HP it started from to the downed check", () => {
  const actor = source("module/documents/actor.mjs");
  const damage = actor.slice(actor.indexOf("async #applyDamage"), actor.indexOf("async applyHealing"));
  assert.match(damage, /const previousHp = s\.hp\.value;/);
  assert.match(damage, /this\._checkDowned\(newHp, previousHp\)/);
  const check = actor.slice(actor.indexOf("async _checkDowned"));
  assert.match(check.slice(0, check.indexOf("\n  }\n")), /downedTransition\(\{\s+previous, hp, max, marked:/);
});

test("attacks against a downed character are Sure Hit and Full Pierce", () => {
  assert.deepEqual(againstDowned({ downed: true }), { sureHit: true, hit: true, fullPierce: true });
  assert.deepEqual(againstDowned({ downed: false, hit: true }), { sureHit: false, hit: true, fullPierce: false });
  assert.deepEqual(againstDowned({ downed: false, sureHit: true }), { sureHit: true, hit: false, fullPierce: false });

  const card = source("module/rules/attack-card.mjs");
  assert.match(card, /sureHit \|\| Boolean\(defence\.downed\) \|\|/);
  const actor = source("module/documents/actor.mjs");
  const defences = actor.slice(actor.indexOf("getDefencesAgainst("), actor.indexOf("get spaceOccupied"));
  assert.match(defences, /const downed = Boolean\(this\.statuses\?\.has\?\.\("downed"\)\)/);
  const entry = source("module/lyrian.mjs");
  const handler = entry.slice(entry.indexOf("async function onChatAction"), entry.indexOf("/*  Hotbar macros"));
  assert.match(handler, /sureHit: downed\.sureHit/);
  assert.match(handler, /originalHit: downed\.hit/);
  assert.match(handler, /if \(downed\.fullPierce\) pierce = \{ \.\.\.pierce, fullPierce: true \}/);
});

/* Trade -------------------------------------------------------------------- */

test("a settle request can only put through the offer the GM received", () => {
  const service = source("module/trade/trade-service.mjs");
  const handler = service.slice(service.indexOf('if (message.type === "settle")'));
  const block = handler.slice(0, handler.indexOf("\n\n"));
  // The request's own contents are never settled.
  assert.doesNotMatch(block, /settleTrade\(message\.offer\)/);
  assert.match(block, /verifiedSettlement\(message\)/);

  const verify = service.slice(service.indexOf("async function verifiedSettlement"));
  const body = verify.slice(0, verify.indexOf("\n}\n"));
  assert.match(body, /openOffers\.get\(message\.offer\?\.id\)/);
  assert.match(body, /canOfferFrom\(\{ user: proposer, actor: from \}\)/);
  assert.match(body, /canRespond\(\{ user: responder, target: to, initiatorUserId: original\.userId \}\)/);

  // The sender's identity comes from Foundry when it is given.
  assert.match(service, /async function onMessage\(message, senderId\)/);
  assert.match(service, /if \(senderId\) message = \{ \.\.\.message, userId: senderId \}/);
});
