import { runExclusiveActorAction } from "../rules/action-transactions.mjs";
import { canOfferFrom, selectTradeAuthority } from "../rules/trade-routing.mjs";
import { matchingStack, planPurchase, planSale } from "../rules/shop.mjs";
import { createGoods, removeGoods, runSettlement } from "./trade-service.mjs";

const SYSTEM_ID = "lyrian-chronicles";
const SOCKET_NAMESPACE = `system.${SYSTEM_ID}`;
const CHANNEL = "shop";

let bound = false;

/** Shops a player can walk into: every NPC the GM has opened as one. */
export function openShops() {
  return Array.from(game.actors ?? [])
    .filter((actor) => actor.type !== "character" && actor.system.shop?.open)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The shop itself, not a token's own copy of it: there is one shelf. */
export function shopActor(actor) {
  return actor?.isToken ? game.actors.get(actor.id) ?? actor : actor;
}

/** How long to wait for the GM's client before saying nobody answered. */
const ANSWER_WITHIN = 10_000;
const waiting = new Map();
let requests = 0;

/**
 * Buy or sell. A player can't write to the shop, so one GM's client carries it
 * out; nobody has to accept anything, the GM did that by opening the shop.
 * @returns {Promise<{ok: boolean, reason?: string}>}  Once it is done or refused.
 */
export async function requestShop({ type, shopUuid, actorUuid, itemId, quantity }) {
  const authority = selectTradeAuthority(game.users);
  if (!authority) return announce({ ok: false, reason: "NoGM" });
  const request = { type, shopUuid, actorUuid, itemId, quantity: Number(quantity) || 0 };
  if (authority.id === game.user.id) return announce(await carryOut(request, game.user));

  const requestId = `${game.user.id}:${Date.now()}:${requests += 1}`;
  const answer = new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(requestId);
      resolve({ ok: false, reason: "NoAnswer" });
    }, ANSWER_WITHIN);
    waiting.set(requestId, (result) => {
      clearTimeout(timer);
      waiting.delete(requestId);
      resolve(result);
    });
  });
  game.socket.emit(SOCKET_NAMESPACE, { channel: CHANNEL, ...request, requestId, authorityId: authority.id });
  return announce(await answer);
}

function announce(result) {
  if (!result.ok) ui.notifications.warn(game.i18n.localize(`LYRIAN.Shop.Refused.${result.reason}`));
  return result;
}

/** On the GM's client, one at a time with trades: both move the same goods. */
function carryOut(request, user) {
  return runSettlement(async () => {
    const [shop, actor] = await Promise.all([fromUuid(request.shopUuid), fromUuid(request.actorUuid)]);
    // The request came over a socket, so who may do this is checked here.
    if (!shop || shop.type === "character" || actor?.type !== "character" || !canOfferFrom({ user, actor })) {
      return { ok: false, reason: "Gone" };
    }
    // Under the lock every action takes: a potion being drunk just now is
    // counted again when it is gone, not sold as well.
    const action = await runExclusiveActorAction(actor, () => settle(request, shop, actor));
    return action.started ? action.value : { ok: false, reason: "Busy" };
  }).catch((error) => {
    console.error("Lyrian Chronicles | A sale failed", error);
    ui.notifications.error(game.i18n.localize("LYRIAN.Shop.FailedGM"), { permanent: true });
    return { ok: false, reason: "Failed" };
  });
}

async function settle(request, shop, actor) {
  const buying = request.type === "buy";
  const plan = buying
    ? planPurchase({ shop, buyerClim: actor.system.clim, itemId: request.itemId, quantity: request.quantity })
    : planSale({ shop, seller: actor, itemId: request.itemId, quantity: request.quantity });
  if (!plan.ok) return { ok: false, reason: plan.reason };

  const { unlimited } = shop.system.shop;
  const pay = (who, amount) => who.update({
    "system.clim": Math.max(0, (Number(who.system.clim) || 0) + amount)
  });
  // In an order where stopping half way gives nobody something for nothing.
  if (buying) {
    await pay(actor, -plan.total);
    try {
      await deliver(actor, plan);
    } catch (error) {
      await pay(actor, plan.total);
      throw error;
    }
    await takeAway(shop, plan);
    if (!unlimited) await pay(shop, plan.total);
  } else {
    const undo = [];
    try {
      await removeGoods(actor, plan, undo);
      // A shop that never runs out doesn't fill up either.
      if (!unlimited) await deliver(shop, plan);
    } catch (error) {
      for (const step of undo.reverse()) await step();
      throw error;
    }
    await pay(actor, plan.total);
    if (!unlimited) await pay(shop, -plan.total);
  }
  await postReceipt({ buying, actor, shop, plan });
  Hooks.callAll("lyrianShop", { ...request, name: plan.name, quantity: plan.count, total: plan.total });
  return { ok: true };
}

