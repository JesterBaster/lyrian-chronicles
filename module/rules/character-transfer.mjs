/**
 * Export a character to a JSON file and import it into another world.
 *
 * The file is a plain Actor document, the same shape Foundry's own sidebar
 * "Export Data" writes, so a GM can also bring it in with "Import Data". What
 * belongs to the world rather than the character is left out: who owns it,
 * which folder it sits in, and the attack cards it has already answered.
 */

import { compareVersions } from "./versioning.mjs";

const SYSTEM_ID = "lyrian-chronicles";
/** Bumped only if the file layout itself changes. */
export const TRANSFER_FORMAT = 1;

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
 * "Export Data" records. "" when the file does not say.
 */
export function exportedSystemVersion(data = {}) {
  const ours = data?.flags?.[SYSTEM_ID]?.transfer?.systemVersion;
  const core = data?.flags?.exportSource?.systemVersion;
  return String(ours || core || "");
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
 * @returns {{ok: true, name: string, update: object, tokenUpdate: object,
 *            items: object[], effects: object[]} | {ok: false, error: string}}
 *   `update` replaces name, art, system data and flags outright (write it with
 *   recursive: false, so nothing of the old character is merged in);
 *   `tokenUpdate` is merged into the prototype token. `error` is a key under
 *   LYRIAN.Transfer.
 */
export function characterImportPlan(input, { targetType, minVersion = "" } = {}) {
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

  const list = (value) => (Array.isArray(value) ? value : [])
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map(clone);
  const items = list(data.items);
  const effects = list(data.effects);
  // Embedded ids are kept on purpose: an installed Mod names its host item by
  // id, and so does every racial trait or class feature a race or class
  // granted. Both must survive the move.
  for (const entry of [...items, ...effects]) {
    if (typeof entry._id !== "string" || !/^[A-Za-z0-9]{16}$/.test(entry._id)) delete entry._id;
  }

  const update = {
    name: data.name.trim(),
    system: clone(data.system),
    flags: withoutWorldFlags(data.flags)
  };
  if (typeof data.img === "string" && data.img) update.img = data.img;

  // Merged rather than replaced: the receiving world keeps its own token
  // settings (vision, disposition, bars) and takes only the name and art.
  const token = data.prototypeToken;
  const tokenUpdate = { "prototypeToken.name": update.name };
  if (token && typeof token === "object") {
    if (typeof token.name === "string" && token.name) tokenUpdate["prototypeToken.name"] = token.name;
    if (typeof token.texture?.src === "string" && token.texture.src) {
      tokenUpdate["prototypeToken.texture.src"] = token.texture.src;
    }
  }

  return { ok: true, name: update.name, update, tokenUpdate, items, effects };
}
