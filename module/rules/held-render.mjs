/**
 * Wait with redrawing a window while one of its dropdown lists is open.
 *
 * A redraw replaces the page, and with it a list the user has just opened: it
 * closed by itself while they were choosing. Requests that come in meanwhile
 * become one, drawn as soon as the list closes. A browser that can't tell
 * whether a list is open draws at once, as before.
 */
export class HeldRender {
  #app;
  #draw;
  #held = null;

  /**
   * @param {object} app       The window.
   * @param {Function} draw    Draws it: `(options) => super.render(options)`.
   */
  constructor(app, draw) {
    this.#app = app;
    this.#draw = draw;
  }

  get #busy() {
    try {
      return Boolean(this.#app.element?.querySelector?.("select:open"));
    } catch {
      return false;
    }
  }

  render(options = {}) {
    if (!this.#app.rendered || !this.#busy) return this.#draw(options);
    const waiting = this.#held;
    // Asked for the whole window once: then the whole window it is.
    const parts = !options.parts || (waiting && !waiting.parts) ? undefined
      : [...new Set([...waiting?.parts ?? [], ...options.parts])];
    this.#held = { ...waiting, ...options, parts };
    if (!waiting) this.#later();
    return Promise.resolve(this.#app);
  }

  #later() {
    setTimeout(() => {
      if (!this.#app.rendered) this.#held = null;
      if (!this.#held) return;
      // Closing a list without choosing says nothing, so look again.
      if (this.#busy) return this.#later();
      const { parts, ...options } = this.#held;
      this.#held = null;
      this.#draw(parts ? { ...options, parts } : options);
    }, 100);
  }
}
