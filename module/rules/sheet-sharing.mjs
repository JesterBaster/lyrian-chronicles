/**
 * Who may look at a monster or NPC sheet.
 *
 * Players see nothing of a monster until the GM shares it. Sharing grants
 * Foundry's Observer level: the player can open and read the sheet, but not
 * change it. These helpers are pure so the permission maths can be tested;
 * the levels come from `CONST.DOCUMENT_OWNERSHIP_LEVELS`.
 */

const FALLBACK_LEVELS = Object.freeze({ INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 });

/** The level a user actually has: their own entry, else the default. */
export function effectiveLevel(ownership = {}, userId, levels = FALLBACK_LEVELS) {
  const own = ownership?.[userId];
  if (Number.isFinite(own) && own !== levels.INHERIT) return own;
  return Number.isFinite(ownership?.default) ? ownership.default : levels.NONE;
}

/** One row per player for the share dialog. GMs see everything and are left out. */
export function sharingRows(ownership = {}, users = [], levels = FALLBACK_LEVELS) {
  return users
    .filter((user) => !user.isGM)
    .map((user) => {
      const level = effectiveLevel(ownership, user.id, levels);
      return {
        id: user.id,
        name: user.name,
        level,
        owner: level >= levels.OWNER,
        viewer: level >= levels.OBSERVER
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether everyone, including players who join later, can view the sheet. */
export function sharedWithEveryone(ownership = {}, levels = FALLBACK_LEVELS) {
  return (ownership?.default ?? levels.NONE) >= levels.OBSERVER;
}

/**
 * The ownership changes that make exactly `viewers` able to view the sheet,
 * or every player when `everyone` is set.
 *
 * Players who own the actor keep owning it. A player who is unticked loses
 * view access (and any Limited access) but nothing more. Only entries that
 * change are returned, so an unchanged dialog writes nothing.
 */
export function sharingUpdate(ownership = {}, { viewers = [], everyone = false } = {}, users = [],
  levels = FALLBACK_LEVELS) {
  const chosen = new Set(viewers);
  const patch = {};
  const currentDefault = Number.isFinite(ownership?.default) ? ownership.default : levels.NONE;
  if (everyone && currentDefault < levels.OBSERVER) patch.default = levels.OBSERVER;
  if (!everyone && currentDefault > levels.NONE && currentDefault < levels.OWNER) patch.default = levels.NONE;
  const nextDefault = patch.default ?? currentDefault;

  for (const user of users) {
    if (user.isGM) continue;
    // An owner stays an owner, whether by their own entry or by the default.
    if (effectiveLevel(ownership, user.id, levels) >= levels.OWNER) continue;
    const own = ownership?.[user.id];
    const want = everyone || chosen.has(user.id) ? levels.OBSERVER : levels.NONE;
    const has = Number.isFinite(own) && own !== levels.INHERIT ? own : nextDefault;
    if (has !== want) patch[user.id] = want;
  }
  return patch;
}

/** Names of the players who can currently view the sheet, for the header. */
export function viewerNames(ownership = {}, users = [], levels = FALLBACK_LEVELS) {
  return sharingRows(ownership, users, levels)
    .filter((row) => row.viewer && !row.owner)
    .map((row) => row.name);
}
