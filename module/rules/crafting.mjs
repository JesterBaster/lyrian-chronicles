function whole(value, fallback = 0) {
  const number = Number(value);
  return Number.isInteger(number) ? number : fallback;
}

/**
 * Item types a project may forge from scratch.
 *
 * Anything else — abilities, classes, races — is granted by progression rather
 * than crafted, so allowing them here would produce items no rule can price.
 */
export const CUSTOM_OUTPUT_TYPES = Object.freeze(["weapon", "armor", "gear"]);

/** Return a serializable crafting project with safe schema defaults. */
export function normalizeCraftProject(project = {}) {
  const customType = String(project.customType ?? "");
  // A project written before the points rework carries a DC instead of a
  // target. Reading it as the target keeps an in-flight project meaningful
  // rather than silently resetting it to the default.
  const required = project.requiredPoints ?? project.dc;
  return {
    name: String(project.name ?? ""),
    skill: String(project.skill ?? "blacksmith"),
    requiredPoints: Math.max(0, whole(required, 30)),
    // "By default, when you initiate crafting you are given 5 Crafting Dice."
    craftingDice: Math.max(0, whole(project.craftingDice, 5)),
    // C mod slots the craft's artifice parts give, recorded as the materials
    // go in (0 when none of them says).
    artificeSlots: Math.max(0, whole(project.artificeSlots, 0)),
    // A crafting tool's two bonuses: one on every crafting roll, one applied
    // once when the craft is settled. Signed, because a GM may want a penalty.
    diceBonus: whole(project.diceBonus, 0),
    finishBonus: whole(project.finishBonus, 0),
    points: Math.max(0, whole(project.points, 0)),
    diceSpent: Math.max(0, whole(project.diceSpent, 0)),
    usedActions: Array.from(project.usedActions ?? [], (key) => String(key ?? ""))
      .filter(Boolean),
    installedMods: Array.from(project.installedMods ?? [], (mod) => ({
      itemId: String(mod?.itemId ?? ""),
      name: String(mod?.name ?? ""),
      cost: Math.max(0, whole(mod?.cost, 0))
    })),
    finished: Boolean(project.finished),
    materials: Array.from(project.materials ?? [], (material) => ({
      itemId: String(material?.itemId ?? ""),
      quantity: Math.max(0, whole(material?.quantity, 0))
    })),
    mods: Array.from(project.mods ?? [], (mod) => ({
      itemId: String(mod?.itemId ?? "")
    })),
    outputUuid: String(project.outputUuid ?? ""),
    outputName: String(project.outputName ?? ""),
    customType: CUSTOM_OUTPUT_TYPES.includes(customType) ? customType : "",
    customName: String(project.customName ?? ""),
    attempts: Math.max(0, whole(project.attempts, 0)),
    completed: Boolean(project.completed)
  };
}

function ownedItem(items, itemId) {
  if (typeof items?.get === "function") return items.get(itemId);
  return Array.from(items ?? []).find((item) => item?.id === itemId);
}

/**
 * Validate and aggregate material consumption without mutating documents.
 * Repeated rows for the same stack are combined before availability is tested.
 */
export function planCraftMaterials({ materials = [], items = [], consume = true } = {}) {
  if (!consume) return { ok: true, shortages: [], updates: [], spent: [] };

  const required = new Map();
  for (const line of materials) {
    const itemId = String(line?.itemId ?? "");
    const quantity = Math.max(0, whole(line?.quantity, 0));
    if (!itemId || !quantity) continue;
    required.set(itemId, (required.get(itemId) ?? 0) + quantity);
  }

  const shortages = [];
  const updates = [];
  const spent = [];
  for (const [itemId, quantity] of required) {
    const item = ownedItem(items, itemId);
    const available = item?.type === "gear"
      ? Math.max(0, whole(item.system?.quantity, 0))
      : 0;
    if (!item || item.type !== "gear" || available < quantity) {
      shortages.push({
        itemId,
        name: item?.name ?? itemId,
        required: quantity,
        available
      });
      continue;
    }
    updates.push({ _id: item.id, "system.quantity": available - quantity });
    spent.push({ itemId: item.id, name: item.name, quantity });
  }

  return { ok: shortages.length === 0, shortages, updates, spent };
}

