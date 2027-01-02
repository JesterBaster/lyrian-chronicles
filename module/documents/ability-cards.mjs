import { runExclusiveActorAction, actionLockWarningKey } from "../rules/action-transactions.mjs";
import { petrifiedCannot } from "../rules/conditions.mjs";
import { isHelpful } from "../rules/ability-effects.mjs";
import { resolvedAttackFlagUpdate } from "../rules/resolved-attacks.mjs";
import { selectTradeAuthority } from "../rules/trade-routing.mjs";
import { applyAbilityTo, cardAbility } from "./ability-use.mjs";

/**
 * The button on an ability's card.
 *
 * Whoever owns a creature, or the GM, applies what an ability does to it. Help
 * is the exception: a healer's player may not write to a friend's character,
 * so one GM's client does it for them, the way it carries out a shop's sales.
 */
const SYSTEM_ID = "lyrian-chronicles";
const SOCKET_NAMESPACE = `system.${SYSTEM_ID}`;
const CHANNEL = "ability";
const ANSWER_WITHIN = 10_000;
const waiting = new Map();
let requests = 0;
let bound = false;

const documentOf = async (uuid) => { try { return await fromUuid(uuid); } catch { return null; } };

/** Whether the use behind a card was refunded; one use can post several cards. */
export function isRefunded(message) {
  const flags = message?.flags?.[SYSTEM_ID] ?? {};
  const first = flags.refundCard ? game.messages?.get(flags.refundCard) : null;
  return Boolean(flags.refund?.refunded || first?.flags?.[SYSTEM_ID]?.refund?.refunded);
}

/** The creatures a card is for: those targeted when it was used, or the selected ones. */
async function recipients(flags) {
  const recorded = (await Promise.all(Array.from(flags.targets ?? []).map(documentOf))).filter((token) => token?.actor);
  // Nobody was targeted then, or their token is gone: who is targeted now, or
  // selected. A player can only select tokens of their own.
  const now = Array.from(game.user.targets ?? [], (token) => token.document);
  const selected = Array.from(globalThis.canvas?.tokens?.controlled ?? [], (token) => token.document);
  const tokens = [recorded, now, selected].map((list) => list.filter((token) => token?.actor)).find((list) => list.length) ?? [];
  return [...new Map(tokens.map((token) => [token.actor.uuid, token.actor])).values()];
}

/** Apply it to one creature, once per card. For whoever may change that creature. */
async function applyOnce(actor, ability, flags, message, block) {
  const messageId = message.id;
  const action = await runExclusiveActorAction(actor, async () => {
    const resolved = actor.getFlag(SYSTEM_ID, "resolvedAttacks") ?? {};
    if (resolved[messageId]) return { reason: "Duplicate" };
    if (block && !(await actor.spendResources({ rp: 1 }))) return { reason: "Cancelled" };
    await actor.update(resolvedAttackFlagUpdate({
      systemId: SYSTEM_ID, resolved, messageId, value: { ability: ability.item.uuid, at: Date.now() }
    }));
    await applyAbilityTo(actor, ability, flags.rolled ?? {}, block ? "block" : "none", message);
    return { ok: true };
  });
  return action.started ? action.value : { reason: "Lock", lock: actionLockWarningKey(action.reason) };
}

function say(actor, { ok = false, reason = "", lock = "" }) {
  if (ok || reason === "Cancelled") return;
  const { warn } = ui.notifications;
  if (reason === "Lock") warn.call(ui.notifications, game.i18n.localize(lock));
  else warn.call(ui.notifications, game.i18n.format(reason === "Duplicate" ? "LYRIAN.Warn.AttackResolved" : `LYRIAN.Ability.Refused.${reason}`, { name: actor.name }));
}

