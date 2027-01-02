import { runExclusiveActorAction } from "../rules/action-transactions.mjs";
import { requiredProficiency } from "../rules/equipment-import.mjs";
import {
  isEmptyOffer,
  normalizeTradeOffer,
  planTrade,
  repointInstalledMod,
  settleClim
} from "../rules/trade.mjs";
import {
  canOfferFrom,
  canRespond,
  canSettle,
  respondersFor,
  selectTradeAuthority
} from "../rules/trade-routing.mjs";

const SYSTEM_ID = "lyrian-chronicles";
const SOCKET_NAMESPACE = `system.${SYSTEM_ID}`;
/** Distinguishes trade traffic from the action-lock protocol on the same channel. */
const CHANNEL = "trade";

/** Offers this client is waiting on or has been asked to answer. */
const openOffers = new Map();
/** Review windows open here, so a finished offer can take its window with it. */
const reviews = new Map();
/** Offers this client has settled. One offer moves goods once. */
const settledOffers = new Set();
/** Settlements run one after another: two may want the same item. */
let settling = Promise.resolve();

/** Every offer id seen here. An id belongs to the first offer that came with it. */
const seenOffers = new Set();

/** The offer is over, however it ended. */
function forgetOffer(id) {
  openOffers.delete(id);
  const review = reviews.get(id);
  reviews.delete(id);
  review?.close?.();
}

let bound = false;

function emit(payload) {
  game.socket.emit(SOCKET_NAMESPACE, { channel: CHANNEL, ...payload });
}

