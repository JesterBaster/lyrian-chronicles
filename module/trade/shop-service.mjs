import { canOfferFrom, selectTradeAuthority } from "../rules/trade-routing.mjs";
import { matchingStack, planPurchase, planSale } from "../rules/shop.mjs";
import { moveGoods, runSettlement } from "./trade-service.mjs";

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

/**
 * Buy or sell. A player can't write to the shop, so one GM's client carries it
 * out; nobody has to accept anything, the GM did that by opening the shop.
 */
export async function requestShop({ type, shopUuid, actorUuid, itemId, quantity }) {
  const authority = selectTradeAuthority(game.users);
  if (!authority) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Shop.NoGM"));
    return null;
  }
  const request = { type, shopUuid, actorUuid, itemId, quantity: Number(quantity) || 0 };
  if (authority.id === game.user.id) return announce(await carryOut(request, game.user));
  game.socket.emit(SOCKET_NAMESPACE, { channel: CHANNEL, ...request, authorityId: authority.id });
  return null;
}

function announce(result) {
  if (!result.ok) ui.notifications.warn(game.i18n.format(`LYRIAN.Shop.Refused.${result.reason}`, result));
  return result;
}

/** On the GM's client, one at a time with trades: both move the same goods. */
function carryOut(request, user) {
  return runSettlement(async () => {
    const [shop, actor] = await Promise.all([fromUuid(request.shopUuid), fromUuid(request.actorUuid)]);
    // The request came over a socket, so who may do this is checked here.
    if (!shop || shop.type === "character" || actor?.type !== "character" || !canOfferFrom({ user, actor })) {
      return { ok: false, reason: "Gone", name: "" };
    }
    const buying = request.type === "buy";
    const plan = buying
      ? planPurchase({ shop, buyerClim: actor.system.clim, itemId: request.itemId, quantity: request.quantity })
      : planSale({ shop, seller: actor, itemId: request.itemId, quantity: request.quantity });
    if (!plan.ok) return { ok: false, reason: plan.reason, name: shop.name };

    const { unlimited } = shop.system.shop;
    if (buying) await buyInto(actor, shop, plan);
    // A shop that never runs out doesn't fill up either.
    else if (unlimited) await takeAway(actor, plan);
    else await moveGoods(actor, shop, plan);

    const sign = buying ? -1 : 1;
    await actor.update({ "system.clim": Math.max(0, (Number(actor.system.clim) || 0) + sign * plan.total) });
    if (!unlimited) {
      await shop.update({ "system.clim": Math.max(0, (Number(shop.system.clim) || 0) - sign * plan.total) });
    }
    await postReceipt({ buying, actor, shop, plan });
    Hooks.callAll("lyrianShop", { ...request, name: plan.name, quantity: plan.count, total: plan.total });
    return { ok: true, name: plan.name };
  });
}

async function buyInto(buyer, shop, plan) {
  const [host] = plan.hosts;
  const stack = host.mods.length ? null : matchingStack(host.data, buyer.items);
  if (!stack) return moveGoods(shop, buyer, plan);
  await stack.update({ "system.quantity": (Number(stack.system.quantity) || 0) + host.data.system.quantity });
  return takeAway(shop, plan);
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
    if (message.userId === game.user.id && game.users.get(senderId)?.isGM) announce(message.result ?? {});
    return;
  }
  if (!["buy", "sell"].includes(message.type) || message.authorityId !== game.user.id) return;
  if (selectTradeAuthority(game.users)?.id !== game.user.id) return;
  const user = game.users.get(senderId);
  if (!user) return;
  const result = await carryOut(message, user);
  if (!result.ok) {
    game.socket.emit(SOCKET_NAMESPACE, { channel: CHANNEL, type: "result", userId: user.id, result });
  }
}

/** Listen for shop requests. Safe to call more than once. */
export function initializeShops() {
  if (bound) return false;
  game.socket.on(SOCKET_NAMESPACE, onMessage);
  bound = true;
  return true;
}
