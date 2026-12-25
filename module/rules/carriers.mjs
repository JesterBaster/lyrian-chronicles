/**
 * Carriers: storage that takes what it holds off your burden.
 *
 * Alchemy Rig: "Stores up to 2 burden worth of Elixirs, Flasks, Potions and
 * Salves" (5 for the Deluxe). Fuel Cartridge Pack: "Stores up to 20 burden
 * worth of Fuel Shells, reducing their burden to 0." Only one of a kind can be
 * worn, so the roomiest one owned is the one in use.
 *
 * How many of a stack are inside is saved on the stack (`system.inCarrier`).
 * What counts is worked out from what is owned right now, so selling the rig
 * or drinking the potion needs no clean-up.
 */
const SYSTEM_ID = "lyrian-chronicles";

const CARRIERS = Object.freeze([
  { pattern: /^alchemy rig \(deluxe\)$/i, kind: "alchemy", capacity: 5 },
  { pattern: /^alchemy rig$/i, kind: "alchemy", capacity: 2 },
  { pattern: /^fuel cartridge pack$/i, kind: "shells", capacity: 20 },
  // "Can store up to 5 burden of Adventuring Essentials, a Northi Lantern or
  // items included in this kit ... Cannot store kits or other burden reducing items."
  { pattern: /^adventurer['’]s kit$/i, kind: "adventuring", capacity: 5 }
]);

function officialOf(item) {
  return item?.getFlag?.(SYSTEM_ID, "officialEquipment") ?? item?.flags?.[SYSTEM_ID]?.officialEquipment ?? {};
}

/** The name in the rulebook: a rig renamed "Mira's belt" is still a rig. */
function officialName(item) {
  return String(officialOf(item).sourceName || item?.name || "").trim();
}

/** What a carrier holds and how much, or null for anything else. */
export function carrierOf(item) {
  if (item?.type !== "gear" || !(Number(item.system?.quantity) > 0) || item.system?.stored) return null;
  const found = CARRIERS.find(({ pattern }) => pattern.test(officialName(item)));
  return found ? { kind: found.kind, capacity: found.capacity } : null;
}

/** Which kind of carrier an item can go in, or "". */
export function carriedKind(item) {
  if (item?.type !== "gear" || carrierOf(item) || !(Number(item.system?.burden) > 0)) return "";
  const subType = String(officialOf(item).subType ?? "");
  // Poisons are not on the rig's own list of what it stores.
  if (/\b(?:elixir|flask|potion|salve)\b/i.test(subType)) return "alchemy";
  if (/\bfuel\b/i.test(subType) || /^(?:small|medium|large) shell$/i.test(officialName(item))) return "shells";
  if (item.system.isKit || /\b(?:kit|storage)\b/i.test(subType)) return "";
  if (officialOf(item).category === "Adventuring Essentials" || /^northi lantern$/i.test(officialName(item))) return "adventuring";
  return "";
}

/**
 * What is in which carrier.
 * @param {Iterable<object>} items  A character's items.
 * @returns {{carriers: object, inside: Record<string, number>, saved: number}}
 *   `carriers` by kind: { id, name, capacity, used, free }. `inside` is units
 *   by item id. `saved` is the burden they take off.
 */
export function carrierLoad(items = []) {
  const list = Array.from(items);
  const carriers = {};
  for (const item of list) {
    const carrier = carrierOf(item);
    if (!carrier || carrier.capacity <= (carriers[carrier.kind]?.capacity ?? 0)) continue;
    carriers[carrier.kind] = { id: item.id, name: item.name, capacity: carrier.capacity, used: 0, free: carrier.capacity };
  }
  const inside = {};
  let saved = 0;
  for (const item of list) {
    const carrier = carriers[carriedKind(item)];
    if (!carrier) continue;
    const { burden, quantity, inCarrier } = item.system;
    const wanted = Math.min(Math.max(0, Math.trunc(Number(inCarrier) || 0)), Math.max(0, Number(quantity) || 0));
    const units = Math.min(wanted, Math.floor(carrier.free / burden));
    if (!units) continue;
    inside[item.id] = units;
    carrier.used += units * burden;
    carrier.free -= units * burden;
    // Something that never counted has nothing to take off.
    if (item.system.countsAsBurden !== false) saved += units * burden;
  }
  return { carriers, inside, saved };
}

/** How many of a stack would be inside after adding or removing some. */
export function unitsAfter(item, items, delta) {
  const { carriers, inside } = carrierLoad(items);
  const carrier = carriers[carriedKind(item)];
  if (!carrier) return 0;
  const now = inside[item.id] ?? 0;
  const most = Math.min(Number(item.system.quantity) || 0, now + Math.floor(carrier.free / item.system.burden));
  return Math.max(0, Math.min(most, now + delta));
}
