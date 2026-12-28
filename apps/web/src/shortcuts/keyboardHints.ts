import { msg, type M } from "gt-react";

import { isHTMLElementOfAnyWindow, isShadowRootOfAnyWindow } from "../lib/ownerWindow";
import { registerCommands, registerMenuAction } from "./dispatcher";
import { hintLabels, isHintLetter, type ScrollMove, scrollMoveForKey } from "./keyboardHints.logic";

const TERMINAL_SELECTOR = "[data-terminal-owner] canvas";
const PRESSABLE_SELECTOR = [
  "a[href]",
  "button",
  'input:not([type="hidden"])',
  "textarea",
  "select",
  "summary",
  "webview",
  "iframe",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="treeitem"]',
  '[tabindex]:not([tabindex^="-"])',
  TERMINAL_SELECTOR,
].join(",");
// Elements a mouse press would put the caret or keyboard in, rather than activate.
const FOCUS_ONLY_SELECTOR =
  'textarea, webview, iframe, [contenteditable="true"], [contenteditable="plaintext-only"], input:not([type="button"], [type="checkbox"], [type="color"], [type="file"], [type="image"], [type="radio"], [type="range"], [type="reset"], [type="submit"])';
const MAX_REGIONS = 9;
const MIN_REGION_PX = 48;
const LINE_PX = 60;
const SAME_BOX_PX = 4;
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Hint {
  readonly element: HTMLElement;
  readonly label: string;
  readonly tag: HTMLElement;
}

interface Session {
  readonly host: HTMLElement;
  readonly status: HTMLElement;
  readonly outline: HTMLElement;
  readonly hints: ReadonlyArray<Hint>;
  readonly regions: ReadonlyArray<Hint>;
  typed: string;
  /** The area being scrolled; null while the letters show. */
  scrolling: HTMLElement | null;
  pendingG: boolean;
}

function* elementsIn(root: Document | ShadowRoot): Generator<HTMLElement> {
  for (const element of root.querySelectorAll("*")) {
    if (isHTMLElementOfAnyWindow(element)) yield element;
    if (element.shadowRoot) yield* elementsIn(element.shadowRoot);
  }
}

function elementAt(doc: Document, { x, y }: Point): Element | null {
  let hit = doc.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

function containsAcrossShadows(outer: Element, inner: Element | null): boolean {
  for (let node: Node | null = inner; node;) {
    if (node === outer) return true;
    node = isShadowRootOfAnyWindow(node) ? node.host : node.parentNode;
  }
  return false;
}

/** A point where a mouse would reach the element, so covered, clipped and inert ones have none. */
function reachablePoint(element: HTMLElement): Point | null {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const rect = element.getBoundingClientRect();
  if (!view || rect.width < 1 || rect.height < 1) return null;
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, view.innerWidth);
  const bottom = Math.min(rect.bottom, view.innerHeight);
  if (right - left < 1 || bottom - top < 1) return null;
  const at = (x: number, y: number): Point => ({
    x: left + (right - left) * x,
    y: top + (bottom - top) * y,
  });
  const points = [at(0.5, 0.5), at(0.1, 0.5), at(0.9, 0.5), at(0.5, 0.1), at(0.5, 0.9)];
  return points.find((point) => containsAcrossShadows(element, elementAt(doc, point))) ?? null;
}

function scrolls(element: HTMLElement): boolean {
  if (element.matches(TERMINAL_SELECTOR)) return true;
  if (element.clientHeight < MIN_REGION_PX || element.scrollHeight - element.clientHeight < 2) {
    return false;
  }
  const { overflowY } = getComputedStyle(element);
  return overflowY === "auto" || overflowY === "scroll";
}

function sameBox(left: HTMLElement, right: HTMLElement): boolean {
  const a = left.getBoundingClientRect();
  const b = right.getBoundingClientRect();
  return (["left", "top", "right", "bottom"] as const).every(
    (side) => Math.abs(a[side] - b[side]) <= SAME_BOX_PX,
  );
}

