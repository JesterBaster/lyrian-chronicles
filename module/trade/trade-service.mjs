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

async function performSettlement(offer) {

  const from = await fromUuid(offer.fromUuid);
  const to = await fromUuid(offer.toUuid);
  if (!from || !to) {
    return ui.notifications.warn(game.i18n.localize("LYRIAN.Trade.MissingActor"));
  }

  const plan = planTrade({
    offer,
    from: { items: from.items, clim: from.system.clim },
    to: { items: to.items, clim: to.system.clim }
  });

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

  await moveGoods(from, to, plan.fromSide);
  await moveGoods(to, from, plan.toSide);

  const purses = settleClim({
    fromClim: from.system.clim,
    toClim: to.system.clim,
    give: plan.fromSide.clim,
    take: plan.toSide.clim
  });
  if (purses.from !== undefined) await from.update({ "system.clim": purses.from });
  if (purses.to !== undefined) await to.update({ "system.clim": purses.to });

  await postTradeCard({ ...card, settled: true });
  Hooks.callAll("lyrianTrade", { offer, settled: true });
  return offer;
}

/** Create the receiver's copies, then remove the giver's originals. */
export async function moveGoods(giver, receiver, side) {
  if (!side.hosts.length && !side.sourceDeletes.length && !side.sourceUpdates.length) return;

  for (const host of side.hosts) {
    // Only a character's proficiency is worked out from their sheet; anyone
    // else is taken to know how to use what they are handed.
    if (receiver.type !== "character" && host.data.system && "proficient" in host.data.system) {
      host.data.system.proficient = true;
    } else if (receiver.type === "character" && requiredProficiency(host.data)) {
      // The seller's training doesn't come with the sword.
      host.data.system.proficient = false;
    }
    const [created] = await receiver.createEmbeddedDocuments("Item", [host.data]);
    if (!created || !host.mods.length) continue;
    // The Mod names its host by id, and the copy has a new one.
    await receiver.createEmbeddedDocuments("Item", host.mods.map(
      (mod) => repointInstalledMod(mod, created.id, created.name)));
  }

  // Removed only once the copies exist, so a failure loses nothing.
  if (side.sourceUpdates.length) {
    await giver.updateEmbeddedDocuments("Item", side.sourceUpdates);
  }
  if (side.sourceDeletes.length) {
    await giver.deleteEmbeddedDocuments("Item", [...new Set(side.sourceDeletes)]);
  }
}

async function postTradeCard({ offer, settled, reason = "", give, take }) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${SYSTEM_ID}/templates/chat/trade-card.hbs`,
    { offer, settled, reason, give, take }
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
  if (!canOfferFrom({ user: proposer, actor: from }) ||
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