function offerId() {
  return `${game.user.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

/* -------------------------------------------- */
/*  Sending                                      */
/* -------------------------------------------- */

/**
 * Offer a trade from one actor to another.
 *
 * The offer is only a message: nothing moves until the other side accepts and
 * a GM settles it.
 */
export async function proposeTrade(offer) {
  const normalized = normalizeTradeOffer({ ...offer, id: offerId() });
  const from = await fromUuid(normalized.fromUuid);
  const to = await fromUuid(normalized.toUuid);

  if (!from || !to) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.MissingActor"));
  }
  if (!canOfferFrom({ user: game.user, actor: from })) {
    return ui.notifications.warn(game.i18n.format("LYRIAN.Trade.NotYours", { name: from.name }));
  }
  if (isEmptyOffer(normalized)) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.Empty"));
  }

  const responders = respondersFor(to, game.users);
  // Nobody but this GM could answer, and a GM may move goods without asking.
  if (canSettle(game.user) && responders.length && responders.every((user) => user.id === game.user.id)) {
    normalized.fromName = from.name;
    normalized.toName = to.name;
    // Refused for a shortage: the window stays open to correct it.
    const settled = await settleTrade(normalized);
    return settled?.toUuid ? normalized : null;
  }
  if (!responders.length) {
    return ui.notifications.warn(game.i18n.format("LYRIAN.Trade.NobodyToAsk", { name: to.name }));
  }

  normalized.fromName = from.name;
  normalized.toName = to.name;
  const message = { type: "offer", offer: normalized, userId: game.user.id };
  openOffers.set(normalized.id, message);
  emit(message);

  ui.notifications.info(game.i18n.format("LYRIAN.Trade.Sent", { name: to.name }));
  return normalized;
}

/* -------------------------------------------- */
/*  Receiving                                    */
/* -------------------------------------------- */

async function receiveOffer(message) {
  const offer = normalizeTradeOffer(message.offer);
  // Before anything is awaited: a second offer under the same id would take
  // the place of the one being looked at.
  if (!offer.id || seenOffers.has(offer.id) || openOffers.has(offer.id) || settledOffers.has(offer.id)) return;
  seenOffers.add(offer.id);
  const to = await fromUuid(offer.toUuid);
  if (!to) return;
  if (!canRespond({ user: game.user, target: to, initiatorUserId: message.userId })) return;

  openOffers.set(offer.id, message);
  const { LyrianTradeReview } = await import("../apps/trade-review.mjs");
  // Answered while the window's code was loading.
  if (openOffers.get(offer.id) !== message) return;
  const review = new LyrianTradeReview({
    id: `lyrian-trade-review-${offer.id.replace(/[^a-z0-9]+/gi, "-")}`,
    offer,
    initiatorUserId: message.userId
  });
  reviews.set(offer.id, review);
  review.render(true);
}

/** Answer an offer. Declining tells the proposer; accepting asks a GM to settle. */
export async function respondToTrade(offer, accepted) {
  const message = openOffers.get(offer.id);
  if (!message) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.AlreadyAnswered"));
    return null;
  }
  const initiatorUserId = message.userId ?? "";
  // A GM closing their copy doesn't answer for a player who was asked.
  if (!accepted && game.user.isGM) {
    const asked = respondersFor(await fromUuid(offer.toUuid), game.users)
      .some((user) => !user.isGM && user.id !== initiatorUserId);
    // Only the window goes: this client still settles it if they accept.
    if (asked) {
      reviews.delete(offer.id);
      return null;
    }
  }
  // Checked first, so the offer is still there when a GM comes back.
  if (accepted && !selectTradeAuthority(game.users)) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.NoGM"));
    return null;
  }
  openOffers.delete(offer.id);

  if (!accepted) {
    emit({ type: "declined", offer, initiatorUserId });
    return null;
  }

  const authority = selectTradeAuthority(game.users);

  // Exactly one client settles. Accepting as the authority settles here and
  // sends nothing; anyone else asks the authority and waits. Doing both would
  // apply the same trade twice and duplicate everything in it.
  if (authority.id === game.user.id) return settleTrade(offer);

  emit({ type: "settle", offer, userId: game.user.id, authorityId: authority.id });
  ui.notifications.info(game.i18n.localize("LYRIAN.Trade.AwaitingGM"));
  return null;
}

/* -------------------------------------------- */
/*  Settling                                     */
/* -------------------------------------------- */

/**
 * Move the goods.
 *
 * Both sides are validated together immediately beforehand, because the gap
 * between offering and accepting is exactly when someone spends the coin they
 * promised. If either side has fallen short, nothing moves at all.
 */
export async function settleTrade(rawOffer) {
  if (!canSettle(game.user)) return null;
  const offer = normalizeTradeOffer(rawOffer);
  if (offer.id) {
    if (settledOffers.has(offer.id)) return null;
    settledOffers.add(offer.id);
    forgetOffer(offer.id);
    emit({ type: "closed", offer: { id: offer.id } });
  }
  return runSettlement(() => performSettlement(offer));
}

/** Carry out one settlement after the ones before it. Shops use this too. */
export function runSettlement(operation) {
  const run = settling.then(operation);
  settling = run.catch(() => {});
  return run;
}

/** How long a trade waits for somebody in the middle of an action. */
const LOCK_TRIES = 20;
const LOCK_WAIT = 250;

/**
 * Hold both actors, the way every action holds its own: a potion being drunk
 * can't be traded as well. Always in the same order, so two trades between the
 * same two never wait for each other.
 */
async function withBoth(from, to, operation) {
  const [first, second] = [from, to].sort((a, b) => String(a.uuid) < String(b.uuid) ? -1 : 1);
  for (let attempt = 1; ; attempt += 1) {
    const outer = await runExclusiveActorAction(first, () => first === second
      ? operation().then((value) => ({ started: true, value }))
      : runExclusiveActorAction(second, operation));
    if (outer.started && outer.value.started) return outer.value;
    if (attempt >= LOCK_TRIES) return { started: false };
    await new Promise((resolve) => { setTimeout(resolve, LOCK_WAIT); });
  }
}

async function performSettlement(offer) {
  const from = await fromUuid(offer.fromUuid);
  const to = await fromUuid(offer.toUuid);
  if (!from || !to) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.MissingActor"));
  }
  const action = await withBoth(from, to, () => exchange(offer, from, to));
  if (action.started) return action.value;
  return notMoved(offer, {
    give: describeSide(from, offer.give), take: describeSide(to, offer.take)
  });
}

/** Said on a card, so both players know to make the offer again. */
async function notMoved(offer, card) {
  ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.Refused"));
  await postTradeCard({ ...card, offer, settled: false, retry: true });
  return null;
}

async function exchange(offer, from, to) {
  const planNow = () => planTrade({
    offer,
    from: { items: from.items, clim: from.system.clim },
    to: { items: to.items, clim: to.system.clim }
  });
  const plan = planNow();

  if (!plan.ok) {
    const shortage = plan.shortages[0];
    ui.notifications.warn(shortage
      ? game.i18n.format("LYRIAN.Trade.Short", {
          name: shortage.name, required: shortage.required, available: shortage.available
        })
      : game.i18n.localize("LYRIAN.Trade.Refused"));
    await postTradeCard({
      offer,
      settled: false,
      reason: plan.reason,
      give: describeSide(from, offer.give),
      take: describeSide(to, offer.take)
    });
    return null;
  }

  // Described before anything moves: afterwards the giver no longer holds the
  // items, so every name on the card would fall back to a raw id.
  const card = {
    offer,
    give: describeSide(from, offer.give),
    take: describeSide(to, offer.take)
  };

  // All of it or none of it: every step leaves behind how to undo it. Both
  // sides' copies come first, so nobody gives anything before they all exist.
  const undo = [];
  try {
    for (const [receiver, side] of [[to, plan.fromSide], [from, plan.toSide]]) {
      const ids = await createGoods(receiver, side.hosts);
      undo.push(() => takeBack(receiver, ids));
    }
    // An item can be deleted or used up while the copies are being made.
    const now = planNow();
    const originals = ({ fromSide, toSide }) => JSON.stringify(
      [fromSide, toSide].map((side) => [side.sourceUpdates, side.sourceDeletes]));
    if (!now.ok || originals(now) !== originals(plan)) throw new Error("What was offered is no longer there");

    const purses = settleClim({
      fromClim: from.system.clim,
      toClim: to.system.clim,
      give: plan.fromSide.clim,
      take: plan.toSide.clim
    });
    for (const [owner, clim] of [[from, purses.from], [to, purses.to]]) {
      if (clim === undefined) continue;
      const before = owner.system.clim;
      await owner.update({ "system.clim": clim });
      if (owner.system.clim !== clim) throw new Error(`${owner.name}'s Clim could not be changed`);
      undo.push(() => owner.update({ "system.clim": before }));
    }
    await removeGoods(from, plan.fromSide, undo);
    await removeGoods(to, plan.toSide, undo);
  } catch (error) {
    console.error("Lyrian Chronicles | A trade could not be settled", error);
    try {
      for (const step of undo.reverse()) await step();
    } catch (problem) {
      // Stops here, before the copies are taken back: if somebody's own item
      // can't be returned, its copy is the only one left.
      console.error("Lyrian Chronicles | A trade could not be undone", problem);
      ui.notifications.error(game.i18n.localize("LYRIAN.Trade.HalfDone"), { permanent: true });
      await postTradeCard({ ...card, settled: false });
      return null;
    }
    return notMoved(offer, card);
  }

  await postTradeCard({ ...card, settled: true });
  Hooks.callAll("lyrianTrade", { offer, settled: true });
  return offer;
}

