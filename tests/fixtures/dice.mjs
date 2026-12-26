/**
 * A Roll that does the sums Foundry's would for the formulas this system uses:
 * dice, numbers, @names, + - * / ( ) and floor/ceil/min/max.
 */
export class TestRoll {
  /** What each die shows, from 0 (its lowest) to 1 (its highest). */
  static luck = 0.5;

  constructor(formula, data = {}) {
    this.data = data;
    this.formula = String(formula).replace(/@([\w.]+)/g, (_, path) => {
      const value = path.split(".").reduce((node, key) => node?.[key], data);
      if (!Number.isFinite(Number(value))) throw new Error(`@${path} is not a number in "${formula}"`);
      return `(${Number(value)})`;
    });
  }

  static validate(formula) {
    try { new TestRoll(String(formula).replace(/@[\w.]+/g, "1")).#total(false); return true; } catch { return false; }
  }

  #total(maximize) {
    this.dice = [];
    const sum = this.formula.replace(/(\d+)d(\d+)/gi, (_, count, faces) => {
      const face = maximize ? Number(faces) : Math.max(1, Math.ceil(TestRoll.luck * Number(faces)));
      this.dice.push({ total: Number(count) * face, number: Number(count), faces: Number(faces) });
      return `(${Number(count) * face})`;
    }).replace(/\b(floor|ceil|min|max)\b/g, "Math.$1");
    if (/[^\d\s+\-*/().,Mathflorcimnx]/.test(sum)) throw new Error(`Not a formula: ${this.formula}`);
    const total = Function(`return (${sum});`)();
    if (!Number.isFinite(total)) throw new Error(`No number: ${this.formula}`);
    return total;
  }

  async evaluate({ maximize = false } = {}) {
    this.total = this.#total(maximize);
    return this;
  }

  async getTooltip() { return ""; }
  async toMessage() { return {}; }
}
