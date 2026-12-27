/**
 * "Refund" on an ability's chat card.
 *
 * Right-click the card a use posted and choose Refund: the AP, RP and mana it
 * spent come back, and so do the once-per-round, Secret Art and dual wield
 * allowances it used up. The record of what to give back is written on the
 * card when the ability is used (see LyrianItem#_attachRefund), so the refund
 * is exact rather than estimated — and once given, the card says so and the
 * option goes away, so it cannot be refunded twice.
 *
 * The actor's owner can refund during the turn the use was made in. A GM can
 * refund at any time, but after that turn only the resources come back: an
 * allowance by then may belong to a newer use, and clearing it would hand the
 * character a second Secret Art or a repeat of a once-per-round ability.
 *
 * What the use gave its own user (healing, points, effects) is taken back with
 * it. Damage or healing applied to others through a card's button is not: that
 * is a GM's call. A refunded card's own button no longer works.
 *
 * Built against Foundry v14's context menu entry: `label`, `visible(target)`
 * and `onClick(event, target)`. The v13 names `name`, `condition` and
 * `callback` still work in v14 but are deprecated until v16.
 */
import { actionLockWarningKey, queueActorTransaction, runExclusiveActorAction } from "./rules/action-transactions.mjs";
import { postResultCard } from "./rules/result-card.mjs";
import {
  isRefundable,
  REFUND_FLAG,
  refundPermission,
  refundSummary,
  refundUpdates,
  refundWindow,
  sameWindow
} from "./rules/ability-refund.mjs";

const SCOPE = "lyrian-chronicles";

/** The message a chat log entry belongs to. */
function messageFor(target) {
  const element = target?.jquery ? target[0] : target;
  const id = element?.dataset?.messageId ?? element?.closest?.("[data-message-id]")?.dataset?.messageId;
  return id ? game.messages.get(id) : null;
}

function recordOf(message) {
  return message?.getFlag?.(SCOPE, REFUND_FLAG) ?? null;
}

/** The pools of an actor, copied. */
function snapshot(actor) {
  return Object.fromEntries(["hp", "ap", "rp", "mana"].map((pool) => {
    const { value = 0, temp = 0, max } = actor.system?.[pool] ?? {};
    return [pool, { value: Number(value) || 0, temp: Number(temp) || 0, max }];
  }));
}

/** Who may refund this card, now, and whether doing so resets the allowances. */
function permissionFor(record, actor) {
  return refundPermission({
    isGM: game.user.isGM,
    isOwner: Boolean(actor?.isOwner),
    inWindow: sameWindow(record?.window, refundWindow(game.combat))
  });
}

/** Whether to offer the option: there is something left, and this user may take it. */
function canRefund(message) {
  const record = recordOf(message);
  if (!isRefundable(record)) return false;
  const actor = record.actorUuid ? fromUuidSync(record.actorUuid) : null;
  return permissionFor(record, actor).allowed;
}

/**
 * Give back what one use of an ability cost.
 * @param {ChatMessage} message  The card the use posted.
 */
