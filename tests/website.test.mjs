import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { resolveDefence } from "../module/rules/defence-resolution.mjs";
import { derivedGuardValues, guardForDamage } from "../module/rules/damage.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("index.html");
const pack = (name) => readdirSync(new URL("../content/", import.meta.url))
  .filter((file) => new RegExp(`^${name}-\\d+\\.json$`).test(file)).flatMap((file) => JSON.parse(read(`content/${file}`)));

test("the website's compendium list matches the compendiums", () => {
  const listed = Object.fromEntries([...page.matchAll(/<dt>([^<]+)<\/dt><dd>(\d+)<\/dd>/g)].map(([, name, count]) => [name, Number(count)]));
  const abilities = pack("player-abilities");
  const key = abilities.filter((entry) => entry.system.stableId.startsWith("key-ability--")).length;
  const counts = {
    "Abilities": abilities.length - key, "Key abilities": key, "Classes": "classes", "Breakthroughs": "breakthroughs",
    "Races and subraces": "races", "Monsters": "monsters", "Monster abilities": "monster-abilities", "Weapons": "weapons",
    "Armour and shields": "armor-shields", "Mods": "mods", "Crafting materials": "materials", "Consumables": "consumables",
    "Artifices": "artifices", "Gear and kits": "gear-kits", "Keywords": "keywords"
  };
  assert.deepEqual(listed, Object.fromEntries(Object.entries(counts)
    .map(([name, value]) => [name, typeof value === "number" ? value : pack(value).length])));
});

test("the website names the right Foundry version, rulebook and install link", () => {
  const system = JSON.parse(read("system.json"));
  assert.equal(system.compatibility.minimum, "14");
  assert.match(page, /Foundry v14\. Rulebook 0\.13\.3\./);
  assert.ok(page.includes(`value="${system.manifest}"`));
});

test("the website's example attack follows the system's own rules", () => {
  // Agility 5, Toughness 3, medium armour (Guard 2, Evasion -4, Block 8).
  const evasion = 7 + 5 - 4;
  const guards = derivedGuardValues({ toughness: 3, equipmentGuard: 2, equipmentBlockValue: 8 });
  assert.match(page, new RegExp(`Hits Evasion ${evasion}<`));
  assert.match(page, new RegExp(`hp: ${20 + 3 * 10}, rp: ${2 + 5}, dodgeEvasion: ${evasion + 13}, guard: ${guards.guard}, blockGuard: ${guards.blockGuard} `));
  assert.match(read("module/config.mjs"), /LYRIAN\.dodgeBonus = 13;/);
  assert.equal(resolveDefence({ defence: "dodge", attackTotal: 16, dodgeEvasion: evasion + 13 }).hits, false);
  assert.equal(guardForDamage({ defence: "block", ...guards }), 14);
});
