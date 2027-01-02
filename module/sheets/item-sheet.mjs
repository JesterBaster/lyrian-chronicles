import { rulebookEffect } from "../rules/ability-effects.mjs";
import { itemChatStats } from "../rules/item-summary.mjs";
import { LYRIAN } from "../config.mjs";
import { raceSkillGrant } from "../rules/progression.mjs";
import { artificeCSlots, cSlotsUsedOn, isArtificeHost } from "../rules/mod-installation.mjs";

const { ItemSheetV2 } = foundry.applications.sheets;
const { HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * A single sheet class that swaps its body template based on item type.
 */
export class LyrianItemSheet extends HandlebarsApplicationMixin(ItemSheetV2) {
  static DEFAULT_OPTIONS = {
    classes: ["lyrian", "sheet", "item"],
    position: { width: 680, height: 760 },
    window: { resizable: true },
    form: { submitOnChange: true },
    actions: {
      toggleKeyword: LyrianItemSheet.#onToggleKeyword
    }
  };

  static PARTS = {
    header: { template: "systems/lyrian-chronicles/templates/item/header.hbs" },
    body: { template: "systems/lyrian-chronicles/templates/item/body.hbs" },
    description: { template: "systems/lyrian-chronicles/templates/item/description.hbs" }
  };

  /* -------------------------------------------- */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const item = this.document;

    context.item = item;
    context.system = item.system;
    context.config = LYRIAN;
    context.editable = this.isEditable;
    context.isGM = Boolean(game.user?.isGM);
    context.systemFields = item.system.schema.fields;
    context.type = item.type;
    context.summaryChips = this.#buildSummaryChips(item);
    // Someone who can only read the item gets its numbers, not an empty page.
    context.readerStats = !this.isEditable && ["weapon", "armor", "gear", "injury"].includes(item.type)
      ? itemChatStats(item, {
        localize: (key) => game.i18n.localize(key),
        localizeKey: (table, key) => {
          const entry = LYRIAN[table]?.[key];
          const label = typeof entry === "string" ? entry : entry?.label;
          return label ? game.i18n.localize(label) : key;
        }
      }) : [];
    // An ability the rules table rolls by itself, unless it is set up by hand.
    context.rulebookEffect = rulebookEffect(item);
    context.hasSourceLink = /^https?:\/\//.test(item.system.sourceUrl ?? "");
    // An artifice's C mod slots, set by the artifice parts it was made from.
    context.artificeSlots = isArtificeHost(item) ? {
      capacity: artificeCSlots(item),
      used: item.actor ? cSlotsUsedOn(item.id, item.actor.items) : 0
    } : null;

    context.enrichedDescription =
      await foundry.applications.ux.TextEditor.implementation.enrichHTML(
        item.system.description ?? "",
        { relativeTo: item, rollData: item.getRollData() }
      );

    context.enrichedGuide = await this.#enrich(item.system.guide, item);
    context.enrichedRequirements = await this.#enrich(
      item.system.requirements ?? item.system.requirement,
      item
    );
    context.enrichedRelationships = await this.#enrichRelationships(item);

    // Keyword checkboxes for abilities.
    if (item.type === "ability" || item.type === "monsterAbility") {
      // Offer the automated keywords plus whatever this item already carries,
      // so imported keywords stay visible and removable instead of vanishing.
      const known = new Map(Object.entries(LYRIAN.abilityKeywords));
      for (const key of item.system.keywords ?? []) {
        if (!known.has(key)) known.set(key, null);
      }

      context.keywordChoices = Array.from(known, ([key, label]) => ({
        key,
        label: label
          ? game.i18n.localize(label)
          : key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()),
        active: item.system.keywords?.has(key) ?? false,
        automated: !!label
      }));

      context.enrichedBenefits =
        await foundry.applications.ux.TextEditor.implementation.enrichHTML(
          item.system.benefits ?? "",
          { relativeTo: item, rollData: item.getRollData() }
        );
    }

    if (item.type === "race") {
      const grant = Number(item.system.skillGrant?.points)
        ? item.system.skillGrant
        : raceSkillGrant(item.system.grantedSkills);
      context.raceSkillGrant = grant;
      context.raceSkillChoices = (grant.allowedSkills ?? [])
        .filter((key) => LYRIAN.skills[key])
        .map((key) => ({
          key,
          label: game.i18n.localize(LYRIAN.skills[key].label),
          value: item.system.selectedSkillBonuses?.[key] ?? 0
        }));
    }

    return context;
  }

  /* -------------------------------------------- */

  async #enrich(content, item) {
    if (!content) return "";
    const html = /<\/?[a-z][\s\S]*>/i.test(content)
      ? foundry.utils.cleanHTML(String(content))
      : `<p>${this.#escape(String(content))}</p>`;
    return foundry.applications.ux.TextEditor.implementation.enrichHTML(html, {
      relativeTo: item,
      rollData: item.getRollData()
    });
  }

  #escape(value) {
    return value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  #buildSummaryChips(item) {
    const sys = item.system;
    const chips = [];
    const add = (label, tone = "neutral") => {
      if (label && label !== "—") chips.push({ label, tone });
    };

    switch (item.type) {
      case "keyword":
        add(game.i18n.localize("LYRIAN.UI.Keyword"), "gold");
        break;
      case "breakthrough":
        add(sys.rawCost || game.i18n.format("LYRIAN.UI.ExpAmount", { exp: sys.expCost }), "gold");
        if (sys.repeatable) add(game.i18n.localize("LYRIAN.UI.Repeatable"));
        break;
      case "ability":
        if (sys.isKeyAbility) add(game.i18n.localize("LYRIAN.UI.KeyAbility"), "gold");
        add(sys.costLabel, "resource");
        add(sys.range);
        add(sys.timing && sys.timing !== "action"
          ? game.i18n.localize(LYRIAN.abilityTiming[sys.timing] ?? sys.timing)
          : "");
        break;
      case "class":
        add(game.i18n.format("LYRIAN.UI.TierNumber", { tier: sys.tier }), "gold");
        add(sys.role1);
        add(sys.role2);
        if (sys.difficulty) add(game.i18n.format("LYRIAN.UI.DifficultyValue", {
          difficulty: sys.difficulty
        }));
        break;
      case "race":
        add(game.i18n.localize(sys.raceKind === "ancestry"
          ? "LYRIAN.UI.Ancestry"
          : "LYRIAN.UI.PrimaryRace"), "gold");
        if (sys.raceKind === "ancestry") add(sys.primaryRace);
        break;
      case "equipment":
        add(sys.category, "gold");
        add(sys.subType);
        add(sys.cost ? game.i18n.format("LYRIAN.UI.CostValue", { cost: sys.cost }) : "", "resource");
        add(sys.modSlot ? game.i18n.format("LYRIAN.UI.SlotValue", { slot: sys.modSlot }) : "");
        add(sys.craftingPoints ? game.i18n.format("LYRIAN.UI.CraftingPointsValue", {
          points: sys.craftingPoints
        }) : "");
        if (sys.burden) add(game.i18n.format("LYRIAN.UI.BurdenValue", { burden: sys.burden }));
        break;
      case "monsterAbility":
        add(game.i18n.localize(LYRIAN.abilityTiming[sys.timing] ?? "LYRIAN.UI.Passive"), "gold");
        add(sys.costLabel, "resource");
        add(sys.range);
        break;
    }
    return chips;
  }

  async #enrichRelationships(item) {
    const links = item.system.relationships?._links ?? [];
    if (!links.length) return "";
    return foundry.applications.ux.TextEditor.implementation.enrichHTML(
      `<p>${links.map((link) => `@UUID[${this.#escape(String(link.uuid ?? ""))}]{${this.#escape(String(link.name ?? ""))}}`).join(" · ")}</p>`,
      { relativeTo: item }
    );
  }

  /* -------------------------------------------- */

  static async #onToggleKeyword(event, target) {
    const key = target.dataset.keyword;
    const keywords = new Set(this.document.system.keywords ?? []);
    if (keywords.has(key)) keywords.delete(key);
    else keywords.add(key);
    await this.document.update({ "system.keywords": Array.from(keywords) });
  }
}
