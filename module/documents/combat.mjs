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
      if (combatant.getFlag?.(SYSTEM_ID, "refreshedRound")) await combatant.unsetFlag(SYSTEM_ID, "refreshedRound");
    }
    const result = await super.startCombat();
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
    if (!combatant?.actor || context?.skipped) return;
    const round = Number(context?.round ?? this.round) || 0;
    if (round && round <= (Number(combatant.getFlag?.(SYSTEM_ID, "refreshedRound")) || 0)) return;
    if (round) await combatant.setFlag?.(SYSTEM_ID, "refreshedRound", round);
    await combatant.actor.refreshTurn?.();
  }

  /** @override */
  async endCombat() {
    await ChatMessage.create({
      content: `<p class="lyrian-banner">${game.i18n.localize("LYRIAN.Msg.EncounterConclusion")}</p>`
    });
    return super.endCombat();
  }
}
