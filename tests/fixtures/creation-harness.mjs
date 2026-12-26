import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Collection, installFoundryStub, makeItem } from "./foundry-stub.mjs";

/**
 * The real character creator and the real actor document, on the shipped
 * compendium content, with an actor that stores what it is told.
 */
export async function harness() {
  const restore = installFoundryStub();

  const ROOT = path.resolve(import.meta.dirname, "..", "..");
  const read = (...parts) => readFileSync(path.join(ROOT, ...parts), "utf8");
  const content = (...files) => files.flatMap((file) => JSON.parse(read("content", `${file}.json`)));

  const setPath = (target, dotted, value) => {
    const keys = dotted.split(".");
    let node = target;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = value;
  };

  const { LyrianCharacter, LyrianNPC } = await import("../../module/data/actor.mjs");
  const ItemModels = await import("../../module/data/item.mjs");
  const MODELS = {
    class: ItemModels.LyrianClass, race: ItemModels.LyrianRace, breakthrough: ItemModels.LyrianBreakthrough,
    ability: ItemModels.LyrianAbility, monsterAbility: ItemModels.LyrianMonsterAbility, weapon: ItemModels.LyrianWeapon, armor: ItemModels.LyrianArmor,
    gear: ItemModels.LyrianGear, equipment: ItemModels.LyrianEquipment
  };

  /** An Actor that really stores what it is told, so a whole run can be checked. */
  class StatefulActor {
    constructor({ type = "character", name = "Hero", items = [] } = {}) {
      Object.assign(this, { id: "hero", _id: "hero", type, name, uuid: "Actor.hero", flags: {}, isOwner: true });
      this.items = new Collection();
      this.source = {};
      this.sheet = { render() {} };
      this.add(items);
      this.prepare();
    }
    getFlag(scope, key) { return this.flags?.[scope]?.[key]; }
    testUserPermission() { return true; }
    getRollData() { return { ...this.system }; }
    get _source() { return { system: this.source }; }
    prepare() {
      this.system = new (this.type === "character" ? LyrianCharacter : LyrianNPC)(this.source, { parent: this });
      this.source = structuredClone(this.system._source);
      for (const item of this.items) {
        item.system = new MODELS[item.type](item.stored, { parent: item });
        item.system.prepareBaseData();
        item.system.prepareDerivedData();
      }
      this.system.prepareBaseData();
      this.system.prepareDerivedData();
    }
    add(list) {
      return list.map((data) => {
        const item = makeItem(MODELS[data.type], { ...data, flags: data.flags ?? {} });
        item.stored = structuredClone(item._source.system);
        Object.assign(item, { parent: this, actor: this, isOwned: true });
        item.toObject = () => ({ name: item.name, type: item.type, flags: structuredClone(item.flags), system: structuredClone(item.stored) });
        item.unsetFlag = async (scope, key) => { delete item.flags[scope][key]; this.prepare(); };
        item.update = async (changes) => { this.patch(item, changes); this.prepare(); return item; };
        this.items.set(item.id, item);
        return item;
      });
    }
    patch(item, changes) {
      for (const [key, value] of Object.entries(changes)) {
        if (key.startsWith("system.")) setPath(item.stored, key.slice(7), value);
        else if (key.startsWith("flags.")) setPath(item, key, value);
      }
    }
    async update(changes) {
      for (const [key, value] of Object.entries(changes)) {
        if (key.startsWith("system.")) setPath(this.source, key.slice(7), value);
        else setPath(this, key, value);
      }
      this.prepare();
      return this;
    }
    async createEmbeddedDocuments(_type, list) { const made = this.add(list); this.prepare(); return made; }
    async deleteEmbeddedDocuments(_type, ids) { for (const id of ids) this.items.delete(id); this.prepare(); }
    async updateEmbeddedDocuments(_type, list) {
      for (const { _id, ...changes } of list) this.patch(this.items.get(_id), changes);
      this.prepare();
    }
  }
  globalThis.Actor = StatefulActor;
  const { LyrianActor } = await import("../../module/documents/actor.mjs");
  const { LyrianCharacterCreation, applyCreationInput } = await import("../../module/apps/character-creation.mjs");
  const { evaluateItemRequirements } = await import("../../module/rules/requirements.mjs");

  const PACKS = {
    races: content("races-01"), classes: content("classes-01", "classes-02"),
    breakthroughs: content("breakthroughs-01"), weapons: content("weapons-01"),
    "armor-shields": content("armor-shields-01"), consumables: content("consumables-01"),
    "gear-kits": content("gear-kits-01"), artifices: content("artifices-01"), "player-abilities": []
  };
  PACKS["player-abilities"] = content(...readdirSync(path.join(ROOT, "content"))
    .filter((file) => file.startsWith("player-abilities")).map((file) => file.replace(".json", "")));

  const asDocument = (entry) => entry && ({
    ...entry, id: entry._id,
    getFlag: (scope, key) => entry.flags?.[scope]?.[key],
    toObject: () => structuredClone(entry)
  });
  globalThis.game.packs = new Map(Object.entries(PACKS).map(([name, entries]) => [`lyrian-chronicles.${name}`, {
    // Only the fields asked for, as a real compendium index gives.
    getIndex: async ({ fields = [] } = {}) => entries.map((entry) => ({
      _id: entry._id, name: entry.name, img: entry.img,
      system: Object.fromEntries(fields.filter((field) => field.startsWith("system."))
        .map((field) => field.slice(7)).filter((field) => field in entry.system)
        .map((field) => [field, structuredClone(entry.system[field])]))
    })),
    getDocument: async (id) => asDocument(entries.find((entry) => entry._id === id))
  }]));
  globalThis.fromUuid = async (uuid) => {
    const [, , pack, , id] = uuid.split(".");
    return asDocument(PACKS[pack]?.find((entry) => entry._id === id)) ?? null;
  };
  globalThis.foundry.utils.setProperty = setPath;

  const find = (pack, name) => {
    const entry = PACKS[pack].find((candidate) => candidate.name === name);
    assert.ok(entry, `${pack} has "${name}"`);
    return entry;
  };
  const itemData = (pack, name) => {
    const { _id, ...data } = structuredClone(find(pack, name));
    return data;
  };
  const owns = (actor, name) => actor.items.filter((item) => item.name === name);
  const action = (app, name, dataset) =>
    LyrianCharacterCreation.DEFAULT_OPTIONS.actions[name].call(app, {}, { dataset });

  /** A wizard one click from done: Bearfolk Chimera, one class, all points spent. */
  function wizard(actor = new LyrianActor()) {
    const app = new LyrianCharacterCreation(actor);
    app.render = () => app;
    app.close = async () => app;
    const input = (name, value, checked) => applyCreationInput(app.creationState, { name, value, checked });
    input("raceId", find("races", "Chimera")._id);
    input("ancestryId", find("races", "Bearfolk")._id);
    input("classPick", find("classes", "Fighter")._id, true);
    [["power", 5], ["focus", 4], ["agility", 4], ["toughness", 3]]
      .forEach(([key], index) => input(`mainAssign.${key}`, String(globalMain[index])));
    Object.keys(LYRIAN.subStats).forEach((key, index) => input(`subAssign.${key}`, String(LYRIAN.subStatArray[index])));
    app.creationState.skillSpend = { athletics: app.creationState.skillPoints };
    return { app, actor, input, state: app.creationState };
  }
  const { LYRIAN } = await import("../../module/config.mjs");
  const globalMain = LYRIAN.mainStatArray;

  async function finish(run) {
    const context = await run.app._prepareContext();
    for (const pool of run.keepRaceSkills ? [] : context.raceSkillPools) {
      run.state.raceSkillSpend[pool.race.id] = { [pool.skills[0].key]: pool.points };
    }
    const warnings = [];
    globalThis.ui.notifications.warn = (message) => warnings.push(message);
    await action(run.app, "finish", {});
    assert.deepEqual(warnings, []);
    assert.equal(run.actor.getFlag("lyrian-chronicles", "characterCreation")?.applied, true);
    return run.actor;
  }

  return {
    LYRIAN, LyrianActor, PACKS, action, content, evaluateItemRequirements, find, finish, itemData, owns, read, restore,
    wizard, LyrianCharacterCreation, applyCreationInput
  };
}
