import { modClim } from "./craft-value.mjs";
import { installedModsFor, isTradeable, planTradeSide, stackSize } from "./trade.mjs";

/**
 * An NPC that is a shop: what it sells, what it pays, and what one sale moves.
 *
 * The rulebook prices every item but says nothing about what a shop pays for
 * one, so both ends are the GM's percentages. Nothing here touches a document;
 * the GM's client carries out what these functions describe.
 */
const SYSTEM_ID = "lyrian-chronicles";
/** One click is never more than this many. */
export const MAX_SHOP_QUANTITY = 99;

const flag = (item, key) => item?.flags?.[SYSTEM_ID]?.[key] ?? item?.getFlag?.(SYSTEM_ID, key);
const whole = (value) => Math.max(0, Math.trunc(Number(value) || 0));

function priceIn(text) {
  const match = String(text ?? "").replaceAll(",", "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}

/** An item's listed price in Clim, 0 when it has none. */
export function listedPrice(item) {
  return whole(item?.system?.value) || priceIn(item?.system?.cost)
    || priceIn(flag(item, "officialEquipment")?.cost);
}

/**
 * What the Mods fitted to an item add to its price, "25c per 1cp". A crafted
 * item's own value counts them already.
 */
export function moddedPrice(item, items = []) {
  const crafted = priceIn(flag(item, "officialEquipment")?.cost) !== whole(item?.system?.value);
  return crafted ? 0 : installedModsFor(item.id, items)
    .reduce((total, mod) => total + modClim(mod.system?.craftingPoints), 0);
}

/** What a shop asks for one: the GM's own price, or the listed one adjusted. */
export function askingPrice(item, shop = {}, items = []) {
  const own = flag(item, "shopPrice");
  if (own !== undefined && own !== null && own !== "") return whole(own);
  const listed = listedPrice(item) && listedPrice(item) + moddedPrice(item, items);
  return listed ? Math.max(1, Math.round(listed * whole(shop.sellPercent ?? 100) / 100)) : 0;
}

/** The same thing from the same rulebook entry, whoever holds it. */
function sameGoods(a, b) {
  return a.type === b.type && a.name === b.name && listedPrice(a) === listedPrice(b) &&
    (flag(a, "officialEquipment")?.sourceItemId ?? "") === (flag(b, "officialEquipment")?.sourceItemId ?? "");
}

/**
 * What a shop pays for one. Never more than it asks for the same thing, or a
 * discounted potion could be bought and sold back for a profit all day.
 */
export function offeredPrice(item, shop = {}, shelf = [], items = []) {
  const percent = Math.min(whole(shop.buyPercent ?? 50), whole(shop.sellPercent ?? 100));
  const mods = moddedPrice(item, items);
  // The same item with the same Mods: the shelf's own price is the most.
  const asked = Array.from(shelf)
    .filter((entry) => sameGoods(entry, item) && moddedPrice(entry, shelf) === mods)
    .map((entry) => askingPrice(entry, shop, shelf)).filter((price) => price > 0);
  return Math.min(Math.floor((listedPrice(item) + mods) * percent / 100), ...asked);
}

/** What stands on the shelf. What the shopkeeper wears or wields does not. */
export function shopStock(items = [], shop = {}, { all = false } = {}) {
  const list = Array.from(items);
  return list.filter((item) => isTradeable(item) && !item.system?.equipped && stackSize(item) > 0)
    .map((item) => ({
      id: item.id, name: item.name, img: item.img, type: item.type,
      price: askingPrice(item, shop, list), mods: installedModsFor(item.id, list).length, hidden: Boolean(flag(item, "shopHidden")),
      stock: shop.unlimited ? null : stackSize(item),
      ownPrice: flag(item, "shopPrice") ?? "", listed: listedPrice(item),
      description: item.system?.description ?? ""
    }))
    .filter((row) => all || (!row.hidden && row.price > 0))
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

/** What a character could sell here, with what the shop pays. */
export function sellableItems(items = [], shop = {}, shelf = []) {
  return Array.from(items)
    .filter((item) => isTradeable(item) && !item.system?.equipped && stackSize(item) > 0 && offeredPrice(item, shop, shelf, items) > 0)
    .map((item) => ({
      id: item.id, name: item.name, img: item.img, type: item.type,
      price: offeredPrice(item, shop, shelf, items), stock: stackSize(item), mods: installedModsFor(item.id, items).length
    }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

const refuse = (reason) => ({ ok: false, reason });

/** Goods for a buyer, and what the shelf loses. */
export function planPurchase({ shop, buyerClim = 0, itemId, quantity = 1 } = {}) {
  const settings = shop?.system?.shop ?? {};
  if (!settings.open) return refuse("Closed");
  const count = whole(quantity);
  if (!count) return refuse("Quantity");
  if (count > MAX_SHOP_QUANTITY) return refuse("TooMany");
  const row = shopStock(shop.items, settings).find((entry) => entry.id === itemId);
  if (!row) return refuse("Gone");
  const item = Array.from(shop.items).find((entry) => entry.id === itemId);
  if (!settings.unlimited && count > row.stock) return refuse("Stock");
  const total = row.price * count;
  if (total > whole(buyerClim)) return refuse("Clim");

  const side = { items: [{ itemId, quantity: settings.unlimited ? stackSize(item) : count }] };
  const { hosts, sourceUpdates, sourceDeletes } = planTradeSide({ side, items: shop.items });
  const result = { ok: true, reason: "", name: item.name, count, total, hosts, sourceUpdates, sourceDeletes };
  if (!settings.unlimited) return result;
  // The shelf stays as it is: copies go out, one row for a stack.
  const stacked = "quantity" in (hosts[0].data.system ?? {});
  if (stacked) hosts[0].data.system.quantity = count;
  return {
    ...result, sourceUpdates: [], sourceDeletes: [],
    hosts: stacked ? hosts : Array.from({ length: count }, () => structuredClone(hosts[0]))
  };
}

/** Goods from a seller, and what the shop pays. */
export function planSale({ shop, seller, itemId, quantity = 1 } = {}) {
  const settings = shop?.system?.shop ?? {};
  if (!settings.open) return refuse("Closed");
  if (!settings.buys) return refuse("NotBuying");
  const count = whole(quantity);
  if (!count) return refuse("Quantity");
  if (count > MAX_SHOP_QUANTITY) return refuse("TooMany");
  const row = sellableItems(seller?.items, settings, shop.items).find((entry) => entry.id === itemId);
  if (!row) return refuse("Gone");
  if (count > row.stock) return refuse("Stock");
  const total = row.price * count;
  if (!settings.unlimited && total > whole(shop.system.clim)) return refuse("ShopClim");
  const plan = planTradeSide({ side: { items: [{ itemId, quantity: count }] }, items: seller.items });
  return { ok: true, reason: "", name: row.name, count, total, ...plan };
}

/**
 * A stack the buyer already has that these goods belong on, so ten potions
 * bought one by one are one row of ten.
 */
export function matchingStack(data, items = []) {
  if (data?.type !== "gear") return null;
  const source = flag(data, "officialEquipment")?.sourceItemId ?? "";
  return Array.from(items).find((item) => item.type === "gear" && item.name === data.name &&
    !flag(item, "installedMod") && !installedModsFor(item.id, items).length && (flag(item, "officialEquipment")?.sourceItemId ?? "") === source &&
    whole(item.system?.value) === whole(data.system?.value) &&
    whole(item.system?.burden) === whole(data.system?.burden)) ?? null;
}
