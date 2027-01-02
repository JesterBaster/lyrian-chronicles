/**
 * The rulebook's conditions (its keyword list), and what each does by itself.
 *
 * `x`        it has a number (Stagger 2)
 * `changes`  numbers it moves while it lasts, given its X
 * `caps`     the highest a maximum may be
 * `half`     movement is halved
 * `tick`     what happens at the start or end of the holder's turn
 * Rooted turns Dodge from 20 + Agility into 13 + Agility.
 * Conditions with none of these are an icon and a reminder: their effect
 * depends on what somebody does ("you cannot move", "+1 AP while prone").
 */
export const CONDITIONS = Object.freeze({
  bleeding: { img: "icons/svg/blood.svg", tick: { at: "turnStart", formula: "1d6", trueDamage: true } },
  blinded: { x: true, img: "icons/svg/blind.svg", changes: (x) => ({ accuracy: -x }) },
  burning: { x: true, img: "icons/svg/fire.svg", tick: { at: "turnEnd", formula: "@value" } },
  calcification: { img: "icons/svg/statue.svg", changes: (x) => ({ agility: -Math.max(1, x) }) },
  challenged: { img: "icons/svg/combat.svg" },
  charmed: { img: "icons/svg/angel.svg" },
  dazed: { img: "icons/svg/daze.svg" },
  disarmed: { img: "icons/svg/downgrade.svg" },
  expose: { x: true, img: "icons/svg/target.svg" },
  grappled: { img: "icons/svg/net.svg" },
  hellfire: { x: true, img: "icons/svg/explosion.svg", tick: { at: "turnEnd", formula: "@value" } },
  hiding: { img: "icons/svg/invisible.svg" },
  illumination: { x: true, img: "icons/svg/light.svg" },
  immovable: { img: "icons/svg/mountain.svg" },
  mandate: { img: "icons/svg/eye.svg" },
  offstep: { img: "icons/svg/wing.svg" },
  petrified: { img: "icons/svg/statue.svg", changes: () => ({ guard: 10 }) },
  prone: { img: "icons/svg/falling.svg" },
  regrowth: { x: true, img: "icons/svg/regen.svg", tick: { at: "turnStart", heal: "@value" } },
  rooted: { img: "icons/svg/net.svg", changes: () => ({ dodge: -7 }) },
  sanctify: { x: true, img: "icons/svg/sun.svg" },
  shaken: { img: "icons/svg/terror.svg", changes: () => ({ ap: -1 }) },
  sickened: { img: "icons/svg/biohazard.svg" },
  slowed: { img: "icons/svg/degen.svg", half: true },
  soaked: { x: true, img: "icons/svg/acid.svg" },
  stagger: { x: true, img: "icons/svg/downgrade.svg", changes: (x) => ({ evasion: -x }) },
  static: { x: true, img: "icons/svg/lightning.svg" },
  stunned: { img: "icons/svg/paralysis.svg", caps: { ap: 0, rp: 0 } },
  sunder: { x: true, img: "icons/svg/downgrade.svg", changes: (x) => ({ guard: -x, block: -x }) },
  surprised: { img: "icons/svg/daze.svg" },
  toxic: { img: "icons/svg/poison.svg", tick: { at: "turnStart", formula: "1d6", fullPierce: true } },
  unbalanced: { img: "icons/svg/falling.svg" },
  weakened: { img: "icons/svg/downgrade.svg", caps: { ap: 2, rp: 1 } }
});

export const isPetrified = (actor) => Boolean(actor?.statuses?.has?.("petrified"));

/** Statue Form: "cannot take any actions except Block". */
export const canBlockPetrified = (actor) => Array.from(actor?.system?.boosts ?? [])
  .some((boost) => boost.key?.startsWith("ability--statue-form--"));

/**
 * "You cannot take any actions": tells them so and returns true when a
 * petrified creature tries to react.
 */
export function petrifiedCannot(actor, defence) {
  if (defence === "none" || !isPetrified(actor) || (defence === "block" && canBlockPetrified(actor))) return false;
  ui.notifications.warn(game.i18n.format("LYRIAN.Warn.Petrified", { name: actor.name }));
  return true;
}

export const conditionLabel = (id) => `LYRIAN.Status.${id.charAt(0).toUpperCase()}${id.slice(1)}`;
