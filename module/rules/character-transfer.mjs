/**
 * Export a character to a JSON file and import it into another world.
 *
 * The file is a plain Actor document, the same shape Foundry's own sidebar
 * "Export Data" writes, so a GM can also bring it in with "Import Data". What
 * belongs to the world rather than the character is left out: who owns it,
 * which folder it sits in, and the attack cards it has already answered.
 */

import { correctedTiming } from "./ability-timing.mjs";
import { compareVersions } from "./versioning.mjs";
import { raceAmbitionExp } from "./progression.mjs";

const SYSTEM_ID = "lyrian-chronicles";
/** Bumped only if the file layout itself changes. */
export const TRANSFER_FORMAT = 1;

/**
 * The oldest system version whose files this one still reads.
 *
 * A world is migrated when it loads; a file is not, so a file has to be brought
 * forward here instead. Files are never refused for being from before an
 * update: a new world migration that changes character data adds the same
 * change below, and this number stays where it is.
 */
export const OLDEST_CHARACTER_FILE = "0.6.40";

/**
 * What each later migration does to a character file, by version:
 * `"0.7.0": (data) => { ...change data in place... }`. A migration with nothing
 * to do here (monsters, scenes) is listed with an empty function, so that the
 * tests can tell "nothing needed" from "forgotten".
 */
export const CHARACTER_FILE_UPGRADES = Object.freeze({
  // Links a character's tokens in the world. A file's token settings are not used.
  "0.6.67": () => {},
  // Always-on abilities and "0 RP" reactions were saved as actions.
  "0.6.73": (data) => {
    for (const item of Array.isArray(data.items) ? data.items : []) {
      const timing = item?.type === "ability" ? correctedTiming(item.system) : "";
      if (timing) item.system.timing = timing;
    }
  }
});

/** Bring a file's data forward from the version it was written by. */
export function upgradeCharacterFile(data, version, upgrades = CHARACTER_FILE_UPGRADES) {
  if (!version) return data;
  for (const step of Object.keys(upgrades).sort(compareVersions)) {
    if (compareVersions(step, version) > 0) upgrades[step](data);
  }
  return data;
}

/** Actor types a file can carry. NPCs and monsters stay with the GM's tools. */
const TRANSFERABLE = new Set(["character"]);

/** Flags that describe this world's chat log, not the character. */
const WORLD_FLAGS = ["resolvedAttacks"];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function withoutWorldFlags(flags = {}) {
  const copy = clone(flags) ?? {};
  const own = copy[SYSTEM_ID];
  if (own && typeof own === "object") {
    for (const key of WORLD_FLAGS) delete own[key];
    delete own.transfer;
  }
  return copy;
}

/**
 * The file contents for one actor.
 * @param {object} source  actor.toObject()
 * @param {object} [meta]  { systemVersion, coreVersion, world, exportedAt }
 */
export function characterExportData(source = {}, meta = {}) {
  const data = clone(source) ?? {};
  delete data.ownership;
  delete data.folder;
  delete data.sort;
  data.flags = withoutWorldFlags(data.flags);
  data.flags[SYSTEM_ID] ??= {};
  data.flags[SYSTEM_ID].transfer = {
    format: TRANSFER_FORMAT,
    systemVersion: String(meta.systemVersion ?? ""),
    coreVersion: String(meta.coreVersion ?? ""),
    world: String(meta.world ?? ""),
    exportedAt: String(meta.exportedAt ?? "")
  };
  return data;
}

/**
 * The system version a file was written by: ours, or the one Foundry's own
 * "Export Data" records (under _stats since v12, under flags before), or the
 * version the actor was last saved with. "" when the file does not say.
 */
export function exportedSystemVersion(data = {}) {
  const candidates = [
    data?.flags?.[SYSTEM_ID]?.transfer?.systemVersion,
    data?._stats?.exportSource?.systemVersion,
    data?.flags?.exportSource?.systemVersion,
    data?._stats?.systemVersion
  ];
  return String(candidates.find((value) => typeof value === "string" && value) ?? "");
}

/** A file name that survives every operating system. */
export function characterExportFileName(name = "") {
  const slug = String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `lyrian-character-${slug || "unnamed"}.json`;
}

/**
 * Check a file and work out what importing it onto `targetType` would write.
 *
 * Nothing here touches a document, so a bad file is refused before anything
 * on the sheet is deleted.
 *
 * @param {string|object} input   The file's text, or already-parsed data.
 * @param {object} options
 * @param {string} options.targetType  The receiving actor's type.
 * @param {string} [options.minVersion] Oldest system version a file may come
 *   from: the latest world migration. An older character would need migrating,
 *   and migrations only run over a whole world when it is loaded.
 * @param {string} [options.maxVersion] Newest: this world's system version. A
 *   newer file may hold item types or fields this version does not know.
 * @param {string[]} [options.itemTypes] Item types this world can create.
 * @param {string} [options.worldId] This world's id. Art stored in another
 *   world's folder would not load here, so the current art is kept instead.
 * @returns {{ok: true, name: string, update: object, tokenUpdate: object,
 *            items: object[], effects: object[]} | {ok: false, error: string}}
 *   `update` replaces name, art, system data and flags outright (write it with
 *   recursive: false, so nothing of the old character is merged in);
 *   `tokenUpdate` is merged into the prototype token. `error` is a key under
 *   LYRIAN.Transfer.
 */