async function takeBack(receiver, ids) {
  const left = ids.filter((id) => receiver.items.get(id));
  if (left.length) await receiver.deleteEmbeddedDocuments("Item", left);
}

/** The receiver's copies, all of them or none. Returns their ids. */
export async function createGoods(receiver, hosts) {
  const ids = [];
  const create = async (data) => {
    const created = await receiver.createEmbeddedDocuments("Item", data) ?? [];
    ids.push(...created.map((item) => item.id));
    // A module can refuse a new item without an error.
    if (created.length < data.length) throw new Error(`${receiver.name} could not be given ${data[0].name}`);
    return created;
  };
  try {
    for (const host of hosts) await createHost(receiver, host, create);
  } catch (error) {
    await takeBack(receiver, ids);
    throw error;
  }
  return ids;
}

async function createHost(receiver, host, create) {
  // Only a character's proficiency is worked out from their sheet; anyone
  // else is taken to know how to use what they are handed.
  if (receiver.type !== "character" && host.data.system && "proficient" in host.data.system) {
    host.data.system.proficient = true;
  } else if (receiver.type === "character" && requiredProficiency(host.data)) {
    // The seller's training doesn't come with the sword.
    host.data.system.proficient = false;
  }
  const [created] = await create([host.data]);
  if (!host.mods.length) return;
  // The Mod names its host by id, and the copy has a new one.
  await create(host.mods.map((mod) => repointInstalledMod(mod, created.id, created.name)));
}

