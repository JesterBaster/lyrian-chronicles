import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { captureScroll, measureAnchor, restoreAnchor, restoreScroll } from "../module/rules/scroll-state.mjs";

/** Stand-in for an application root, given selector -> scrollTop values. */
function application(map = {}) {
  const nodes = {};
  for (const [selector, tops] of Object.entries(map)) {
    nodes[selector] = tops.map((scrollTop) => ({ scrollTop }));
  }
  return { nodes, element: { querySelectorAll: (selector) => nodes[selector] ?? [] } };
}

test("offsets are captured per element and keyed by position", () => {
  const app = application({ ".window-content": [420] });
  assert.deepEqual(captureScroll(app.element), { ".window-content|0": 420 });
});

test("a scroller inside the replaced part is captured too", () => {
  // The creation wizard scrolls .lyr-creation-step, not .window-content. Only
  // looking at the window meant the wizard's offset was never saved at all.
  const app = application({ ".window-content": [0], ".lyr-creation-step": [260] });
  assert.deepEqual(captureScroll(app.element), { ".lyr-creation-step|0": 260 });
});

test("resting offsets are not recorded", () => {
  const app = application({ ".window-content": [0], ".lyr-tab": [0, 0] });
  assert.deepEqual(captureScroll(app.element), {});
});

test("capturing tolerates an application that is not rendered", () => {
  assert.deepEqual(captureScroll(null), {});
  assert.deepEqual(captureScroll(undefined), {});
  assert.deepEqual(captureScroll({}), {});
});

test("offsets are written back onto whatever now holds the same position", () => {
  const app = application({ ".window-content": [0], ".lyr-creation-step": [0] });
  restoreScroll(app.element, { ".window-content|0": 420, ".lyr-creation-step|0": 260 });
  assert.equal(app.nodes[".window-content"][0].scrollTop, 420);
  assert.equal(app.nodes[".lyr-creation-step"][0].scrollTop, 260);
});

test("several scrollers of one kind keep their own offsets", () => {
  const app = application({ ".lyr-tab": [0, 0, 0] });
  restoreScroll(app.element, { ".lyr-tab|0": 10, ".lyr-tab|2": 30 });
  assert.deepEqual(app.nodes[".lyr-tab"].map((n) => n.scrollTop), [10, 0, 30]);
});

test("restoring never forces a jump to the top", () => {
  const app = application({ ".window-content": [150] });
  for (const bad of [0, -20, "nonsense", null]) {
    restoreScroll(app.element, { ".window-content|0": bad });
    assert.equal(app.nodes[".window-content"][0].scrollTop, 150);
  }
});

test("restoring tolerates missing elements and malformed state", () => {
  const app = application({ ".window-content": [0] });
  assert.doesNotThrow(() => restoreScroll(null, { ".window-content|0": 10 }));
  assert.doesNotThrow(() => restoreScroll(app.element, null));
  assert.doesNotThrow(() => restoreScroll(app.element, { "no-divider": 10 }));
  assert.doesNotThrow(() => restoreScroll(app.element, { ".missing|0": 10 }));
});

