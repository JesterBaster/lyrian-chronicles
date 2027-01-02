import { correctedTiming } from "../module/rules/ability-timing.mjs";
import { isSystemPackDocument } from "../module/rules/schema-versioning.mjs";
import { forEachDocument } from "./migrate.mjs";

/**
 * 0.6.73 — always-on abilities are passive, and "0 RP" is a reaction.
 *
 * The compendiums gave both the timing "action", and every copy on a sheet
 * kept it. Copies still on "action" are corrected; the system's own
 * compendiums are refilled instead. One sheet that can't be written is named
 * and passed over, so it holds up neither the rest nor later migrations.
 */
export async function runMigration() {
  const fix = (item) => ["ability", "monsterAbility"].includes(item.type) ? correctedTiming(item.system?._source ?? item.system) : "";
  const attempt = async (document, operation) => {
    try {
      await operation();
    } catch (error) {
      console.error(`Lyrian Chronicles | 0.6.73 could not correct ${document.name} (${document.uuid})`, error);
    }
  };

  await forEachDocument("Actor", async (actor) => {
    if (isSystemPackDocument(actor)) return;
    const updates = Array.from(actor.items ?? [])
      .map((item) => ({ _id: item.id, "system.timing": fix(item) })).filter((update) => update["system.timing"]);
    if (updates.length) await attempt(actor, () => actor.updateEmbeddedDocuments("Item", updates));
  });
  await forEachDocument("Item", async (item) => {
    if (item.parent || isSystemPackDocument(item)) return;
    const timing = fix(item);
    if (timing) await attempt(item, () => item.update({ "system.timing": timing }));
  });
}
