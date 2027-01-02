export function resolvedAttackFlagUpdate({
  systemId,
  resolved = {},
  messageId,
  value,
  limit = 50
} = {}) {
  const entries = Object.entries(resolved)
    .filter(([id]) => id !== messageId)
    .sort(([, a], [, b]) => Number(a?.at ?? 0) - Number(b?.at ?? 0));
  const removeCount = Math.max(0, entries.length - Math.max(0, limit - 1));
  const update = {
    [`flags.${systemId}.resolvedAttacks.${messageId}`]: value
  };
  for (const [id] of entries.slice(0, removeCount)) {
    update[`flags.${systemId}.resolvedAttacks.-=${id}`] = null;
  }
  return update;
}

/**
 * "An enemy reacting to 1 of the attacks with a basic Dodge or Block may use
 * that same reaction against the other attacks in the salvo at no additional
 * cost." True once the same reaction answered another attack of the salvo.
 */
export function coveredBySalvo({ resolved = {}, salvo = "", defence = "none" } = {}) {
  if (!salvo || !["dodge", "block"].includes(defence)) return false;
  return Object.values(resolved).some((entry) => entry?.salvo === salvo && entry.defence === defence);
}