/** Hand the goods over: onto a stack of the same thing, or as new items. */
async function deliver(receiver, { hosts }) {
  const [host] = hosts;
  const stack = host.mods.length ? null : matchingStack(host.data, receiver.items);
  if (!stack) return createGoods(receiver, hosts);
  return stack.update({ "system.quantity": (Number(stack.system.quantity) || 0) + host.data.system.quantity });
}

async function takeAway(owner, { sourceUpdates, sourceDeletes }) {
  if (sourceUpdates.length) await owner.updateEmbeddedDocuments("Item", sourceUpdates);
  if (sourceDeletes.length) await owner.deleteEmbeddedDocuments("Item", [...new Set(sourceDeletes)]);
}

async function postReceipt({ buying, actor, shop, plan }) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${SYSTEM_ID}/templates/chat/shop-card.hbs`, {
      shop,
      total: plan.total,
      icon: buying ? "fa-solid fa-basket-shopping" : "fa-solid fa-coins",
      text: game.i18n.format(buying ? "LYRIAN.Shop.Bought" : "LYRIAN.Shop.Sold", {
        name: actor.name, item: plan.name, count: plan.count, shop: shop.name
      })
    }
  );
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
}

/** Put the shop's door in chat, for players to walk through. */
export async function postShopInvite(shop) {
  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${SYSTEM_ID}/templates/chat/shop-card.hbs`,
    { shop, text: game.i18n.format("LYRIAN.Shop.Invite", { shop: shop.name }), invite: true }
  );
  return ChatMessage.create({ content, flags: { [SYSTEM_ID]: { shop: shop.uuid } } });
}

/** Open the shop window, on a given shop or the first one open. */
export async function openShopWindow({ shop = null, actor = null } = {}) {
  const target = shopActor(shop) ?? openShops()[0] ?? null;
  if (!target || (!target.system.shop?.open && !game.user.isGM)) {
    ui.notifications.info(game.i18n.localize(shop ? "LYRIAN.Shop.Refused.Closed" : "LYRIAN.Shop.NoneOpen"));
    return null;
  }
  const { LyrianShop } = await import("../apps/shop.mjs");
  // One shop window: walking into another shop changes it.
  const open = foundry.applications.instances?.get?.("lyrian-shop");
  if (open instanceof LyrianShop) {
    open.shop = target;
    if (actor?.type === "character") open.actor = actor;
    open.bringToFront?.();
    return open.render();
  }
  return new LyrianShop({ shop: target, actor }).render(true);
}

async function onMessage(message, senderId) {
  if (message?.channel !== CHANNEL) return;
  if (message.type === "result") {
    // Only a GM's client carries out a sale, so only a GM reports one.
    if (message.userId === game.user.id && game.users.get(senderId)?.isGM) {
      waiting.get(message.requestId)?.(message.result ?? { ok: false, reason: "Failed" });
    }
    return;
  }
  if (!["buy", "sell"].includes(message.type) || message.authorityId !== game.user.id) return;
  if (selectTradeAuthority(game.users)?.id !== game.user.id) return;
  const user = game.users.get(senderId);
  if (!user) return;
  const result = await carryOut(message, user);
  game.socket.emit(SOCKET_NAMESPACE, {
    channel: CHANNEL, type: "result", userId: user.id, requestId: message.requestId, result
  });
}

/** Listen for shop requests. Safe to call more than once. */
export function initializeShops() {
  if (bound) return false;
  game.socket.on(SOCKET_NAMESPACE, onMessage);
  bound = true;
  return true;
}