function findPressable(elements: ReadonlyArray<HTMLElement>): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const element of elements) {
    if (
      !element.matches(PRESSABLE_SELECTOR) ||
      element.matches(':disabled, [aria-disabled="true"]') ||
      !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      !reachablePoint(element)
    )
      continue;
    // A focusable wrapper exactly around its control is one thing to press.
    const previous = found.at(-1);
    if (previous && containsAcrossShadows(previous, element) && sameBox(previous, element)) {
      found.pop();
    }
    found.push(element);
  }
  return found;
}

function findRegions(elements: ReadonlyArray<HTMLElement>): HTMLElement[] {
  const area = (element: HTMLElement) => element.clientWidth * element.clientHeight;
  return elements
    .filter((element) => scrolls(element) && reachablePoint(element) !== null)
    .toSorted((left, right) => area(right) - area(left))
    .slice(0, MAX_REGIONS)
    .toSorted((left, right) => {
      const a = left.getBoundingClientRect();
      const b = right.getBoundingClientRect();
      return a.left - b.left || a.top - b.top;
    });
}

function press(element: HTMLElement) {
  const view = element.ownerDocument.defaultView;
  const point = reachablePoint(element);
  if (!view || !point) return;
  if (element.matches(TERMINAL_SELECTOR)) {
    element.closest("[data-terminal-owner]")?.querySelector("textarea")?.focus();
    return;
  }
  element.focus({ preventScroll: true });
  if (element.matches(FOCUS_ONLY_SELECTOR)) return;
  if (element.matches("select")) {
    (element as HTMLSelectElement).showPicker();
    return;
  }
  // Menus and selects open on the press, not the click, so send what a mouse would.
  const mouse = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    detail: 1,
    clientX: point.x,
    clientY: point.y,
  };
  const pointer = { ...mouse, pointerId: 1, pointerType: "mouse", isPrimary: true };
  element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  element.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
  element.dispatchEvent(new PointerEvent("pointerup", pointer));
  element.dispatchEvent(new MouseEvent("mouseup", mouse));
  element.dispatchEvent(new MouseEvent("click", mouse));
}