/** How many an alchemy craft makes. */
export const ALCHEMY_BATCH = 3;

/** Whether item data is an Elixir, Potion, Flask, Poison or Salve. */
export function isAlchemyOutput(data) {
  const official = data?.flags?.["lyrian-chronicles"]?.officialEquipment ?? data?.system ?? {};
  return data?.type !== "weapon" && data?.type !== "armor" && official.category === "Alchemy";
}

/** The craft skill an output is made with, or "" when the entry doesn't say. */
export function craftSkillFor(item) {
  const system = item?.system ?? {};
  const official = item?.getFlag?.("lyrian-chronicles", "officialEquipment")
    ?? item?.flags?.["lyrian-chronicles"]?.officialEquipment ?? system;
  if (official.category === "Alchemy") return "alchemist";
  if (official.category === "Artifice" && !/fuel/i.test(official.subType ?? "")) return "artificer";
  return {
    Alchemy: "alchemist", Armorsmithing: "armorsmith", Artificing: "artificer",
    Blacksmithing: "blacksmith", Carpentry: "carpenter"
  }[system.craftingType] ?? (item?.type === "armor" ? "armorsmith" : "");
}

/**
 * Decide what a successful attempt should create.
 *
 * A project either copies a linked document, forges a bare item of a chosen
 * type, or does both — a linked base renamed by `customName` is how a player
 * makes "their" longsword rather than a stock one. Stats on a forged item are
 * left at their schema defaults and edited on the item sheet afterwards;
 * inventing values here would invent balance the rulebook does not set.
 */
export function resolveCraftOutput({ project = {}, base = null, fallbackName = "" } = {}) {
  const customName = String(project.customName ?? "").trim();

  if (base?.toObject) {
    const data = base.toObject();
    delete data._id;
    // One like it, not the stack it came from, nor worn, in a rig or on a
    // shelf because that one was. A compendium entry has none of this.
    if (data.type !== "equipment" && data.system) {
      if ("quantity" in data.system) data.system.quantity = 1;
      if ("equipped" in data.system) data.system.equipped = false;
      if ("inCarrier" in data.system) data.system.inCarrier = 0;
      if ("stored" in data.system) data.system.stored = false;
      for (const key of ["shopPrice", "shopHidden", "installedMod"]) delete data.flags?.["lyrian-chronicles"]?.[key];
    }
    if (customName) data.name = customName;
    return { ok: true, data, custom: Boolean(customName), fromBase: true };
  }

  const customType = String(project.customType ?? "");
  if (CUSTOM_OUTPUT_TYPES.includes(customType)) {
    const name = customName || String(project.name ?? "").trim() || fallbackName;
    return {
      ok: true,
      custom: true,
      fromBase: false,
      data: { name, type: customType, system: {} }
    };
  }

  return { ok: false, custom: false, fromBase: false, data: null };
}

/**
 * Resolve the owned Mods a project installs into its result.
 *
 * Rows naming a stack that is no longer carried are reported rather than
 * silently dropped, so a stale project does not quietly forge a bare item.
 * A Mod that does not fit what is being made is reported the same way: the
 * output is checked before any material is spent, because installing an
 * armour Mod into a sword is not a thing the rules allow.
 *
 * @param {object}   [options]
 * @param {object[]} [options.mods]     The project's mod rows.
 * @param {object[]} [options.items]    Everything the actor owns.
 * @param {object}   [options.output]   The item data a success would create.
 * @param {(mod: object, target: object) => boolean} [options.isCompatible]
 */