export async function applyAbilityFromCard(message, defence) {
  const flags = message.flags?.[SYSTEM_ID]?.ability ?? {};
  const ability = await cardAbility(flags);
  if (!ability) return ui.notifications.warn(game.i18n.localize("LYRIAN.Ability.Gone"));
  const actors = await recipients(flags);
  if (!actors.length) return ui.notifications.warn(game.i18n.localize("LYRIAN.Warn.NoTargetSelected"));

  const { damage } = ability.effect;
  const block = Boolean(defence === "block" && damage && !damage.trueDamage && !damage.fullPierce);
  for (const actor of actors) {
    if (block && (game.user.isGM || actor.isOwner) && petrifiedCannot(actor, "block")) continue;
    if (game.user.isGM || actor.isOwner) say(actor, await applyOnce(actor, ability, flags, message, block));
    else if (isHelpful(ability.effect) && ability.source.isOwner) say(actor, await requestHelp(message, actor));
    else say(actor, { reason: "NotYours" });
  }
}

/** Ask one GM's client to apply a helpful ability to somebody else's character. */
async function requestHelp(message, actor) {
  const authority = selectTradeAuthority(game.users);
  if (!authority) return { reason: "NoGM" };
  // The GM's client only accepts creatures the card names, so somebody
  // targeted just now is written on it first.
  const named = Array.from(message.flags?.[SYSTEM_ID]?.ability?.targets ?? []);
  const token = Array.from(game.user.targets ?? []).find((entry) => entry.actor?.uuid === actor.uuid)?.document;
  if (token?.uuid && !named.includes(token.uuid)) {
    try {
      await message.update({ [`flags.${SYSTEM_ID}.ability.targets`]: [...named, token.uuid] });
    } catch {
      return { reason: "NotYours" };
    }
  }
  const requestId = `${game.user.id}:${Date.now()}:${requests += 1}`;
  const answer = new Promise((resolve) => {
    const timer = setTimeout(() => { waiting.delete(requestId); resolve({ reason: "NoGM" }); }, ANSWER_WITHIN);
    waiting.set(requestId, (result) => { clearTimeout(timer); waiting.delete(requestId); resolve(result); });
  });
  game.socket.emit(SOCKET_NAMESPACE, {
    channel: CHANNEL, type: "help", authorityId: authority.id, requestId, messageId: message.id, actorUuid: actor.uuid
  });
  return answer;
}

/**
 * On the GM's client. Everything is looked up again here: the request only
 * names a card and a creature.
 */
export async function carryOutHelp({ messageId, actorUuid }, user) {
  const message = game.messages.get(messageId);
  const flags = message?.flags?.[SYSTEM_ID] ?? {};
  const author = message?.author?.id ?? message?.author;
  if (!flags.ability || author !== user.id || isRefunded(message)) return { reason: "NotYours" };
  const ability = await cardAbility(flags.ability);
  const actor = await documentOf(actorUuid);
  if (!ability || !actor || !isHelpful(ability.effect) || !ability.source.testUserPermission(user, "OWNER")) return { reason: "NotYours" };
  // One of those the card names. What this GM has targeted or selected is not
  // asked: that would let a request choose for them.
  const named = await Promise.all(Array.from(flags.ability.targets ?? []).map(documentOf));
  if (!named.some((token) => token?.actor?.uuid === actor.uuid)) return { reason: "NotYours" };
  return applyOnce(actor, ability, flags.ability, message, false);
}

async function onMessage(request, senderId) {
  if (request?.channel !== CHANNEL) return;
  if (request.type === "result") {
    if (request.userId === game.user.id && game.users.get(senderId)?.isGM) waiting.get(request.requestId)?.(request.result ?? {});
    return;
  }
  if (request.type !== "help" || request.authorityId !== game.user.id || selectTradeAuthority(game.users)?.id !== game.user.id) return;
  const user = game.users.get(senderId);
  if (!user) return;
  const result = await carryOutHelp(request, user).catch((error) => {
    console.error("Lyrian Chronicles | An ability could not be applied", error);
    return { reason: "NotYours" };
  });
  game.socket.emit(SOCKET_NAMESPACE, { channel: CHANNEL, type: "result", userId: user.id, requestId: request.requestId, result });
}

/** Listen for requests to help. Safe to call more than once. */
export function initializeAbilityRequests() {
  if (bound) return false;
  game.socket.on(SOCKET_NAMESPACE, onMessage);
  bound = true;
  return true;
}
