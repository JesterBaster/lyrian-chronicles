/**
 * Just enough of the Foundry runtime to build real prepared documents from the
 * system's data models and to run sheet and application context preparation
 * outside Foundry.
 *
 * Unlike the `new Proxy({}, ...)` field stub other tests use, these fields know
 * their initial values, so `new LyrianCharacter({...})` yields the same source
 * and initialized data Foundry would hand `prepareDerivedData`: nested schema
 * objects, arrays, and SetFields as real Sets.
 *
 * Install with `installFoundryStub()` BEFORE importing any system module, and
 * call the returned `restore()` in `test.after` so other files are unaffected
 * (node --test runs each file in its own process, but restoring keeps the
 * contract explicit).
 */

/* -------------------------------------------- */
/*  Data fields                                  */
/* -------------------------------------------- */

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

class DataField {
  constructor(options = {}) {
    this.options = options;
    this.initial = options.initial;
    this.required = options.required ?? false;
    this.nullable = options.nullable ?? false;
    this.blank = options.blank;
    this.choices = options.choices;
  }

  getInitialValue() {
    return typeof this.initial === "function" ? this.initial() : clone(this.initial);
  }

  /** Source value -> the value a prepared data model holds. */
  initialize(value) {
    return clone(value);
  }
}

class NumberField extends DataField {
  getInitialValue() {
    return this.initial ?? (this.nullable ? null : undefined);
  }
}

class StringField extends DataField {
  getInitialValue() {
    if (this.initial !== undefined) return super.getInitialValue();
    if (this.nullable) return null;
    // Foundry's StringField defaults to "" whenever a blank string is valid.
    return this.blank === false || this.choices ? undefined : "";
  }
}

class HTMLField extends StringField {}
class FilePathField extends StringField {}
class DocumentUUIDField extends StringField {}

class BooleanField extends DataField {
  getInitialValue() {
    return this.initial ?? false;
  }
}

class ObjectField extends DataField {
  getInitialValue() {
    return this.initial === undefined ? {} : super.getInitialValue();
  }
}

class ArrayField extends DataField {
  constructor(element, options = {}) {
    super(options);
    this.element = element;
  }

  getInitialValue() {
    return this.initial === undefined ? [] : super.getInitialValue();
  }

  initialize(value) {
    return Array.from(value ?? [], (entry) => this.element?.initialize
      ? this.element.initialize(entry)
      : clone(entry));
  }
}

class SetField extends ArrayField {
  initialize(value) {
    return new Set(super.initialize(value));
  }
}

class SchemaField extends DataField {
  constructor(fields = {}, options = {}) {
    super(options);
    this.fields = fields;
  }

  getInitialValue() {
    return Object.fromEntries(
      Object.entries(this.fields).map(([key, field]) => [key, field.getInitialValue()])
    );
  }

  /** Fill missing keys of `source` with initial values, recursively. */
  sourceFrom(source = {}) {
    const out = {};
    for (const [key, field] of Object.entries(this.fields)) {
      const given = source?.[key];
      if (field instanceof SchemaField) out[key] = field.sourceFrom(given ?? {});
      else if (given === undefined) out[key] = field.getInitialValue();
      else out[key] = clone(given instanceof Set ? [...given] : given);
    }
    // Keys the schema does not define are dropped, as Foundry's cleaning does.
    return out;
  }

  initialize(value = {}) {
    return Object.fromEntries(
      Object.entries(this.fields).map(([key, field]) => [key, field.initialize(value?.[key])])
    );
  }
}

const fields = {
  DataField,
  NumberField,
  StringField,
  HTMLField,
  FilePathField,
  DocumentUUIDField,
  BooleanField,
  ObjectField,
  ArrayField,
  SetField,
  SchemaField
};

/* -------------------------------------------- */
/*  TypeDataModel                                */
/* -------------------------------------------- */

const SCHEMAS = new WeakMap();

class TypeDataModel {
  static get schema() {
    if (!SCHEMAS.has(this)) SCHEMAS.set(this, new SchemaField(this.defineSchema()));
    return SCHEMAS.get(this);
  }

