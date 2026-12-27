import { advanceBoosts } from "../rules/consumable-effects.mjs";

const SYSTEM_ID = "lyrian-chronicles";

/**
 * Initiative in Lyr is 1d4 + Agility (modified by armour).
 * Ties resolve in favour of player characters, then heroics, then grunts.
 */
export class LyrianCombatant extends Combatant {
  /** @override */
  _getInitiativeFormula() {
    return "1d4 + @initiative.value";
  }

  /** Ranking used only for breaking initiative ties. */
  get tieRank() {
    const actor = this.actor;
    if (!actor) return 0;
    if (actor.type === "character") return 3;
    if (actor.system.rank === "boss") return 3;
    if (actor.system.rank === "heroic") return 2;
    return 1;
  }
}

/* -------------------------------------------- */

export class LyrianCombat extends Combat {
  /** @override */
  _sortCombatants(a, b) {
    const ia = Number.isNumeric(a.initiative) ? a.initiative : -Infinity;
    const ib = Number.isNumeric(b.initiative) ? b.initiative : -Infinity;
    if (ib !== ia) return ib - ia;

    // Same initiative: players and bosses act before heroics, heroics before grunts.
    const rank = (b.tieRank ?? 0) - (a.tieRank ?? 0);
    if (rank !== 0) return rank;

    return (a.name ?? "").localeCompare(b.name ?? "");
  }

  /** @override */
  async startCombat() {
    for (const combatant of this.combatants) {
      for (const flag of ["refreshedRound", "endedRound"]) {
        if (combatant.getFlag?.(SYSTEM_ID, flag)) await combatant.unsetFlag(SYSTEM_ID, flag);
      }
    }
    const result = await super.startCombat();
    await this.#noteJoined(Array.from(this.combatants, (combatant) => combatant.actor?.uuid));
    // Everyone refreshes AP and RP when the fight begins.
    for (const combatant of this.combatants) {
      await combatant.actor?.startEncounter?.();
    }
    await ChatMessage.create({
      content: `<p class="lyrian-banner">${game.i18n.localize("LYRIAN.Msg.EncounterStart")}</p>`
    });
    return result;
  }