function scrollRegion(region: HTMLElement, { unit, direction, axis }: ScrollMove) {
  const page = axis === "y" ? region.clientHeight : region.clientWidth;
  const isTerminal = region.matches(TERMINAL_SELECTOR);
  const distance =
    direction *
    (unit === "line"
      ? LINE_PX
      : unit === "half"
        ? page / 2
        : unit === "page"
          ? page * 0.9
          : isTerminal
            ? page * 10
            : region.scrollHeight);
  const [left, top] = axis === "y" ? [0, distance] : [distance, 0];
  // The timeline follows a running turn until it hears a wheel, and terminals scroll only on one.
  // A synthetic wheel moves nothing by itself.
  const wheel = new WheelEvent("wheel", {
    deltaX: left,
    deltaY: top,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  if (region.dispatchEvent(wheel)) region.scrollBy({ left, top, behavior: "instant" });
}

function plainKey(event: KeyboardEvent): string {
  // Hints are Latin letters, so a Cyrillic or Greek layout goes by the physical key.
  if (/^[\x20-\x7e]$/.test(event.key) || event.key.length > 1) return event.key;
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
  if (!letter) return event.key;
  return event.shiftKey ? letter : letter.toLowerCase();
}

/**
 * Keyboard hints for one window: a letter on everything that can be pressed and a number on every
 * area that scrolls. Focus stays where it was until something is pressed, unless a browser page
 * has it.
 */
export function installKeyboardHints(
  view: Window,
  m: M,
): { readonly toggle: () => void; readonly dispose: () => void } {
  const doc = view.document;
  let session: Session | null = null;
  let stopSession: (() => void) | null = null;
  let lastRegion: HTMLElement | null = null;
  // The chord that opens the hints also closes them, but first reaches the open session.
  let closedHintsOn: KeyboardEvent | null = null;

  const close = () => {
    stopSession?.();
    stopSession = null;
    session?.host.remove();
    session = null;
  };

  const place = () => {
    if (!session) return;
    const { hints, regions, scrolling, typed, outline } = session;
    // Read every box before writing any style, so a page of hints costs one layout.
    const boxes = [...hints, ...regions].map(({ element }) => ({
      rect: element.getBoundingClientRect(),
      reachable: element.isConnected && reachablePoint(element) !== null,
    }));
    [...hints, ...regions].forEach(({ label, tag, element }, index) => {
      const { rect, reachable } = boxes[index]!;
      const isRegion = index >= hints.length;
      tag.hidden = !reachable || (!isRegion && (scrolling !== null || !label.startsWith(typed)));
      tag.style.left = `${Math.max(rect.left, 0)}px`;
      tag.style.top = `${Math.max(rect.top, 0)}px`;
      if (isRegion) {
        tag.style.left = `${Math.max(rect.left, 0) + rect.width / 2}px`;
        tag.toggleAttribute("data-active", element === scrolling);
      }
    });
    outline.hidden = scrolling === null;
    if (scrolling) {
      const rect = scrolling.getBoundingClientRect();
      outline.style.left = `${rect.left}px`;
      outline.style.top = `${rect.top}px`;
      outline.style.width = `${rect.width}px`;
      outline.style.height = `${rect.height}px`;
    }
  };

  const describe = () => {
    if (!session) return;
    session.status.textContent = session.scrolling
      ? m(
          msg(
            "J/K scroll, D/U half a page, GG/G to the ends, 1–9 another area, F hints, Esc closes",
          ),
        )
      : session.regions.length > 0
        ? m(msg("Type letters to press, 1–9 to scroll that area, Esc closes"))
        : m(msg("Type letters to press, Esc closes"));
  };

  const open = () => {
    close();
    const elements = [...elementsIn(doc)];
    const pressable = findPressable(elements);
    const regions = findRegions(elements);
    if (pressable.length === 0 && regions.length === 0) return;
    // A focused browser page keeps every key to itself, so the hints would hear none.
    if (isHTMLElementOfAnyWindow(doc.activeElement) && doc.activeElement.matches("webview")) {
      doc.activeElement.blur();
    }
    const host = doc.createElement("div");
    host.dataset.keyboardHints = "";
    // The top layer, so labels also sit above dialogs and menus.
    host.popover = "manual";
    const tagFor = (label: string, kind: string) => {
      const tag = doc.createElement("span");
      tag.className = `keyboard-hint keyboard-hint-${kind}`;
      tag.textContent = label.toUpperCase();
      tag.setAttribute("aria-hidden", "true");
      host.append(tag);
      return tag;
    };
    const outline = doc.createElement("div");
    outline.className = "keyboard-hint-outline";
    const status = doc.createElement("div");
    status.className = "keyboard-hint-status";
    status.setAttribute("role", "status");
    host.append(outline, status);
    const labels = hintLabels(pressable.length);
    session = {
      host,
      status,
      outline,
      hints: pressable.map((element, index) => ({
        element,
        label: labels[index]!,
        tag: tagFor(labels[index]!, "press"),
      })),
      regions: regions.map((element, index) => ({
        element,
        label: String(index + 1),
        tag: tagFor(String(index + 1), "region"),
      })),
      typed: "",
      scrolling: null,
      pendingG: false,
    };
    doc.body.append(host);
    host.showPopover();
    describe();
    place();

    let frame = 0;
    const schedulePlace = () => {
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(place);
    };
    view.addEventListener("scroll", schedulePlace, { capture: true, passive: true });
    view.addEventListener("resize", schedulePlace);
    view.addEventListener("pointerdown", close, true);
    view.addEventListener("blur", close);
    // Registered last, so it hears keys before every other scope while the hints are open.
    const unregister = registerCommands({}, { view, capture: true, onKeyDown });
    stopSession = () => {
      unregister();
      view.cancelAnimationFrame(frame);
      view.removeEventListener("scroll", schedulePlace, true);
      view.removeEventListener("resize", schedulePlace);
      view.removeEventListener("pointerdown", close, true);
      view.removeEventListener("blur", close);
    };
  };

  const startScrolling = (region: HTMLElement) => {
    if (!session) return;
    lastRegion = region;
    session.scrolling = region;
    session.pendingG = false;
    describe();
    place();
  };

  /** Where J and K go before an area was picked: the last one used, else the largest. */
  const defaultRegion = (): HTMLElement | undefined => {
    const regions = session?.regions.map(({ element }) => element) ?? [];
    if (lastRegion && regions.includes(lastRegion)) return lastRegion;
    return regions.toSorted(
      (left, right) =>
        right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight,
    )[0];
  };

  const typeHint = (key: string) => {
    if (!session) return;
    if (key === "Backspace") {
      session.typed = session.typed.slice(0, -1);
      place();
      return;
    }
    if (!isHintLetter(key)) return;
    const typed = session.typed + key;
    const matching = session.hints.filter(({ label }) => label.startsWith(typed));
    if (matching.length === 0) return;
    if (matching[0]!.label === typed) {
      close();
      press(matching[0]!.element);
      return;
    }
    session.typed = typed;
    place();
  };

  function onKeyDown(event: KeyboardEvent): boolean | void {
    if (!session || MODIFIER_KEYS.has(event.key)) return false;
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (session.scrolling === null) closedHintsOn = event;
      close();
      return false;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const key = plainKey(event);
    if (key === "Escape") {
      close();
      return;
    }
    const region = session.regions.find(({ label }) => label === key)?.element;
    if (region) {
      startScrolling(region);
      return;
    }
    if (session.scrolling === null) {
      const target = key === "j" || key === "k" ? defaultRegion() : undefined;
      if (!target) {
        typeHint(key.toLowerCase() === key || key.length > 1 ? key : key.toLowerCase());
        return;
      }
      startScrolling(target);
    } else if (!session.scrolling.isConnected) {
      // The thread or panel under it was replaced.
      open();
      return;
    }
    if (key === "f") {
      open();
      return;
    }
    const pendingG = session.pendingG;
    session.pendingG = key === "g" && !pendingG;
    const move = scrollMoveForKey(key, event.shiftKey, pendingG);
    if (move && session.scrolling) scrollRegion(session.scrolling, move);
  }

  const unregisterToggle = registerCommands(
    {
      "hints.toggle": (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat || event === closedHintsOn) return;
        open();
      },
      // Listed so a config that gives it the hints' key wins here too, then runs it as usual.
      "projectSearch.toggle": () => false,
    },
    // Capture phase, so the key also leaves widgets that swallow keys.
    { view, capture: true },
  );

  return {
    toggle: () => (session && session.scrolling === null ? close() : open()),
    dispose: () => {
      unregisterToggle();
      close();
    },
  };
}

let mainHints: ReturnType<typeof installKeyboardHints> | null = null;

/** The main window's hints, which a focused desktop browser page can also open. */
export function installMainKeyboardHints(m: M): () => void {
  const hints = installKeyboardHints(window, m);
  mainHints = hints;
  const unregister = registerMenuAction("hints.toggle", hints.toggle);
  return () => {
    unregister();
    hints.dispose();
    if (mainHints === hints) mainHints = null;
  };
}

/** Opens the hints once the command palette that asked for them has left the screen. */
export function showKeyboardHintsAfterPalette() {
  const deadline = performance.now() + 2_000;
  const show = () => {
    if (!document.querySelector("[data-command-palette]")) mainHints?.toggle();
    else if (performance.now() < deadline) requestAnimationFrame(show);
  };
  requestAnimationFrame(show);
}