  constructor(data = {}, { parent = null } = {}) {
    Object.defineProperty(this, "parent", { value: parent, writable: true, enumerable: false });
    const source = this.constructor.schema.sourceFrom(data);
    Object.defineProperty(this, "_source", { value: source, writable: true, enumerable: false });
    Object.assign(this, this.constructor.schema.initialize(source));
  }

  get schema() {
    return this.constructor.schema;
  }

  prepareBaseData() {}
  prepareDerivedData() {}
}

/* -------------------------------------------- */
/*  Collection                                   */
/* -------------------------------------------- */

/** Foundry's Collection: a Map that iterates its values and has array helpers. */
export class Collection extends Map {
  constructor(entries = []) {
    super(entries);
  }

  *[Symbol.iterator]() {
    yield* this.values();
  }

  get contents() {
    return Array.from(this.values());
  }

  filter(fn) { return this.contents.filter(fn); }
  map(fn) { return this.contents.map(fn); }
  find(fn) { return this.contents.find(fn); }
  some(fn) { return this.contents.some(fn); }
  every(fn) { return this.contents.every(fn); }
  reduce(fn, initial) { return this.contents.reduce(fn, initial); }

  getName(name) {
    return this.find((entry) => entry.name === name);
  }
}

/* -------------------------------------------- */
/*  Application base classes                     */
/* -------------------------------------------- */

/**
 * The parts of ApplicationV2 / DocumentSheetV2 context preparation the system
 * builds on. The real base `_prepareContext` contributes generic keys the
 * system code does not read, so `{}` stands in for it.
 */
class ApplicationV2 {
  constructor(options = {}) {
    this.options = options;
    this.element = null;
  }

  get state() { return 0; }
  get rendered() { return false; }

  async _prepareContext() {
    return {};
  }

  async _preparePartContext(partId, context) {
    return context;
  }

  _configureRenderParts() {
    return Object.fromEntries(Object.keys(this.constructor.PARTS ?? {}).map((key) => [key, {}]));
  }

  _prepareTabs(group) {
    const config = this.constructor.TABS?.[group];
    return Object.fromEntries((config?.tabs ?? []).map((tab) => [tab.id, { ...tab, group }]));
  }

  render() {
    return this;
  }

  close() {
    return this;
  }
}

class DocumentSheetV2 extends ApplicationV2 {
  constructor(options = {}) {
    super(options);
    this.document = options.document;
  }

  get isEditable() {
    return true;
  }
}

class ActorSheetV2 extends DocumentSheetV2 {
  get actor() { return this.document; }
}

class ItemSheetV2 extends DocumentSheetV2 {
  get item() { return this.document; }
}

const HandlebarsApplicationMixin = (Base) => class HandlebarsApplication extends Base {};

/* -------------------------------------------- */
/*  Globals                                      */
/* -------------------------------------------- */

/** Every enrichHTML call, so a test can check what reached the enricher. */
export const enriched = [];

function makeGame({ settings = {} } = {}) {
  const user = {
    id: "user-gm",
    name: "Gamemaster",
    isGM: true,
    active: true,
    flags: {},
    getFlag(scope, key) { return this.flags?.[scope]?.[key]; },
    async setFlag() {}
  };
  return {
    user,
    users: new Collection([[user.id, user]]),
    actors: new Collection(),
    packs: new Collection(),
    i18n: {
      lang: "en",
      localize: (key) => String(key),
      format: (key, data = {}) => `${key} ${JSON.stringify(data)}`,
      has: () => true
    },
    settings: {
      get(scope, key) {
        if (key in settings) return settings[key];
        throw new Error(`Setting ${scope}.${key} is not registered in the stub`);
      },
      async set() {}
    },
    socket: { emit() {}, on() {} }
  };
}

/**
 * Replace the Foundry globals the system reads. Returns `restore()`.
 * @param {object} [options]
 * @param {object} [options.settings]  World setting values by key.
 */
