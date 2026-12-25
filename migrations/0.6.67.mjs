/**
 * 0.6.67 — a character's token shows the character.
 *
 * Foundry makes tokens unlinked unless told otherwise: each is its own copy, so
 * damage taken on the map never reached the character's sheet. Characters are
 * linked from now on, and so are the tokens already placed.
 *
 * A placed token that has gathered items or effects of its own is left alone
 * and named instead, since linking it would throw those away.
 */
export async function runMigration() {
  for (const actor of game.actors) {
    if (actor.type === "character" && !actor.prototypeToken?.actorLink) {
      await actor.update({ "prototypeToken.actorLink": true });
    }
  }

  const left = [];
  let linked = 0;
  for (const scene of game.scenes) {
    const updates = [];
    for (const token of scene.tokens) {
      if (token.actorLink || game.actors.get(token.actorId)?.type !== "character") continue;
      const own = token.delta?._source ?? {};
      if (own.items?.length || own.effects?.length) left.push(`${token.name} (${scene.name})`);
      else updates.push({ _id: token.id, actorLink: true });
    }
    if (updates.length) await scene.updateEmbeddedDocuments("Token", updates);
    linked += updates.length;
  }

  if (linked) {
    ui.notifications.info(game.i18n.format("LYRIAN.Migration.TokensLinked", { count: linked }), { permanent: true });
  }
  if (left.length) {
    ui.notifications.warn(game.i18n.format("LYRIAN.Migration.TokensLeft", { names: left.join(", ") }), { permanent: true });
  }
}
