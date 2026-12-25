import { sellableItems, shopStock } from "../rules/shop.mjs";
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

  async _prepareContext() {
    const customers = this.#customers();
    if (!this.actor || !customers.includes(this.actor)) {
      this.actor = customers.find((actor) => actor.id === game.user.character?.id) ?? customers[0] ?? null;
    }
    const shops = openShops();
    if (!shops.includes(this.shop) && game.user.isGM) shops.unshift(this.shop);
    const settings = this.shop.system.shop;
    const selling = this.side === "sell";
    const purse = Number(this.actor?.system.clim) || 0;
    const rows = selling
      ? sellableItems(this.actor?.items ?? [], settings)
      : shopStock(this.shop.items, settings, { all: game.user.isGM });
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
      query: this.query,
      shopClim: settings.unlimited ? null : Number(this.shop.system.clim) || 0,
      rows: rows.map((row) => ({
        ...row,
        maximum: row.stock ?? 99,
        blocked: !this.actor || !settings.open || !row.price || Boolean(row.hidden) || (!selling && row.price > purse)
          || (selling && !settings.unlimited && row.price > (Number(this.shop.system.clim) || 0))
      }))
    };
  }

  /* -------------------------------------------- */

  #hooks = [];

  /** @override Follow the shelf and the purse while the window is open. */
  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    const refresh = foundry.utils.debounce(() => { if (this.rendered) this.render(); }, 50);
    const actorOf = (document) => document.parent ?? document;
    for (const hook of ["updateActor", "createItem", "updateItem", "deleteItem"]) {
      this.#hooks.push([hook, Hooks.on(hook, (document) => {
        const changed = actorOf(document);
        // Which shops are open can change with any NPC.
        if (changed === this.shop || changed === this.actor || (hook === "updateActor" && changed.type !== "character")) refresh();
      })]);
    }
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
    target.disabled = true;
    try {
      await requestShop({
        type: this.side,
        shopUuid: this.shop.uuid,
        actorUuid: this.actor.uuid,
        itemId: row.dataset.itemId,
        quantity: row.querySelector("[data-shop-quantity]")?.value ?? 1
      });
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
