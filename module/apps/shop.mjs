import { MAX_SHOP_QUANTITY, sellableItems, shopStock } from "../rules/shop.mjs";
import { matchesSearch } from "../rules/search-filter.mjs";
import { openShops, postShopInvite, requestShop } from "../trade/shop-service.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const SYSTEM_ID = "lyrian-chronicles";

/**
 * A shop: pick what you want, pay, and it is yours.
 *
 * The GM opens an NPC as a shop, and its inventory is the shelf. For the GM the
 * same window sets prices and hides what isn't for sale.
 */
export class LyrianShop extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor({ shop, actor = null, ...options } = {}) {
    super(options);
    this.shop = shop;
    this.actor = actor?.type === "character" ? actor : null;
    this.side = "buy";
    this.query = "";
    // Item id -> how many, so a redraw doesn't put a typed number back to 1.
    this.counts = new Map();
  }

  static DEFAULT_OPTIONS = {
    id: "lyrian-shop",
    classes: ["lyrian", "lyr-shop"],
    position: { width: 580, height: 640 },
    window: { title: "LYRIAN.Shop.Title", resizable: true },
    actions: {
      showSide: LyrianShop.#onShowSide,
      deal: LyrianShop.#onDeal,
      toggleHidden: LyrianShop.#onToggleHidden,
      invite: LyrianShop.#onInvite
    }
  };

  static PARTS = {
    body: { template: "systems/lyrian-chronicles/templates/apps/shop.hbs", scrollable: [".lyr-shop__list"] }
  };

  /** Characters this user can spend for; their own first. */
  #customers() {
    const mine = Array.from(game.actors).filter((actor) =>
      actor.type === "character" && (game.user.isGM || actor.testUserPermission(game.user, "OWNER")));
    return mine.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What the prices on screen depend on. */
  #basis() {
    return JSON.stringify([this.shop.system.shop, this.shop.system.clim, this.actor?.system.clim,
      Array.from(this.shop.items ?? []).length, Array.from(this.actor?.items ?? []).length]);
  }

  async _prepareContext() {
    const customers = this.#customers();
    if (!this.actor || !customers.includes(this.actor)) {
      this.actor = customers.find((actor) => actor.id === game.user.character?.id) ?? customers[0] ?? null;
    }
    const shops = openShops();
    // The one on screen stays in the list if it closes meanwhile.
    if (!shops.includes(this.shop)) shops.unshift(this.shop);
    const settings = this.shop.system.shop;
    this.#drawn = this.#basis();
    // One that doesn't buy only sells: the buttons have to know it too.
    if (!settings.buys) this.side = "buy";
    const selling = this.side === "sell";
    const purse = Number(this.actor?.system.clim) || 0;
    const rows = selling
      ? sellableItems(this.actor?.items ?? [], settings, this.shop.items)
      : shopStock(this.shop.items, settings, { all: game.user.isGM });
    // A GM's secret notes stay secret, and links read as links.
    if (!selling) {
      await Promise.all(rows.map(async (row) => {
        row.description = row.description && await foundry.applications.ux.TextEditor.implementation.enrichHTML(
          row.description, { secrets: game.user.isGM });
      }));
    }
    return {
      shop: this.shop,
      actor: this.actor,
      shops: shops.map((entry) => ({ uuid: entry.uuid, name: entry.name, selected: entry === this.shop })),
      customers: customers.map((entry) => ({ uuid: entry.uuid, name: entry.name, selected: entry === this.actor })),
      purse,
      selling,
      settings,
      isGM: game.user.isGM,
      canPrice: game.user.isGM && !selling,
      // Never more than it asks, or a purchase could be sold back at a profit.
      buyCapped: settings.buys && settings.buyPercent > settings.sellPercent,
      query: this.query,
      hasPurse: !settings.unlimited,
      shopClim: Number(this.shop.system.clim) || 0,
      rows: rows.map((row) => ({
        ...row,
        maximum: Math.min(row.stock ?? MAX_SHOP_QUANTITY, MAX_SHOP_QUANTITY),
        count: this.counts.get(row.id) ?? 1,
        blocked: !this.actor || !settings.open || !row.price || Boolean(row.hidden) || (!selling && row.price > purse)
          || (selling && !settings.unlimited && row.price > (Number(this.shop.system.clim) || 0))
      }))
    };
  }

  /* -------------------------------------------- */

  #hooks = [];
  #stale = false;
  #drawn = "";

  /** @override Follow the shelf and the purse while the window is open. */
  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    // Not under somebody typing: the next box would lose what is in it. It
    // catches up when they leave the boxes.
    const refresh = foundry.utils.debounce(() => {
      if (!this.rendered) return;
      this.#stale = Boolean(this.element.contains(document.activeElement)
        && document.activeElement.matches('input[type="number"]'));
      if (!this.#stale) this.render();
    }, 50);
    this.element.addEventListener("focusout", () => { if (this.#stale) refresh(); });
    const actorOf = (document) => document.parent ?? document;
    for (const hook of ["updateActor", "createItem", "updateItem", "deleteItem"]) {
      this.#hooks.push([hook, Hooks.on(hook, (document, changes) => {
        const changed = actorOf(document);
        // Another NPC matters only when it opens, closes or changes its name.
        const opened = hook === "updateActor" && (changes?.system?.shop || changes?.name);
        if (changed === this.shop || changed === this.actor || opened) refresh();
      })]);
    }
    // Something was still being saved when the prices were read: a percentage
    // changed on the NPC's sheet, and then this window opened straight away.
    if (this.#drawn !== this.#basis()) refresh();
  }

  /** @override */
  _onClose(options) {
    super._onClose?.(options);
    for (const [hook, id] of this.#hooks) Hooks.off(hook, id);
    this.#hooks = [];
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    const on = (selector, handler) => {
      for (const input of this.element.querySelectorAll(selector)) input.addEventListener("change", handler);
    };
    on("[data-shop-pick]", (event) => {
      this.shop = fromUuidSync(event.currentTarget.value) ?? this.shop;
      this.render();
    });
    on("[data-shop-customer]", (event) => {
      this.actor = fromUuidSync(event.currentTarget.value) ?? this.actor;
      this.render();
    });
    on("[data-shop-price]", async (event) => {
      const { itemId } = event.currentTarget.closest("[data-item-id]").dataset;
      const text = event.currentTarget.value.trim();
      const item = this.shop.items.get(itemId);
      if (text === "") await item?.unsetFlag(SYSTEM_ID, "shopPrice");
      else await item?.setFlag(SYSTEM_ID, "shopPrice", Math.max(0, Math.trunc(Number(text) || 0)));
    });
    on("[data-shop-percent]", async (event) => {
      if (!game.user.isGM) return;
      const { shopPercent: key } = event.currentTarget.dataset;
      const text = event.currentTarget.value.trim();
      const standard = this.shop.system.schema?.fields?.shop?.fields?.[key]?.initial ?? this.shop.system.shop[key];
      await this.shop.update({ [`system.shop.${key}`]: text === "" ? standard : Math.max(0, Math.trunc(Number(text) || 0)) });
      // At once, also when Enter left the cursor in the box.
      this.render();
    });
    on("[data-shop-quantity]", (event) => {
      this.counts.set(event.currentTarget.closest("[data-item-id]").dataset.itemId, Number(event.currentTarget.value) || 1);
    });
    const search = this.element.querySelector("[data-shop-search]");
    search?.addEventListener("input", () => {
      this.query = search.value;
      this.#filter();
    });
    this.#filter();
  }

  /** In the page rather than by drawing again, which would lose the cursor. */
  #filter() {
    for (const row of this.element.querySelectorAll("[data-shop-name]")) {
      row.hidden = !matchesSearch(row.dataset.shopName, this.query);
    }
  }

  /* -------------------------------------------- */

  static #onShowSide(event, target) {
    this.side = target.dataset.side === "sell" ? "sell" : "buy";
    this.render();
  }

  static async #onDeal(event, target) {
    if (!this.actor) return;
    const row = target.closest("[data-item-id]");
    // Until the answer comes, so an impatient second click isn't a second sale.
    target.disabled = true;
    try {
      const result = await requestShop({
        type: this.side,
        shopUuid: this.shop.uuid,
        actorUuid: this.actor.uuid,
        itemId: row.dataset.itemId,
        quantity: row.querySelector("[data-shop-quantity]")?.value ?? 1
      });
      if (result?.ok) this.counts.delete(row.dataset.itemId);
    } finally {
      target.disabled = false;
    }
  }

  static async #onToggleHidden(event, target) {
    if (!game.user.isGM) return;
    const item = this.shop.items.get(target.closest("[data-item-id]").dataset.itemId);
    await item?.setFlag(SYSTEM_ID, "shopHidden", !item.getFlag(SYSTEM_ID, "shopHidden"));
  }

  static async #onInvite() {
    if (game.user.isGM && this.shop.system.shop.open) await postShopInvite(this.shop);
  }
}
