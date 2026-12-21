const SYSTEM_ID = "lyrian-chronicles";

/** True when an official equipment reference is a crafting Mod. */
export function isCraftingMod(item) {
  return item?.type === "equipment"
    && item.system?.category === "Crafting Mods"
    && Boolean(item.system?.modSlot);
}

/** Normalize display-name variants used by the approved Mod target lists. */
export function normalizeModTargetName(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[’']/g, "")
    .replace(/\bshepards?\b/gi, "shepherd")
    .replace(/\bshepherds?\b/gi, "shepherd")
    .replace(/\bcamoflage\b/gi, "camouflage")
    .replace(/\bcross[ -]?bow\b/gi, "crossbow")
    .replace(/\bone[ -]?handed\b/gi, "one handed")
    .replace(/\btwo[ -]?handed\b/gi, "two handed")
    .replace(/\(treated as[^)]*\)/gi, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function targetAliases(item) {
  const official = item?.getFlag?.(SYSTEM_ID, "officialEquipment")
    ?? item?.flags?.[SYSTEM_ID]?.officialEquipment;
  const stockName = official?.sourceName;
  // A renamed official item answers to its stock name as well.
  if (stockName && stockName !== item?.name) {
    return new Set([...nameAliases(item), ...nameAliases({ ...item, name: stockName })]);
  }
  return nameAliases(item);
}

function nameAliases(item) {
  const aliases = new Set([normalizeModTargetName(item?.name)]);
  if (/^cannon \(two-handed\)$/i.test(item?.name ?? "")) {
    aliases.add(normalizeModTargetName("Cannon"));
  }
  if (/^chainsaw artifice \(two-handed weapon\)$/i.test(item?.name ?? "")) {
    aliases.add(normalizeModTargetName("Chainsaw"));
  }
  // The official items are plain "Hori" and "Sickle"; the Mod lists name
  // their one-handed forms, so without these neither could take its Mods.
  if (/^hori$/i.test(item?.name ?? "")) {
    aliases.add(normalizeModTargetName("Hori (One-Handed)"));
  }
  if (/^sickle$/i.test(item?.name ?? "")) {
    aliases.add(normalizeModTargetName("Sickle (One-Handed)"));
  }
  if (/^longsword \(one-handed\/two-handed\)$/i.test(item?.name ?? "")) {
    aliases.add(normalizeModTargetName("Longsword (Versatile)"));
  }
  if (item?.type === "armor") {
    const categories = {
      clothing: ["Clothing", "Armor (Clothing)"],
      light: ["Light Armor", "Armor (Light)"],
      medium: ["Medium Armor", "Armor (Medium)"],
      heavy: ["Heavy Armor", "Armor (Heavy)"],
      shield: ["Shield"],
      greatshield: ["Greatshield", "Great Shield", "Shield (Great)"]
    };
    for (const alias of categories[item.system?.category] ?? []) {
      aliases.add(normalizeModTargetName(alias));
    }
  }
  return aliases;
}

function isInstalledMod(item) {
  return Boolean(item?.getFlag?.(SYSTEM_ID, "installedMod")
    ?? item?.flags?.[SYSTEM_ID]?.installedMod);
}

/** Determine whether one owned Item is a valid installation target. */
export function isCompatibleModTarget(mod, target) {
  if (!target || isInstalledMod(target)) return false;
  const craftingType = String(mod?.system?.craftingType ?? "");

  if (craftingType === "Universal Weapon") return target.type === "weapon";
  if (craftingType === "Universal Armor") {
    return target.type === "armor"
      && ["clothing", "light", "medium", "heavy"].includes(target.system?.category);
  }
  if (craftingType === "Universal Artifice") {
    const official = target.getFlag?.(SYSTEM_ID, "officialEquipment")
      ?? target.flags?.[SYSTEM_ID]?.officialEquipment;
    return /artifice/i.test(official?.category ?? "");
  }

  const allowed = mod?.system?.compatibleTargets ?? [];
  if (!allowed.length) return false;
  const aliases = targetAliases(target);
  return allowed.some((name) => aliases.has(normalizeModTargetName(name)));
}

/** Return all compatible owned targets without changing their order. */
export function compatibleModTargets(mod, items) {
  return Array.from(items ?? []).filter((item) => isCompatibleModTarget(mod, item));
}

/** Serializable association stored on the installed embedded Mod copy. */
export function installedModFlag(mod, target) {
  return {
    targetItemId: target.id,
    targetName: target.name,
    slot: mod.system?.modSlot ?? "",
    craftingType: mod.system?.craftingType ?? "",
    compatibleTargets: Array.from(mod.system?.compatibleTargets ?? []),
    craftingPoints: Math.max(0, Math.trunc(Number(mod.system?.craftingPoints) || 0)),
    stableId: mod.system?.stableId ?? "",
    sourceUuid: mod.uuid ?? ""
  };
}

function installedFlagOf(item) {
  return item?.getFlag?.(SYSTEM_ID, "installedMod")
    ?? item?.flags?.[SYSTEM_ID]?.installedMod
    ?? null;
}

/** The slots a Mod's slot text names: "A", "B", "Frame", "C", or "A, Frame". */
export function modSlotsOf(text) {
  return String(text ?? "")
    .split(/\s*(?:,|\/|&|\band\b)\s*/i)
    .map((slot) => slot.trim())
    .filter(Boolean);
}

/**
 * The first slot `wanted` needs that one of `taken` already fills, or null.
 * An item has one A, one B and one Frame slot. C slots come from artifice
 * parts and an artifice can have several, so they never clash here.
 */
export function sharedExclusiveSlot(wanted, taken = []) {
  const needs = modSlotsOf(wanted).filter((slot) => slot.toLowerCase() !== "c");
  for (const text of taken) {
    for (const slot of modSlotsOf(text)) {
      const clash = needs.find((need) => need.toLowerCase() === slot.toLowerCase());
      if (clash) return clash;
    }
  }
  return null;
}

/** The Mod already installed on `target` in a slot `mod` needs, or null. */
export function modInSlot(mod, target, items) {
  if (!target) return null;
  for (const item of Array.from(items ?? [])) {
    const flag = installedFlagOf(item);
    if (flag?.targetItemId !== target.id) continue;
    const slot = sharedExclusiveSlot(mod?.system?.modSlot, [flag.slot]);
    if (slot) return { item, slot };
  }
  return null;
}

/** The Mods installed on one owned item. */
export function modsInstalledOn(hostId, items) {
  return Array.from(items ?? []).filter((item) => installedFlagOf(item)?.targetItemId === hostId);
}

/**
 * Item data that puts an installed Mod back in the Mod Stock as a real Mod.
 *
 * The installed copy is Gear, which has no craftingType, slot or target list,
 * so on its own it can never be installed again. `source` is the Mod's
 * compendium entry when it can still be found; otherwise the Mod is rebuilt
 * from what the install flag recorded.
 */
export function stockModData(installed, source = null) {
  const data = typeof installed?.toObject === "function" ? installed.toObject() : (installed ?? {});
  const flag = installedFlagOf(installed) ?? {};
  const base = source ? structuredClone(source) : {};
  // A Mod fitted by a crafting project was never converted, so its own
  // system data is still whole and is the best source after the compendium.
  const system = source
    ? { ...(base.system ?? {}) }
    : data.type === "equipment"
      ? { ...(data.system ?? {}) }
      : {
      description: data.system?.description ?? "",
      source: data.system?.source ?? "",
      sourceUrl: data.system?.sourceUrl ?? "",
      sourceHash: data.system?.sourceHash ?? "",
      rulebookVersion: data.system?.rulebookVersion ?? "",
      stableId: flag.stableId || data.system?.stableId || "",
      relationships: data.system?.relationships ?? {},
      subType: "Mod",
      craftingPoints: Math.max(0, Math.trunc(Number(flag.craftingPoints) || 0))
    };
  system.category = "Crafting Mods";
  system.modSlot ||= flag.slot ?? "";
  system.craftingType ||= flag.craftingType ?? "";
  if (!system.compatibleTargets?.length) system.compatibleTargets = [...(flag.compatibleTargets ?? [])];
  system.quantity = 1;
  const flags = structuredClone(data.flags ?? {});
  if (flags[SYSTEM_ID]) {
    delete flags[SYSTEM_ID].installedMod;
    delete flags[SYSTEM_ID].officialEquipment;
  }
  return {
    name: data.name || base.name || "",
    type: "equipment",
    img: data.img || base.img,
    system,
    flags
  };
}

/* -------------------------------------------- */
/*  Artifice C slots                             */
/* -------------------------------------------- */

/**
 * How many C mod slots an artifice has when nothing says otherwise. The
 * crafting guide (Artificing Materials): "Iron Artifice Parts — 1 C mod slot";
 * the special materials give more (Tamahagane 2, Mithril 3, Orichalcum 4,
 * Escudo 5).
 */
export const DEFAULT_ARTIFICE_C_SLOTS = 1;

const plainText = (value) => String(value ?? "").replace(/<[^>]*>/g, " ");

/** Whether an owned item is an artifice, which is what holds C mods. */
export function isArtificeHost(item) {
  const official = item?.getFlag?.(SYSTEM_ID, "officialEquipment")
    ?? item?.flags?.[SYSTEM_ID]?.officialEquipment;
  return /artifice/i.test(official?.category ?? "");
}

/** The C mod slots an artifice has: its own record, or the Iron default. */
export function artificeCSlots(item) {
  const raw = item?.getFlag?.(SYSTEM_ID, "artificeSlots") ?? item?.flags?.[SYSTEM_ID]?.artificeSlots;
  const value = Math.trunc(Number(raw));
  return raw !== undefined && raw !== null && raw !== "" && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_ARTIFICE_C_SLOTS;
}

/**
 * How many C slots a Mod fills. A C mod fills one. Some Mods in other slots
 * say they fill more ("Re-usable … This also takes up 2 C slots").
 */
export function modCSlotCost(mod) {
  const flag = installedFlagOf(mod);
  const slots = modSlotsOf(mod?.system?.modSlot || flag?.slot);
  let cost = slots.some((slot) => slot.toLowerCase() === "c") ? 1 : 0;
  const text = `${plainText(mod?.system?.description)} ${plainText(mod?.system?.effect)}`;
  const extra = text.match(/takes?\s+up\s+(\d+)\s+(?:more\s+|additional\s+)?C[- ]?(?:mod\s+)?slots?/i);
  if (extra) cost += Number(extra[1]);
  return cost;
}

/** The C slots already filled on one owned artifice. */
export function cSlotsUsedOn(hostId, items) {
  return modsInstalledOn(hostId, items).reduce((total, mod) => total + modCSlotCost(mod), 0);
}

/**
 * Whether a Mod fits in the C slots an artifice has left.
 * @returns {{needed:number, used:number, capacity:number}|null} null when it fits
 */
export function cSlotOverflow(mod, { used = 0, capacity = DEFAULT_ARTIFICE_C_SLOTS } = {}) {
  const needed = modCSlotCost(mod);
  if (!needed || used + needed <= capacity) return null;
  return { needed, used, capacity };
}

/**
 * The C mod slots a craft's artifice parts give: the best "N C mod slot"
 * among the materials, or 0 when none of them says.
 */
export function cSlotsFromMaterials(items = []) {
  let best = 0;
  for (const item of items ?? []) {
    const text = `${plainText(item?.system?.description)} ${plainText(item?.system?.effect)}`;
    const match = text.match(/(\d+)\s+C\s+mod\s+slots?/i);
    if (match) best = Math.max(best, Number(match[1]));
  }
  return best;
}
