/**
 * Preserve scroll offsets across a re-render.
 *
 * Two different things scroll in this system, and they fail for different
 * reasons:
 *
 *   .window-content   sits outside the rendered parts, so it survives the swap
 *                     — but while the old content is detached it holds nothing
 *                     and the browser clamps its offset to zero.
 *   .lyr-creation-step  sits *inside* the part, so the element itself is
 *                     destroyed and rebuilt and its offset starts at zero.
 *
 * An earlier version only looked at .window-content, which meant the creation
 * wizard — whose scrolling element is the step, not the window — kept jumping
 * to the top on every skill +/-.
 */

/** Elements that can scroll, in the order they are captured and restored. */
const SCROLLERS = Object.freeze([".window-content", ".lyr-creation-step", ".lyr-tab"]);

/**
 * Read every non-zero scroll offset under an application root.
 * Offsets of zero are skipped: they are the default, so recording them would
 * only ever let a later restore fight a legitimate position.
 */
export function captureScroll(element) {
  const offsets = {};
  if (typeof element?.querySelectorAll !== "function") return offsets;

  for (const selector of SCROLLERS) {
    const nodes = Array.from(element.querySelectorAll(selector));
    nodes.forEach((node, index) => {
      const top = Number(node?.scrollTop) || 0;
      if (top > 0) offsets[`${selector}|${index}`] = top;
    });
  }
  return offsets;
}

/** Write captured offsets back onto whatever now occupies the same positions. */
export function restoreScroll(element, offsets) {
  if (typeof element?.querySelectorAll !== "function") return;
  if (!offsets || typeof offsets !== "object") return;

  for (const [key, value] of Object.entries(offsets)) {
    const top = Number(value) || 0;
    if (top <= 0) continue;
    const divider = key.lastIndexOf("|");
    if (divider < 0) continue;
    const node = element.querySelectorAll(key.slice(0, divider))[Number(key.slice(divider + 1))];
    if (node) node.scrollTop = top;
  }
}

/**
 * Keep the row the player just clicked where it was on screen.
 *
 * Restoring the old scrollTop is not enough in the creation wizard: a click
 * also changes what sits *above* the row (a chosen-items strip grows, a level
 * panel opens under the picked class, "needs first" lines vanish as classes
 * unlock), so the same offset lands somewhere else and the list appears to
 * jump down on every click. Instead, measure the clicked row's distance from
 * the top of its scrolling container before the re-render, and scroll the
 * new content so the same row is the same distance down afterwards.
 */
const ANCHOR_SCROLLER = ".lyr-creation-step";

function anchorNode(element, key) {
  if (!key || typeof element?.querySelectorAll !== "function") return null;
  return Array.from(element.querySelectorAll("[data-anchor]"))
    .find((node) => node.dataset?.anchor === key) ?? null;
}

/**
 * What the row's position is measured against: the application root when it
 * can be measured (the window does not move between renders), otherwise the
 * step. Measuring against the step alone missed the case where the step does
 * not scroll at all and the whole window content scrolls instead, because the
 * row never moves relative to a step that moves with it.
 */
function reference(element, scroller) {
  return typeof element?.getBoundingClientRect === "function" ? element : scroller;
}

/** Distance of the anchored row below the top of the application, or null. */
export function measureAnchor(element, key) {
  const node = anchorNode(element, key);
  const scroller = node?.closest?.(ANCHOR_SCROLLER);
  if (!node || !scroller) return null;
  return node.getBoundingClientRect().top - reference(element, scroller).getBoundingClientRect().top;
}

/**
 * Scroll so the anchored row sits `offset` below the application top again.
 * The step is tried first; whatever is left over goes to the boxes around it
 * (the window content), so the row lands back in place whichever one scrolls.
 * Returns false when the row is gone (removed, or hidden by a filter), so the
 * caller keeps the plain restored offset instead.
 */
export function restoreAnchor(element, key, offset) {
  if (!Number.isFinite(offset)) return false;
  const node = anchorNode(element, key);
  const scroller = node?.closest?.(ANCHOR_SCROLLER);
  if (!node || !scroller || node.offsetParent === null) return false;
  const base = reference(element, scroller);
  const drift = () => node.getBoundingClientRect().top - base.getBoundingClientRect().top - offset;
  let box = scroller;
  let delta = drift();
  while (box && Math.abs(delta) >= 1) {
    if (box === scroller || canScroll(box)) {
      box.scrollTop = (Number(box.scrollTop) || 0) + delta;
      delta = drift();
    }
    if (box === element) break;
    box = box.parentElement ?? null;
  }
  return true;
}

/**
 * Only a box the player can scroll takes the leftover: setting scrollTop also
 * moves a box with hidden overflow, which could push a window header away.
 */
function canScroll(box) {
  if (!(Number(box.scrollHeight) > Number(box.clientHeight))) return false;
  const style = globalThis.getComputedStyle?.(box);
  return !style || /auto|scroll|overlay/.test(style.overflowY);
}