  /**
   * @override
   * Heroic characters regain AP at the start of each of their turns.
   *
   * Core runs this on one GM's client, whoever pressed the button. Refreshing
   * from nextTurn() ran it for the player ending their turn instead, who may
   * not write to the next combatant, so a monster kept last turn's AP.
   */
  async _onStartTurn(combatant, context) {
    await super._onStartTurn?.(combatant, context);
    // Core announces a turn again when the GM steps back and forward, and
    // announces the ones it jumps over. Each combatant refreshes once a round;
    // the round is kept on the combatant so a reload doesn't forget it.
    if (!(await this.#firstTime(combatant, context, "refreshedRound"))) return;
    // "Any effects they have active or applied automatically vanish."
    const mortal = Boolean(combatant.actor.statuses?.has?.("mortalWound"));
    if (!context?.skipped) await combatant.actor.refreshTurn?.();
    await this.#sourceTurn(combatant.actor, mortal ? "sourceMortal" : "sourceTurnStart");
  }

  /** @override A Speed Potion lasts "until the end of your turn". Runs on one GM's client. */
  async _onEndTurn(combatant, context) {
    await super._onEndTurn?.(combatant, context);
    if (!(await this.#firstTime(combatant, context, "endedRound"))) return;
    if (!context?.skipped) await combatant.actor.endTurn?.();
    await this.#sourceTurn(combatant.actor, "sourceTurnEnd");
  }

  /**
   * Whether this turn of a combatant is new this round, and count it. A turn
   * that is skipped is none, except a defeated creature's: what it did to
   * others "until your next turn" still runs out then.
   */
  async #firstTime(combatant, context, flag) {
    if (!combatant?.actor || (context?.skipped && !(combatant.isDefeated ?? combatant.defeated))) return false;
    const round = Number(context?.round ?? this.round) || 0;
    if (round && round <= (Number(combatant.getFlag?.(SYSTEM_ID, flag)) || 0)) return false;
    if (round) await combatant.setFlag?.(SYSTEM_ID, flag, round);
    return true;
  }

  /** Somebody taken out of the fight has no next turn for their effects to end on. */
  async farewell(combatant) {
    const actor = combatant?.actor;
    if (!this.round || !actor || Array.from(this.combatants ?? []).some((other) => other.actor?.uuid === actor.uuid)) return;
    await this.#sourceTurn(actor, "sourceGone");
  }

  /**
   * Everybody an effect of this fight can be on: also a bystander, and whoever
   * was taken out of it.
   */
  #everyone() {
    const joined = (this.getFlag?.(SYSTEM_ID, "joined") ?? []).map((uuid) => {
      try { return globalThis.fromUuidSync?.(uuid); } catch { return null; }
    });
    // The scene the fight is on, and the one this GM is looking at.
    const tokens = [this.scene, globalThis.canvas?.scene].flatMap((scene) => Array.from(scene?.tokens ?? [], (token) => token.actor));
    const all = [...Array.from(this.combatants ?? [], (combatant) => combatant.actor), ...joined, ...tokens,
      ...Array.from(game.actors ?? [])];
    return [...new Map(all.filter(Boolean).map((actor) => [actor.uuid ?? actor, actor])).values()];
  }

  /** What this creature did to others "until the start (or end) of your next turn". */
  async #sourceTurn(source, moment) {
    for (const actor of this.#everyone()) {
      if (!Array.from(actor.system?.boosts ?? []).some((boost) => boost.source === source.uuid)) continue;
      await actor.endBoosts?.(moment, { source: source.uuid });
      if (moment === "sourceTurnStart") await actor.update({ "system.boosts": advanceBoosts(actor.system.boosts, source.uuid) });
    }
  }

  /**
   * @override
   * The conclusion is announced once the fight is really over. Core's "End
   * Combat" asks first, and announcing it beforehand told the table the fight
   * had ended when the GM pressed No. Runs for whoever ended it.
   */
  _onDelete(options, userId) {
    super._onDelete?.(options, userId);
    if (userId !== game.user.id || !this.round) return;
    this.#conclude().catch((error) => console.error("Lyrian Chronicles | Ending the encounter failed", error));
  }

  async #conclude() {
    await ChatMessage.create({
      content: `<p class="lyrian-banner">${game.i18n.localize("LYRIAN.Msg.EncounterConclusion")}</p>`
    });
    // "Once per round" lasts until your next turn, and there is none coming.
    const fought = new Set([...this.getFlag?.(SYSTEM_ID, "joined") ?? [],
      ...Array.from(this.combatants ?? [], (combatant) => combatant.actor?.uuid)].filter(Boolean));
    const fighters = new Set(Array.from(this.combatants ?? [], (combatant) => combatant.actor));
    for (const actor of this.#everyone()) {
      if (!actor.isOwner) continue;
      // Left this fight and is in another one now: that is still going on.
      if (!fighters.has(actor) && Array.from(game.combats ?? []).some((combat) => combat !== this && combat.round
        && Array.from(combat.combatants ?? []).some((combatant) => combatant.actor?.uuid === actor.uuid))) continue;
      // A bystander keeps what has nothing to do with this fight.
      if (!fighters.has(actor) && !fought.has(actor.uuid)) {
        for (const uuid of new Set(Array.from(actor.system?.boosts ?? [], (boost) => boost.source).filter((uuid) => fought.has(uuid)))) {
          await actor.endBoosts?.("sourceEncounter", { source: uuid });
        }
        continue;
      }
      await actor.clearRoundLocks?.();
      await actor.endBoosts?.("encounter");
      await actor.clearPoisons?.();
    }
  }

  /** Somebody who joins a fight under way starts it like everyone else did. */
  async welcome(combatant) {
    const actor = combatant?.actor;
    if (!this.round || !actor) return;
    // Once a fight: a second token, or one taken out and put back, is no
    // fresh start.
    if ((this.getFlag?.(SYSTEM_ID, "joined") ?? []).includes(actor.uuid) || this.#joining.has(actor.uuid)) return;
    this.#joining.add(actor.uuid);
    await this.#noteJoined([actor.uuid]);
    await actor.startEncounter?.();
  }

  #joining = new Set();

  /** Remember who has started this fight. */
  async #noteJoined(uuids) {
    const joined = new Set([...this.getFlag?.(SYSTEM_ID, "joined") ?? [], ...this.#joining, ...uuids.filter(Boolean)]);
    await this.setFlag?.(SYSTEM_ID, "joined", [...joined]);
  }
}
