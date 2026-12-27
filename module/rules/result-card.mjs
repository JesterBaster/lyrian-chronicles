/**
 * The card that says what an attack or a heal did to somebody.
 *
 * The outcomes used to be one plain sentence each. A card gives each its own
 * colour and icon and puts the number where it can be read across a table.
 */
const OUTCOMES = Object.freeze({
  hit: { tone: "is-hit", icon: "fa-solid fa-burst", label: "LYRIAN.Result.Hit" },
  dodgeFailed: { tone: "is-hit", icon: "fa-solid fa-person-falling", label: "LYRIAN.Result.DodgeFailed" },
  blocked: { tone: "is-blocked", icon: "fa-solid fa-shield-halved", label: "LYRIAN.Result.Blocked" },
  dodged: { tone: "is-safe", icon: "fa-solid fa-person-running", label: "LYRIAN.Result.Dodged" },
  missed: { tone: "is-missed", icon: "fa-solid fa-wind", label: "LYRIAN.Result.Missed" },
  healed: { tone: "is-safe", icon: "fa-solid fa-heart", label: "LYRIAN.Result.Healed" },
  affected: { tone: "is-missed", icon: "fa-solid fa-wand-sparkles", label: "LYRIAN.Result.Affected" },
  resisted: { tone: "is-safe", icon: "fa-solid fa-hand", label: "LYRIAN.Result.Resisted" },
  downed: { tone: "is-hit", icon: "fa-solid fa-heart-crack", label: "LYRIAN.Result.Downed" },
  defeated: { tone: "is-hit", icon: "fa-solid fa-skull", label: "LYRIAN.Result.Defeated" },
  mortal: { tone: "is-hit", icon: "fa-solid fa-skull", label: "LYRIAN.Result.Mortal" }
});

/** Which outcome a defended attack ended in. */
export function attackOutcome({ hits = false, defence = "none", reason = "" } = {}) {
  if (!hits) return reason === "dodged" ? "dodged" : "missed";
  if (defence === "block") return "blocked";
  return defence === "dodge" ? "dodgeFailed" : "hit";
}

/**
 * What the card shows.
 * @param {object} data
 * @param {string} data.outcome       A key of OUTCOMES.
 * @param {string} [data.source]      What did it: the weapon, ability or potion.
 * @param {number|null} [data.amount] Damage taken or HP recovered.
 * @param {number} [data.guard]       Damage stopped by Guard.
 * @param {number} [data.absorbed]    Part of the damage temporary HP took.
 * @param {number} [data.rpCost]      RP the reaction cost.
 * @param {boolean} [data.critBlocked] A blocked critical, so damage was rolled again.
 * @param {string} [data.note]        A line of text, already localized.
 */
export function resultCardContext({
  actor, outcome, source = "", amount = null, guard = 0, absorbed = 0, rpCost = 0, critBlocked = false, note = ""
}) {
  const shown = OUTCOMES[outcome] ?? OUTCOMES.hit;
  return {
    ...shown,
    name: actor?.name ?? "",
    img: actor?.token?.texture?.src ?? actor?.prototypeToken?.texture?.src ?? actor?.img ?? "",
    source,
    hasAmount: Number.isFinite(amount),
    amount,
    amountLabel: outcome === "healed" ? "LYRIAN.Result.HpBack" : "LYRIAN.UI.Damage",
    guard: guard > 0 ? guard : 0,
    absorbed: absorbed > 0 ? absorbed : 0,
    rpCost,
    critBlocked,
    note
  };
}

/**
 * Post one, spoken by the creature it happened to.
 * @param {ChatMessage} [data.from]  The card it answers. One that only some
 *   people can see gets an answer only they can see.
 */
export async function postResultCard({ actor, rolls = [], from = null, ...data }) {
  const content = await foundry.applications.handlebars.renderTemplate(
    "systems/lyrian-chronicles/templates/chat/result-card.hbs", resultCardContext({ actor, ...data })
  );
  const whisper = Array.from(from?.whisper ?? [], (user) => user?.id ?? user);
  return ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }), content, rolls,
    ...(whisper.length ? { whisper, blind: Boolean(from.blind) } : {})
  });
}
