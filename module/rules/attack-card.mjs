import { damageTraits } from "./monster-traits.mjs";
import { applyChatMode, currentChatMode } from "./chat-content.mjs";
import { isPetrified } from "./conditions.mjs";
import { LYRIAN } from "../config.mjs";

const SYSTEM_ID = "lyrian-chronicles";

/** One id for all the attacks of a Salvo, or "" for anything else. */
export function salvoId(item) {
  return Array.from(item?.system?.keywords ?? []).some((key) => /^salvo$/i.test(key)) ? foundry.utils.randomID() : "";
}

/** Build the stable, serializable payload exposed to modules and chat actions. */
/**
 * The canvas token an attack came from.
 *
 * A token's own actor knows its token directly. A linked actor does not, so
 * its active tokens on the current scene are used — and only when there is
 * exactly one, because picking between three copies would be a guess.
 */
export function attackerTokenUuid(actor) {
  if (!actor) return null;
  if (actor.token) return actor.token.uuid;
  const tokens = actor.getActiveTokens?.(false, true) ?? [];
  return tokens.length === 1 ? tokens[0].uuid : null;
}

export function buildAttackPayload({
  actor,
  source,
  sourceKind = "item",
  sourceProfile = "",
  attackType,
  damageType = "physical",
  attackRoll = null,
  damageRoll = null,
  isCrit = false,
  sureHit = false,
  pinpoint = 0,
  halfPierce = false,
  fullPierce = false,
  weaponGroup = null,
  weaponUuid = undefined,
  ranged = null,
  keywords = [],
  use = null,
  salvo = "",
  targets = []
} = {}) {
  return {
    actorUuid: actor?.uuid ?? null,
    // The token that swung, not just the actor that owns it. An effect module
    // draws from a place on the canvas, and an unlinked actor with three
    // tokens on the board cannot say which one that is from the actor alone.
    tokenUuid: attackerTokenUuid(actor),
    // Existing integrations use these item-shaped fields. They remain present
    // for monster profiles, with itemUuid null and the monster as the display source.
    itemUuid: sourceKind === "item" ? source?.uuid ?? null : null,
    itemName: source?.name ?? "",
    itemImg: source?.img ?? "",
    sourceUuid: source?.uuid ?? null,
    sourceKind,
    sourceProfile,
    attackType,
    damageType,
    weaponGroup,
    weaponUuid,
    ranged,
    accuracy: attackRoll
      ? {
          total: attackRoll.total,
          formula: attackRoll.formula,
          natural: attackRoll.dice?.[0]?.total ?? null,
          isCrit: !!isCrit
        }
      : null,
    sureHit: !!sureHit,
    damage: damageRoll
      ? {
          total: damageRoll.total,
          formula: damageRoll.formula,
          maximised: !!isCrit
        }
      : null,
    keywords: Array.from(keywords ?? []),
    // The choices of an automated ability's use, so its numbers can be checked.
    ...(use ? { use } : {}),
    // Shared by every attack of one Salvo.
    ...(salvo ? { salvo } : {}),
    pierce: {
      pinpoint: pinpoint ?? 0,
      half: !!halfPierce,
      full: !!fullPierce
    },
    targets: targets.map((target) => ({
      actorUuid: target.uuid,
      tokenUuid: target.tokenUuid,
      name: target.name,
      evasion: target.evasion,
      dodgeEvasion: target.dodgeEvasion,
      guard: target.guard,
      blockGuard: target.blockGuard,
      untargetable: target.untargetable,
      hit: target.hit
    }))
  };
}