test("both re-rendering applications capture early and restore after render", () => {
  for (const path of ["module/apps/character-creation.mjs", "module/sheets/actor-sheet.mjs"]) {
    const source = readFileSync(path, "utf8");
    // Captured once before the first part is swapped, since a scroller inside
    // the part no longer exists by the time the replacement is in place.
    assert.match(source, /#scrollOffsets \?\?= captureScroll\(this\.element\)/, path);
    // Restored from _onRender rather than _syncPartState, so every part is
    // present and the page is its final height before the offset is written.
    assert.match(source, /restoreScroll\(this\.element, this\.#scrollOffsets\)/, path);
    assert.match(source, /this\.#scrollOffsets = null/, path);
  }
});

/* -------------------------------------------- */
/*  Keeping the clicked row in place             */
/* -------------------------------------------- */

/**
 * A scroller holding rows laid out top to bottom. `above` is extra content
 * height before the first row, which is what changes between renders.
 */
function anchoredDom({ above = 0, scrollTop = 0, hidden = [] } = {}) {
  const scroller = { scrollTop, getBoundingClientRect: () => ({ top: 100 }) };
  const rows = ["class-a", "class-b", "class-c"].map((anchor, index) => ({
    dataset: { anchor },
    offsetParent: hidden.includes(anchor) ? null : scroller,
    closest: (selector) => (selector === ".lyr-creation-step" ? scroller : null),
    // Row position on screen: scroller top + content above + 40px per row - scroll.
    getBoundingClientRect: () => ({ top: 100 + above + index * 40 - scroller.scrollTop })
  }));
  return { scroller, root: { querySelectorAll: () => rows } };
}

test("the clicked row stays put when content above it grows", () => {
  const before = anchoredDom({ above: 0, scrollTop: 300 });
  const offset = measureAnchor(before.root, "class-c");
  assert.equal(offset, 80 - 300);

  // The re-render adds a 60px chosen strip above the list, and the plain
  // offset restore put the scroller back at 300.
  const after = anchoredDom({ above: 60, scrollTop: 300 });
  assert.equal(restoreAnchor(after.root, "class-c", offset), true);
  assert.equal(after.scroller.scrollTop, 360, "scrolled by exactly the growth above");
  assert.equal(measureAnchor(after.root, "class-c"), offset);
});

test("the clicked row stays put when content above it shrinks", () => {
  const offset = measureAnchor(anchoredDom({ above: 90, scrollTop: 200 }).root, "class-b");
  const after = anchoredDom({ above: 30, scrollTop: 200 });
  restoreAnchor(after.root, "class-b", offset);
  assert.equal(after.scroller.scrollTop, 140);
});

test("a vanished, hidden or unknown anchor leaves the restored offset alone", () => {
  const offset = measureAnchor(anchoredDom({ scrollTop: 50 }).root, "class-a");
  const hidden = anchoredDom({ above: 40, scrollTop: 50, hidden: ["class-a"] });
  assert.equal(restoreAnchor(hidden.root, "class-a", offset), false);
  assert.equal(hidden.scroller.scrollTop, 50);

  const after = anchoredDom({ above: 40, scrollTop: 50 });
  assert.equal(restoreAnchor(after.root, "class-zzz", offset), false);
  assert.equal(restoreAnchor(after.root, null, offset), false);
  assert.equal(restoreAnchor(after.root, "class-a", null), false);
  assert.equal(after.scroller.scrollTop, 50);
  assert.equal(measureAnchor(after.root, null), null);
  assert.equal(measureAnchor(null, "class-a"), null);
});

test("the row is pinned through the window content when the step itself does not scroll", () => {
  // The step grows to fit its rows, so only the window content around it scrolls.
  const build = ({ above, scrollTop }) => {
    const content = { scrollTop, scrollHeight: 3000, clientHeight: 600, parentElement: null };
    const root = { getBoundingClientRect: () => ({ top: 20 }) };
    content.parentElement = root;
    const step = {
      get scrollTop() { return 0; },
      set scrollTop(_value) { /* not scrollable: the browser ignores it */ },
      parentElement: content
    };
    const row = {
      dataset: { anchor: "class-x" },
      offsetParent: step,
      closest: (selector) => (selector === ".lyr-creation-step" ? step : null),
      getBoundingClientRect: () => ({ top: 400 + above - content.scrollTop })
    };
    root.querySelectorAll = (selector) => (selector === "[data-anchor]" ? [row] : []);
    return { root, content };
  };
  const before = build({ above: 0, scrollTop: 250 });
  const offset = measureAnchor(before.root, "class-x");
  const after = build({ above: 90, scrollTop: 250 });
  assert.equal(restoreAnchor(after.root, "class-x", offset), true);
  assert.equal(after.content.scrollTop, 340);
  assert.equal(measureAnchor(after.root, "class-x"), offset);
});

test("a box with hidden overflow never takes the leftover scroll", () => {
  const hiddenBox = { scrollTop: 0, scrollHeight: 900, clientHeight: 700, parentElement: null };
  const root = { getBoundingClientRect: () => ({ top: 0 }) };
  hiddenBox.parentElement = root;
  const step = { get scrollTop() { return 0; }, set scrollTop(_v) {}, parentElement: hiddenBox };
  const row = {
    dataset: { anchor: "a" },
    offsetParent: step,
    closest: (selector) => (selector === ".lyr-creation-step" ? step : null),
    getBoundingClientRect: () => ({ top: 300 - hiddenBox.scrollTop })
  };
  root.querySelectorAll = () => [row];
  const previous = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ overflowY: "hidden" });
  try {
    restoreAnchor(root, "a", 200);
    assert.equal(hiddenBox.scrollTop, 0);
  } finally {
    globalThis.getComputedStyle = previous;
  }
});