export function characterImportPlan(input, {
  targetType, minVersion = "", maxVersion = "", itemTypes = null, worldId = ""
} = {}) {
  let data = input;
  if (typeof input === "string") {
    try {
      data = JSON.parse(input);
    } catch {
      return { ok: false, error: "NotJson" };
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "NotActor" };
  if (typeof data.name !== "string" || !data.name.trim() || typeof data.type !== "string") {
    return { ok: false, error: "NotActor" };
  }
  if (!TRANSFERABLE.has(data.type)) return { ok: false, error: "WrongType" };
  if (data.type !== targetType) return { ok: false, error: "WrongType" };
  if (!data.system || typeof data.system !== "object" || Array.isArray(data.system)) {
    return { ok: false, error: "NotActor" };
  }
  const version = exportedSystemVersion(data);
  if (version && minVersion && compareVersions(version, minVersion) < 0) {
    return { ok: false, error: "TooOld", version };
  }
  if (version && maxVersion && compareVersions(version, maxVersion) > 0) {
    return { ok: false, error: "TooNew", version };
  }

  data = upgradeCharacterFile(clone(data), version);

  const list = (value) => (Array.isArray(value) ? value : [])
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map(clone);
  const items = list(data.items);
  const effects = list(data.effects);
  if (Array.isArray(itemTypes) && itemTypes.length) {
    const known = new Set(itemTypes);
    const unknown = [...new Set(items.map((item) => item.type).filter((type) => !known.has(type)))];
    if (unknown.length) return { ok: false, error: "UnknownItems", types: unknown };
  }
  // Embedded ids are kept on purpose: an installed Mod names its host item by
  // id, and so does every racial trait or class feature a race or class
  // granted. Both must survive the move.
  // A hand-edited file can repeat an id; creating both would fail outright.
  for (const group of [items, effects]) {
    const seen = new Set();
    for (const entry of group) {
      if (typeof entry._id !== "string" || !/^[A-Za-z0-9]{16}$/.test(entry._id) || seen.has(entry._id)) {
        delete entry._id;
      } else {
        seen.add(entry._id);
      }
    }
  }

  const update = {
    name: data.name.trim(),
    system: clone(data.system),
    flags: withoutWorldFlags(data.flags)
  };
  const portable = (path) => typeof path === "string" && path &&
    !(worldId && /^worlds\//.test(path) && !path.startsWith(`worlds/${worldId}/`));
  if (portable(data.img)) update.img = data.img;

  // Merged rather than replaced: the receiving world keeps its own token
  // settings (vision, disposition, bars) and takes only the name and art.
  const token = data.prototypeToken;
  const tokenUpdate = { "prototypeToken.name": update.name };
  if (token && typeof token === "object") {
    if (typeof token.name === "string" && token.name) tokenUpdate["prototypeToken.name"] = token.name;
    if (portable(token.texture?.src)) {
      tokenUpdate["prototypeToken.texture.src"] = token.texture.src;
    }
  }

  // Spirit Core counts the race's ambition EXP, and skill caps follow Spirit
  // Core. Read from the incoming race, so the caps are the incoming
  // character's own rather than those of the character being replaced.
  const primaryRace = items.find((item) => item.type === "race" && item.system?.raceKind === "primary");
  const ambitionExp = Number(primaryRace?.system?.ambitionExp) || raceAmbitionExp(primaryRace?.system?.ambition);

  return { ok: true, name: update.name, update, tokenUpdate, items, effects, ambitionExp };
}

/** Values a document changed because this version doesn't accept them. */
function replacedValues(before, after, path = "") {
  if (before === null || typeof before !== "object") {
    // Cleaning trims text and turns "5" into 5; neither loses anything.
    const same = before === after || String(before ?? "").trim() === String(after ?? "").trim();
    return same || after === undefined || /</.test(String(before)) ? [] : [path];
  }
  if (after === null || typeof after !== "object") return after === undefined ? [] : [path];
  return Object.keys(before).flatMap((key) =>
    replacedValues(before[key], after[key], path ? `${path}.${key}` : key));
}

/**
 * Rebuild a plan's data with this version's own documents before writing it.
 *
 * A file from an older version lacks the fields added since. The import
 * replaces the character outright, and Foundry treats an update as partial
 * data: it fills in nothing, so those fields would be missing from the live
 * character and the sheet reading them would break. Building the documents
 * first gives every field its default, runs each model's own data migration,
 * and turns a value this version no longer accepts into a valid one instead of
 * failing the whole import on it.
 *
 * @param {object} plan  From characterImportPlan.
 * @param {object} classes  The document classes: { Actor, Item, ActiveEffect }.
 * @returns {{plan: object, replaced: string[]}} `replaced` names what had to be
 *   changed, for telling the player.
 */
export function completeImportPlan(plan, { Actor, Item, ActiveEffect }) {
  const replaced = [];
  const rebuild = (Document, data, label) => {
    const source = new Document(clone(data), { strict: false, fallback: true }).toObject();
    if (data.system) {
      for (const path of replacedValues(data.system, source.system)) replaced.push(`${label}: ${path}`);
    }
    // A document without an id has a null one, which can't be created with.
    if (!data._id) delete source._id;
    return source;
  };
  const actor = rebuild(Actor, { name: plan.name, type: "character", system: plan.update.system }, plan.name);
  return {
    plan: {
      ...plan,
      update: { ...plan.update, system: actor.system },
      items: plan.items.map((item) => rebuild(Item, item, item.name)),
      effects: ActiveEffect ? plan.effects.map((effect) => rebuild(ActiveEffect, effect, effect.name)) : plan.effects
    },
    replaced
  };
}