export function installFoundryStub({ settings = {} } = {}) {
  const names = ["foundry", "game", "ui", "CONFIG", "fromUuid", "fromUuidSync", "Hooks"];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));

  globalThis.foundry = {
    abstract: { TypeDataModel, DataModel: TypeDataModel },
    data: { fields },
    utils: {
      deepClone: (value) => structuredClone(value),
      mergeObject: (target, source) => Object.assign(target, source),
      getProperty: (object, path) => String(path).split(".").reduce((o, k) => o?.[k], object),
      escapeHTML: (value) => String(value),
      cleanHTML: (value) => String(value),
      randomID: () => Math.random().toString(36).slice(2, 18)
    },
    applications: {
      api: { ApplicationV2, DocumentSheetV2, HandlebarsApplicationMixin, DialogV2: class {} },
      sheets: { ActorSheetV2, ItemSheetV2 },
      ux: {
        TextEditor: {
          implementation: {
            enrichHTML: async (content, options) => {
              enriched.push({ content, options });
              return content;
            }
          }
        }
      }
    }
  };
  globalThis.game = makeGame({ settings });
  globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
  globalThis.CONFIG = {};
  globalThis.Hooks = { on() {}, once() {}, callAll() {}, call() { return true; } };
  globalThis.fromUuidSync = (uuid) => globalThis.game.actors.find((actor) => actor.uuid === uuid) ?? null;
  globalThis.fromUuid = async (uuid) => globalThis.fromUuidSync(uuid);

  return function restore() {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  };
}

/* -------------------------------------------- */
/*  Documents                                    */
/* -------------------------------------------- */

let counter = 0;
const nextId = (prefix) => `${prefix}${String(++counter).padStart(16 - prefix.length, "0")}`;

function flagAccessors(doc) {
  doc.getFlag = (scope, key) => doc.flags?.[scope]?.[key];
  doc.testUserPermission = () => true;
  return doc;
}

/**
 * A prepared embedded or world Item, built from its real data model.
 * @param {Function} Model  The item's TypeDataModel class.
 */
export function makeItem(Model, { type, name, system = {}, flags = {}, id = nextId("item"), img } = {}) {
  const item = flagAccessors({
    id,
    _id: id,
    name: name ?? `${type} ${id}`,
    type,
    img: img ?? "icons/svg/item-bag.svg",
    uuid: `Item.${id}`,
    flags: structuredClone(flags),
    parent: null,
    actor: null,
    isOwned: false,
    getRollData() {
      const data = { ...this.system };
      if (this.actor) Object.assign(data, this.actor.getRollData());
      return data;
    }
  });
  item.system = new Model(system, { parent: item });
  item._source = { _id: id, name: item.name, type, system: structuredClone(item.system._source), flags: item.flags };
  item.system.prepareBaseData();
  item.system.prepareDerivedData();
  return item;
}

/**
 * A prepared Actor: its items are embedded first, because the actor's derived
 * data reads them, exactly as Foundry prepares embedded documents first.
 * @param {Function} Model  The actor's TypeDataModel class.
 * @param {object[]} items  Items from `makeItem`.
 */
export function makeActor(Model, { type, name, system = {}, items = [], flags = {}, id = nextId("actor") } = {}) {
  const actor = flagAccessors({
    id,
    _id: id,
    name: name ?? `${type} ${id}`,
    type,
    img: "icons/svg/mystery-man.svg",
    uuid: `Actor.${id}`,
    flags: structuredClone(flags),
    isOwner: true,
    items: new Collection(items.map((item) => [item.id, item])),
    getRollData() {
      const data = { ...this.system };
      for (const [key, stat] of Object.entries(this.system.stats ?? {})) data[key] = stat.total ?? stat.value;
      return data;
    },
    async update() {}
  });
  for (const item of items) {
    item.parent = actor;
    item.actor = actor;
    item.isOwned = true;
    item.uuid = `Actor.${id}.Item.${item.id}`;
  }
  actor.system = new Model(system, { parent: actor });
  actor._source = { _id: id, name: actor.name, type, system: structuredClone(actor.system._source), flags: actor.flags };
  actor.system.prepareBaseData();
  actor.system.prepareDerivedData();
  return actor;
}
