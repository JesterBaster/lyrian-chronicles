/**
 * Expertise a trait or key ability gives for nothing. Worked out from the
 * abilities on the sheet and never saved, so it goes when they do.
 */
export const FREE_EXPERTISE = Object.freeze({
  // Anubis: "+5 Expertise bonus to insight checks when looking to discern if someone is lying"
  "ability--weighing-the-heart": { skill: "insight", name: "Detecting Lies", rank: 5 },
  // Cu Sith: "a +5 Expertise bonus to Perception (Smell)"
  "ability--scent": { skill: "perception", name: "Smell", rank: 5 },
  // Mothfolk: "a +10 expertise bonus to Perception (Vibration Sense)"
  "ability--antennae": { skill: "perception", name: "Vibration Sense", rank: 10 },
  // Onmyoji: "+5 points in Art: Calligraphy expertise skill"
  "key-ability--expert-scribe": { skill: "art", name: "Calligraphy", rank: 5 },
  // Scout: "a +5 bonus in Art (Cartography) expertise"
  "key-ability--independent-actor": { skill: "art", name: "Cartography", rank: 5 }
});

/** @returns {Record<string, {name: string, rank: number, source: string}[]>} By skill. */
export function freeExpertise(items = []) {
  const out = {};
  for (const item of items) {
    const entry = item.type === "ability" ? FREE_EXPERTISE[item.system.stableId] : null;
    if (!entry) continue;
    const list = out[entry.skill] ??= [];
    if (!list.some(({ name }) => name === entry.name)) list.push({ name: entry.name, rank: entry.rank, source: item.name });
  }
  return out;
}
