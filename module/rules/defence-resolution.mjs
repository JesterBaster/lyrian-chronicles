/**
 * Resolve whether an attack connects after the defender chooses a reaction.
 * This is deliberately free of Foundry globals so the rule can be unit tested.
 */
export function resolveDefence({ defence = "none", attackTotal = null, sureHit = false,
  originalHit = false, untargetable = false, dodgeEvasion = 0, evasion = null,
  lockOn = false, trickAttack = false } = {}) {
  // Trick Attack: "the target must spend double RP to react".
  const rpCost = trickAttack ? 2 : 1;
  if (untargetable) return { hits: false, rpCost: 0, reason: "untargetable" };

  if (defence === "block") {
    return { hits: true, rpCost, reason: "blocked" };
  }

  if (defence === "dodge") {
    // Lock On ignores what dodging adds.
    const needed = Number(lockOn && evasion !== null ? evasion : dodgeEvasion);
    const hits = !!sureHit || Number(attackTotal ?? -Infinity) >= needed;
    return { hits, rpCost, reason: hits ? "dodge-failed" : "dodged" };
  }

  return { hits: !!originalHit, rpCost: 0, reason: originalHit ? "hit" : "missed" };
}
