export function derivedGuardValues({
  toughness = 0,
  equipmentGuard = 0,
  equipmentBlockValue = 0,
  guardBonus = 0,
  blockBonus = 0
} = {}) {
  return {
    guard: Math.max(0, equipmentGuard + toughness + guardBonus),
    blockGuard: Math.max(0, 2 * toughness + equipmentBlockValue + blockBonus)
  };
}

/**
 * Half Pierce ignores Guard unless the defender Dodges or Blocks.
 * Despite its name, the official keyword does not numerically halve Guard.
 */
export function guardForDamage({
  defence = "none",
  guard = 0,
  blockGuard = 0,
  fullPierce = false,
  halfPierce = false,
  pinpoint = 0
} = {}) {
  if (fullPierce || (halfPierce && defence === "none")) return 0;
  const baseGuard = defence === "block" ? blockGuard : guard;
  return Math.max(0, baseGuard - Math.max(0, pinpoint));
}

/**
 * The extra Guard a token's cover gives against damage. High Cover adds 1
 * ("their Guard increases by 1"); the attack card already showed it, but the
 * damage step read the actor's plain Guard and dropped it.
 * @param {object} coverTable  LYRIAN.cover
 * @param {string} cover       none | low | high | full
 */
export function coverGuardBonus(coverTable = {}, cover = "none") {
  const bonus = Number(coverTable?.[cover]?.guard);
  return Number.isFinite(bonus) && bonus > 0 ? Math.floor(bonus) : 0;
}

/**
 * "Any attack against a downed character automatically hits (Sure Hit) and
 * guard value is reduced to 0 (Full Pierce)."
 */
export function againstDowned({ downed = false, sureHit = false, hit = false, fullPierce = false } = {}) {
  if (!downed) return { sureHit: Boolean(sureHit), hit: Boolean(hit), fullPierce: Boolean(fullPierce) };
  return { sureHit: true, hit: true, fullPierce: true };
}

/**
 * What a change of HP from `previous` to `hp` sets off.
 *
 * Only crossing a threshold counts. A character hit again while already down
 * is not downed a second time: each downing is an injury at the end of the
 * fight, so counting every hit inflated the injuries the table had to roll.
 * `marked` and `markedMortal` say whether they carry the status already;
 * somebody whose HP was typed in below the line does not.
 */
export function downedTransition({ previous = Infinity, hp = 0, max = 0, marked = true, markedMortal = true } = {}) {
  const prior = Number.isFinite(Number(previous)) ? Number(previous) : Infinity;
  const mortal = hp <= -max && (prior > -max || !markedMortal);
  const downed = hp <= 0 && (prior > 0 || !marked);
  return { mortal, downed };
}