export async function refundAbilityUse(message) {
  const record = recordOf(message);
  if (!isRefundable(record)) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Refund.AlreadyRefunded"));
    return null;
  }

  const actor = record.actorUuid ? await fromUuid(record.actorUuid) : null;
  if (!actor) {
    ui.notifications.warn(game.i18n.localize("LYRIAN.Refund.ActorGone"));
    return null;
  }
  const permission = permissionFor(record, actor);
  if (!permission.allowed) {
    ui.notifications.warn(game.i18n.localize(actor.isOwner
      ? "LYRIAN.Refund.TurnOver"
      : "LYRIAN.Refund.NotYours"));
    return null;
  }

  // Under the lock every action takes, and read again inside it: two people
  // pressing at once, or a use still under way, must not both be paid.
  const action = await runExclusiveActorAction(actor, async () => {
    const fresh = recordOf(message);
    if (!isRefundable(fresh)) return { taken: true };
    // The card is marked first: if this user may not edit it, nothing is paid.
    try {
      await message.setFlag(SCOPE, REFUND_FLAG, { ...fresh, refunded: true });
    } catch (error) {
      console.warn("Lyrian Chronicles | could not mark the card refunded", error);
      return { unmarked: true };
    }
    // The points as they are now, but the maxima without what the use added:
    // a lasting "-1 AP" of its own must not hold back the AP it cost.
    const system = snapshot(actor);
    const undo = permission.resetsAllowances ? fresh.undo ?? {} : {};
    for (const key of undo.boosts ?? []) await actor.endBoosts?.("", { key });
    const updates = await queueActorTransaction(actor, async () => {
      for (const pool of Object.keys(system)) system[pool].max = actor.system[pool]?.max;
      const changes = refundUpdates(fresh, system, { resetsAllowances: permission.resetsAllowances });
      // Ending an effect can have moved these already.
      for (const pool of undo.boosts?.length ? Object.keys(system) : []) {
        if (actor.system[pool].value !== system[pool].value) changes.actor[`system.${pool}.value`] ??= Math.min(system[pool].value, Math.max(actor.system[pool].value, system[pool].max));
        if (actor.system[pool].temp !== system[pool].temp) changes.actor[`system.${pool}.temp`] ??= system[pool].temp;
      }
      // An older shield or effect this one took the place of.
      if (undo.replaced?.length) {
        const kept = Array.from(actor.system.boosts ?? []);
        changes.actor["system.boosts"] = [...kept, ...undo.replaced.filter((boost) => !kept.some((entry) => entry.key === boost.key))];
      }
      if (undo.downed && actor.system.encounter?.downedThisEncounter) {
        changes.actor["system.encounter.downedThisEncounter"] = actor.system.encounter.downedThisEncounter - 1;
      }
      if (Object.keys(changes.actor).length) await actor.update(changes.actor);
      const item = fresh.itemUuid ? await fromUuid(fresh.itemUuid) : null;
      if (item && Object.keys(changes.item).length) await item.update(changes.item);
      return changes;
    });
    // Up again, or down after all.
    const [before, after] = [system.hp.value, Number(actor.system.hp?.value) || 0];
    if (before <= 0 && after > 0) {
      for (const status of ["downed", "prone", "mortalWound"]) await actor.toggleStatusEffect?.(status, { active: false });
    } else if (before > 0 && after <= 0) {
      const fallen = await actor._checkDowned?.(after, before);
      if (fallen) await postResultCard({ actor, ...fallen });
    }
    return updates;
  });
  if (!action.started || action.value?.taken || action.value?.unmarked) {
    ui.notifications.warn(game.i18n.localize(!action.started ? actionLockWarningKey(action.reason)
      : action.value.taken ? "LYRIAN.Refund.AlreadyRefunded" : "LYRIAN.Refund.CannotMark"));
    return null;
  }
  const { restored, resetAllowances } = action.value;

  const summary = refundSummary(restored, {
    ap: game.i18n.localize("LYRIAN.Resource.AP"),
    rp: game.i18n.localize("LYRIAN.Resource.RP"),
    mana: game.i18n.localize("LYRIAN.Resource.Mana")
  });
  const name = foundry.utils.escapeHTML(record.itemName || "");
  // Said plainly when a later GM refund gave resources but left the
  // allowances: the ability may still read as used, and that is deliberate.
  const key = resetAllowances
    ? (summary ? "LYRIAN.Refund.Done" : "LYRIAN.Refund.DoneNoCost")
    : (summary ? "LYRIAN.Refund.DoneLate" : "LYRIAN.Refund.DoneLateNoCost");
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p>${game.i18n.format(key, { name, refund: summary })}</p>`
  });
  return restored;
}

export function registerChatRefund() {
  Hooks.on("getChatMessageContextOptions", (application, options) => {
    options.push({
      label: game.i18n.localize("LYRIAN.Refund.Option"),
      icon: '<i class="fa-solid fa-rotate-left"></i>',
      visible: (target) => canRefund(messageFor(target)),
      onClick: (event, target) => refundAbilityUse(messageFor(target))
    });
  });
}