export function planCraftMods({
  mods = [],
  items = [],
  output = null,
  isCompatible = null
} = {}) {
  const missing = [];
  const incompatible = [];
  const resolved = [];
  const seen = new Set();

  for (const line of mods) {
    const itemId = String(line?.itemId ?? "");
    if (!itemId) continue;
    const item = ownedItem(items, itemId);
    if (!item) {
      missing.push({ itemId, name: itemId });
      continue;
    }
    // One stack installs once. A row repeated by a mis-click would otherwise
    // install the same Mod twice and consume a stack that is not there.
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    if (output && isCompatible && !isCompatible(item, output)) {
      incompatible.push({ itemId, name: item.name ?? itemId });
      continue;
    }
    resolved.push(item);
  }

  return {
    ok: missing.length === 0 && incompatible.length === 0,
    missing,
    incompatible,
    mods: resolved
  };
}

/** Build the stable payload stored on craft chat messages and emitted by the hook. */
export function buildCraftPayload({
  actorUuid,
  projectIndex,
  project,
  skillLabel,
  roll = null,
  success,
  materials,
  consumed,
  mods = [],
  custom = false,
  outputType = "",
  status = null,
  value = null
}) {
  return {
    actorUuid,
    projectIndex,
    projectName: project.name,
    skill: project.skill,
    skillLabel,
    requiredPoints: project.requiredPoints,
    points: project.points,
    // Settling a craft carries no roll of its own — the dice were rolled by
    // the actions that led here — so this is null rather than a fabricated
    // zero that a consumer would read as a roll that happened.
    roll: roll ? { total: roll.total, formula: roll.formula } : null,
    status: status ? { ...status } : null,
    // The Book Price the craft came to, or null when it failed and produced
    // nothing to price.
    value: value ? { ...value } : null,
    success: Boolean(success),
    materials: Array.from(materials ?? [], ({ itemId, name, quantity }) => ({
      itemId, name, quantity
    })),
    consumed: Boolean(consumed),
    outputUuid: project.outputUuid,
    outputName: project.outputName,
    custom: Boolean(custom),
    outputType: String(outputType ?? ""),
    mods: Array.from(mods ?? [], ({ id, name }) => ({ itemId: id, name })),
    attempts: project.attempts
  };
}

/* -------------------------------------------- */
/*  Crafting expertise                           */
/* -------------------------------------------- */

const IRREGULAR_SINGULARS = { staves: "staff", knives: "knife", greaves: "greave" };

/**
 * The forms a word may take, singular or plural: "axes" is "axe", "boxes" is
 * "box", "bows" is "bow". Both sides are expanded, so a match on any form
 * counts and no single guess at the singular can miss.
 */
function wordForms(word) {
  const forms = new Set([word]);
  if (IRREGULAR_SINGULARS[word]) forms.add(IRREGULAR_SINGULARS[word]);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) forms.add(word.slice(0, -1));
  if (word.length > 4 && word.endsWith("es")) forms.add(word.slice(0, -2));
  return forms;
}

function craftWords(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/<[^>]*>/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * The expertise that applies to a craft, or null.
 *
 * Rulebook 0.13.3, Rules, Crafting: "D10 + Crafting Skill (+Expertise) +
 * Modifiers. For example if you are crafting a longsword and you have
 * Blacksmithing 5 and Longsword 10, then your crafting bonus would be +15."
 * The expertise is the one for what is being made, so it counts only when
 * every word of it names the output ("Bows" for a Bow (Two-Handed), "Light
 * Armor" for Armor (Light)). Of several that do, the highest applies.
 * @param {Array<{name:string, rank?:number, total?:number}>} expertises
 * @param {string[]} describing   Names, categories and types of the output.
 */
export function matchingCraftExpertise(expertises = [], describing = []) {
  const output = new Set(craftWords(describing.join(" ")).flatMap((word) => [...wordForms(word)]));
  if (!output.size) return null;
  let best = null;
  for (const expertise of expertises ?? []) {
    const words = craftWords(expertise?.name);
    if (!words.length || !words.every((word) => [...wordForms(word)].some((form) => output.has(form)))) continue;
    const score = Number(expertise.total ?? expertise.rank ?? 0);
    if (!best || score > Number(best.total ?? best.rank ?? 0)) best = expertise;
  }
  return best;
}