/** Render one attack card for weapons, abilities, and official monster profiles. */
export async function renderAttackCard({
  actor,
  source,
  sourceKind = "item",
  sourceProfile = "",
  attackType,
  damageType = "physical",
  attackRoll = null,
  damageRoll = null,
  isCrit = false,
  sureHit = false,
  pinpoint = 0,
  halfPierce = false,
  fullPierce = false,
  weaponGroup = null,
  weaponUuid = undefined,
  ranged = null,
  keywords = [],
  dualWield = false,
  modNotes = [],
  poisonNotes = [],
  use = null,
  salvo = "",
  targetTokens = null,
  note = "",
  text = "",
  legacyMonsterAttack = null
} = {}) {
  const lockstep = Array.from(keywords ?? []).some((key) => /^lockstep$/i.test(key));
  const targets = Array.from(targetTokens ?? game.user.targets).filter((token) => token.actor).map((token) => {
    const target = token.actor;
    const cover = token.document?.getFlag(SYSTEM_ID, "cover") ?? "none";
    const defence = target.getDefencesAgainst({ cover, attacker: actor });
    // A downed target is hit automatically (Sure Hit).
    const hit = defence.untargetable
      ? false
      : sureHit || Boolean(defence.downed) ||
      // "This attack always matches the target's base evasion", and Offstep:
      // "attacks against you always meet your base evasion". Dodge still works.
        lockstep || isPetrified(target) || Boolean(target.statuses?.has?.("offstep")) || (attackRoll?.total ?? 0) >= defence.evasion;
    return {
      uuid: target.uuid,
      tokenUuid: token.document?.uuid ?? null,
      name: target.name,
      evasion: defence.evasion,
      dodgeEvasion: defence.dodgeEvasion,
      guard: defence.guard,
      blockGuard: defence.blockGuard,
      coverNotes: defence.notes.join(", "),
      // Mod text the defender still has to apply by hand (Turbulent Air
      // Layer, Porcupine Hide, a Frame's elemental weakness).
      modNotes: [...target.modReminders?.("defence") ?? [], ...damageTraits(target)],
      untargetable: defence.untargetable,
      hit
    };
  });

  const templateData = {
    item: source,
    actor,
    attackTypeLabel: game.i18n.localize(LYRIAN.attackTypes[attackType].label),
    damageTypeLabel: game.i18n.localize(LYRIAN.damageTypes[damageType]?.label ?? ""),
    attackRoll,
    attackTotal: attackRoll?.total,
    attackTooltip: await attackRoll?.getTooltip() ?? "",
    damageRoll,
    damageTotal: damageRoll?.total ?? 0,
    // A maximised crit is not a roll result, so it gets no breakdown — the
    // dice were never consulted and showing faces would misrepresent it.
    damageTooltip: isCrit ? "" : await damageRoll?.getTooltip() ?? "",
    isCrit,
    sureHit,
    pinpoint,
    halfPierce,
    fullPierce,
    lockOn: Array.from(keywords ?? []).includes("lockOn"),
    trickAttack: Array.from(keywords ?? []).includes("trickAttack"),
    // The free off-hand swing. Called out so a player can tell it landed
    // without checking their AP against what they expected to spend.
    dualWield,
    // Mod text the attacker still has to apply by hand (Snipe's +1d4, Sori
    // Curve's reroll, a second shot).
    modNotes: [...modNotes, ...poisonNotes],
    targets,
    hasTargets: targets.length > 0,
    note,
    text
  };

  const content = await foundry.applications.handlebars.renderTemplate(
    `systems/${SYSTEM_ID}/templates/chat/attack-card.hbs`,
    templateData
  );
  const payload = buildAttackPayload({
    actor,
    source,
    sourceKind,
    sourceProfile,
    attackType,
    damageType,
    attackRoll,
    damageRoll,
    isCrit,
    sureHit,
    pinpoint,
    halfPierce,
    fullPierce,
    weaponGroup,
    weaponUuid,
    ranged,
    keywords,
    use,
    salvo,
    targets
  });

  const systemFlags = {
    attack: payload,
    damage: templateData.damageTotal,
    pinpoint,
    fullPierce,
    halfPierce,
    damageType
  };
  if (legacyMonsterAttack) systemFlags.monsterAttack = legacyMonsterAttack;

  // A GM rolling in private keeps the attack private too.
  const message = await ChatMessage.create(applyChatMode({
    speaker: ChatMessage.getSpeaker({ actor }),
    content,
    rolls: [attackRoll, damageRoll].filter(Boolean),
    flags: { [SYSTEM_ID]: systemFlags }
  }, currentChatMode()));

  Hooks.callAll("lyrianAttack", payload, message);
  return message;
}