/** Take the originals away, adding to `undo` how to give them back. */
export async function removeGoods(giver, side, undo) {
  if (side.sourceUpdates.length) {
    const before = side.sourceUpdates.map(({ _id }) => (
      { _id, "system.quantity": giver.items.get(_id).system.quantity }));
    await giver.updateEmbeddedDocuments("Item", side.sourceUpdates);
    undo.push(() => giver.updateEmbeddedDocuments("Item", before));
    if (side.sourceUpdates.some((change) => giver.items.get(change._id).system.quantity !== change["system.quantity"])) {
      throw new Error(`${giver.name} still has what was handed over`);
    }
  }
  if (side.sourceDeletes.length) {
    const ids = [...new Set(side.sourceDeletes)];
    const kept = ids.map((id) => giver.items.get(id).toObject());
    undo.push(async () => {
      const lost = kept.filter((item) => !giver.items.get(item._id));
      if (lost.length) await giver.createEmbeddedDocuments("Item", lost, { keepId: true });
    });
    await giver.deleteEmbeddedDocuments("Item", ids);
    // A module can refuse that too without an error.
    if (ids.some((id) => giver.items.get(id))) throw new Error(`${giver.name} still has what was handed over`);
  }
}

async function postTradeCard({ offer, settled, reason = "", retry = false, give, take }) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${SYSTEM_ID}/templates/chat/trade-card.hbs`,
    { offer, settled, reason, retry, give, take }
  );
  return ChatMessage.create({ content });
}

/** Names and pictures for one side, read while the goods are still there. */
function describeSide(actor, side) {
  const items = side.items.map((line) => {
    const item = actor?.items?.get(line.itemId);
    return { name: item?.name ?? line.itemId, quantity: line.quantity, img: item?.img };
  });
  return { items, clim: side.clim, any: items.length > 0 || side.clim > 0 };
}

/* -------------------------------------------- */
/*  Wiring                                       */
/* -------------------------------------------- */

async function onMessage(message, senderId) {
  if (message?.channel !== CHANNEL) return;
  // Foundry passes the id of the user who emitted the message. Prefer it to
  // the id written in the payload, which the sender chose.
  if (senderId) message = { ...message, userId: senderId };

  if (message.type === "offer") return receiveOffer(message);

  if (message.type === "settle") {
    // Addressed to one GM, and re-checked here rather than trusted: the
    // sender chose the address as well as the contents.
    if (message.authorityId !== game.user.id) return;
    if (selectTradeAuthority(game.users)?.id !== game.user.id) return;
    const offer = await verifiedSettlement(message);
    if (offer) await settleTrade(offer);
    return;
  }

  // Only the GM who settled it says so; anyone else's word closes nothing.
  if (message.type === "closed") {
    if (game.users.get(message.userId)?.isGM) forgetOffer(message.offer?.id);
    return;
  }

  if (message.type === "declined") {
    const original = openOffers.get(message.offer?.id);
    if (!original) return;
    const target = await fromUuid(original.offer?.toUuid);
    if (!canRespond({
      user: game.users.get(message.userId), target, initiatorUserId: original.userId
    })) return;
    forgetOffer(message.offer.id);
    if (original.userId !== game.user.id) return;
    ui.notifications.info(game.i18n.format("LYRIAN.Trade.Declined", {
      name: message.offer?.toName ?? ""
    }));
  }
}

/**
 * The offer a settle request may put through, or null.
 *
 * The GM settles the offer it received when it was made, never the contents of
 * the settle request: otherwise anyone could send "settle" with someone else's
 * actor on the giving side and have the GM move their goods. The proposer must
 * still be allowed to offer from the giving actor, and the user asking to
 * settle must be allowed to answer for the receiving one.
 */
async function verifiedSettlement(message) {
  const original = openOffers.get(message.offer?.id);
  if (!original) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.Refused"));
    return null;
  }
  const offer = normalizeTradeOffer(original.offer);
  const [from, to] = await Promise.all([fromUuid(offer.fromUuid), fromUuid(offer.toUuid)]);
  const proposer = game.users.get(original.userId);
  const responder = game.users.get(message.userId);
  // What was accepted has to be what this GM is about to settle.
  const terms = ({ fromUuid: giver, toUuid: taker, give, take }) => JSON.stringify([giver, taker, give, take]);
  if (terms(normalizeTradeOffer(message.offer)) !== terms(offer) ||
      !canOfferFrom({ user: proposer, actor: from }) ||
      !canRespond({ user: responder, target: to, initiatorUserId: original.userId })) {
    console.warn("Lyrian Chronicles | Refused a trade settlement that did not match its offer", {
      offerId: offer.id, requestedBy: message.userId
    });
    ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.Refused"));
    return null;
  }
  return offer;
}

/** Listen for trade traffic. Safe to call more than once. */
export function initializeTrading() {
  if (bound) return false;
  game.socket.on(SOCKET_NAMESPACE, onMessage);
  bound = true;
  return true;
}
