/**
 * 0.6.67 — a character's token shows the character.
 *
 * Foundry makes tokens unlinked unless told otherwise: each is its own copy, so
 * damage taken on the map never reached the character's sheet. Characters are
 * linked from now on, and so are the tokens already placed.
 *
 * Two kinds are left alone and named instead: a token that has gathered items
 * or effects of its own, which linking would throw away, and several tokens of
 * one character on one scene, which are separate people sharing a sheet
 * (bandits built as characters) and would end up sharing one pool of HP.
 */
export async function runMigration() {
  const isLoose = (token) => !token.actorLink && game.actors.get(token.actorId)?.type === "character";
  const crowds = new Set();
  for (const scene of game.scenes) {
    const seen = new Set();
    for (const token of scene.tokens) {
      if (!isLoose(token)) continue;
      if (seen.has(token.actorId)) crowds.add(token.actorId);
      seen.add(token.actorId);
    }
  }

  for (const actor of game.actors) {
    if (actor.type === "character" && !crowds.has(actor.id) && !actor.prototypeToken?.actorLink) {
      await actor.update({ "prototypeToken.actorLink": true });
    }
  }

  const left = [];
  let linked = 0;
  for (const scene of game.scenes) {
    const updates = [];
    for (const token of scene.tokens) {
      if (!isLoose(token)) continue;
      const own = token.delta?._source ?? {};
      if (crowds.has(token.actorId) || own.items?.length || own.effects?.length) left.push(`${token.name} (${scene.name})`);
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
