import { msg, type M } from "gt-react";

import { isHTMLElementOfAnyWindow, isShadowRootOfAnyWindow } from "../lib/ownerWindow";
import { registerCommands, registerMenuAction } from "./dispatcher";
import {
  hintLabels,
  isHintLetter,
  type ScrollMove,
  scrollMoveForKey,
  separateLabels,
  type Size,
} from "./keyboardHints.logic";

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
// Tailwind classes that show an element while its `group` is hovered.
const HOVER_REVEAL = /(?:^|:)group-(?:any-)?hover(\/[\w-]+)?:opacity-100$/;
const HOVER_CARD_SELECTOR = '[data-slot="preview-card-trigger"]';
// How long after a hover, and after a card it opened, new controls take to show.
const REVEAL_SCANS_MS = [50, 250];
const MAX_REGIONS = 9;
const MIN_REGION_PX = 48;
const LINE_PX = 60;
const REGION_INSET_PX = 4;
const SAME_BOX_PX = 4;
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Hoverable {
  /** What reacts to the mouse. */
  readonly element: HTMLElement;
  /** The part of it the mouse would be over. */
  readonly target: HTMLElement;
  /** The control that appears, or the element itself when a card opens beside it. */
  readonly anchor: HTMLElement;
}

interface Hint {
  readonly element: HTMLElement;
  readonly label: string;
  readonly tag: HTMLElement;
  /** Set on hints that hover instead of press. */
  readonly hover?: Hoverable;
}

interface Session {
  readonly host: HTMLElement;
  readonly status: HTMLElement;
  readonly outline: HTMLElement;
  readonly hints: ReadonlyArray<Hint>;
  readonly regions: ReadonlyArray<Hint>;
  /** Of every hint's tag, then of every region's. */
  readonly tagSizes: ReadonlyArray<Size>;
  /** What was there before the hover, whose hints are left out; null while every hint shows. */
  readonly beforeHover: ReadonlySet<HTMLElement> | null;
  typed: string;
  /** The area being scrolled; null while the letters show. */
  scrolling: HTMLElement | null;
  pendingG: boolean;
}

function isOwnHost(node: Node): boolean {
  return isHTMLElementOfAnyWindow(node) && node.dataset.keyboardHints !== undefined;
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

/** Whether a mouse over `anchor`, itself hidden or not, would be over `element`. */
function hoverReaches({ element, anchor }: Hoverable): boolean {
  const { left, top, width, height } = anchor.getBoundingClientRect();
  if (width < 1 || height < 1) return false;
  const point = { x: left + width / 2, y: top + height / 2 };
  return containsAcrossShadows(element, elementAt(anchor.ownerDocument, point));
}

/** What to hover so that the hidden `control` appears. */
function findRevealer(control: HTMLElement): Hoverable | null {
  for (let node: HTMLElement | null = control; node; node = node.parentElement) {
    for (const token of node.classList) {
      const match = HOVER_REVEAL.exec(token);
      if (!match) continue;
      const target = node.parentElement;
      const group = target?.closest<HTMLElement>(`.${CSS.escape(`group${match[1] ?? ""}`)}`);
      if (target && group) return { element: group, target, anchor: control };
    }
  }
  return null;
}

function findHoverable(elements: ReadonlyArray<HTMLElement>): Hoverable[] {
  const found: Hoverable[] = [];
  const groups = new Set<HTMLElement>();
  for (const element of elements) {
    if (element.matches(HOVER_CARD_SELECTOR)) {
      if (
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        reachablePoint(element)
      )
        found.push({ element, target: element, anchor: element });
      continue;
    }
    if (
      !element.matches(PRESSABLE_SELECTOR) ||
      // Drag handles do nothing when pressed.
      element.matches(':disabled, [aria-disabled="true"], .cursor-grab') ||
      !element.checkVisibility({ visibilityProperty: true }) ||
      element.checkVisibility({ opacityProperty: true })
    )
      continue;
    const hoverable = findRevealer(element);
    if (!hoverable || groups.has(hoverable.element) || !hoverReaches(hoverable)) continue;
    groups.add(hoverable.element);
    found.push(hoverable);
  }
  return found;
}

/**
 * Hovers `target` without a mouse until the returned function runs. Scripts get the events a mouse
 * would send; styles cannot be told, so index.css lets `data-hint-hover` count as `:hover`.
 */
function holdHover(target: HTMLElement): () => void {
  const path: HTMLElement[] = [];
  for (let node: Node | null = target; node;) {
    if (isHTMLElementOfAnyWindow(node)) path.push(node);
    node = isShadowRootOfAnyWindow(node) ? node.host : node.parentNode;
  }
  const rect = target.getBoundingClientRect();
  const init = {
    bubbles: true,
    composed: true,
    view: target.ownerDocument.defaultView,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  const send = (step: "over" | "enter" | "move" | "out" | "leave") => {
    // Enter and leave do not bubble: each element hears its own.
    const single = step === "enter" || step === "leave";
    for (const element of single ? path : [target]) {
      const own = { ...init, bubbles: !single };
      element.dispatchEvent(
        new PointerEvent(`pointer${step}`, {
          ...own,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        }),
      );
      element.dispatchEvent(new MouseEvent(`mouse${step}`, own));
    }
  };
  for (const element of path) element.dataset.hintHover = "";
  send("over");
  send("enter");
  send("move");
  return () => {
    for (const element of path) delete element.dataset.hintHover;
    send("out");
    send("leave");
  };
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

function focusForPress(element: HTMLElement) {
  if (element.matches(TERMINAL_SELECTOR)) {
    element.closest("[data-terminal-owner]")?.querySelector("textarea")?.focus();
  } else {
    element.focus({ preventScroll: true });
  }
}

/** Opens the context menu of `target`, below `anchor`. */
function openContextMenu(target: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  target.dispatchEvent(
    // A PointerEvent keeps button -1, which contextMenuSourceOf reads as opened from the keyboard.
    new PointerEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: target.ownerDocument.defaultView,
      button: -1,
      clientX: rect.left,
      clientY: rect.bottom,
    }),
  );
}

function press(element: HTMLElement) {
  const view = element.ownerDocument.defaultView;
  const point = reachablePoint(element);
  if (!view || !point) return;
  focusForPress(element);
  if (element.matches(TERMINAL_SELECTOR) || element.matches(FOCUS_ONLY_SELECTOR)) return;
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
 * Keyboard hints for one window: a letter on everything that can be pressed or hovered and a number
 * on every area that scrolls. Focus stays where it was until something is pressed, unless a browser
 * page has it.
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
  /** Outlives the hints, so a revealed control stays while its menu is open. */
  let hover: { readonly target: HTMLElement; readonly end: () => void } | null = null;

  const endHover = () => {
    hover?.end();
    hover = null;
  };

  const startHover = (target: HTMLElement) => {
    endHover();
    const release = holdHover(target);
    const onPointerMove = (event: PointerEvent) => {
      // Layout changes under a resting mouse also send moves, without any movement.
      if (!event.isTrusted || (event.movementX === 0 && event.movementY === 0)) return;
      if (session?.beforeHover) close();
      endHover();
    };
    const onKey = (event: KeyboardEvent) => {
      if (session || MODIFIER_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey)
        return;
      if (!target.querySelector('[data-popup-open], [aria-expanded="true"]')) endHover();
    };
    view.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    view.addEventListener("keydown", onKey, true);
    view.addEventListener("blur", endHover);
    hover = {
      target,
      end: () => {
        view.removeEventListener("pointermove", onPointerMove, true);
        view.removeEventListener("keydown", onKey, true);
        view.removeEventListener("blur", endHover);
        release();
      },
    };
  };

  const close = () => {
    stopSession?.();
    stopSession = null;
    session?.host.remove();
    session = null;
  };

  const place = () => {
    if (!session) return;
    const { hints, regions, tagSizes, scrolling, typed, outline, beforeHover } = session;
    const placed: Array<{ tag: HTMLElement; left: number; top: number } & Size> = [];
    // Read every box before writing any style, so a page of hints costs one layout.
    const reachable = [...hints, ...regions].map(({ element, tag, hover }, index) => {
      if (!element.isConnected || (scrolling && index < hints.length)) return false;
      if (hover ? !hoverReaches(hover) : reachablePoint(element) === null) return false;
      const rect = (hover?.anchor ?? element).getBoundingClientRect();
      const { width, height } = tagSizes[index]!;
      let left = Math.max(rect.left, 0);
      let top = Math.max(rect.top, 0);
      if (index >= hints.length) {
        left += (rect.width - width) / 2;
        top += REGION_INSET_PX;
      } else {
        // What appears is mostly small icons, so their letters go above to keep them readable.
        if (beforeHover && rect.top >= height) top = rect.top - height;
        // A card's trigger can also be pressed, and that hint has the left corner.
        if (hover?.anchor === element) left = rect.right;
      }
      placed.push({ tag, left, top, width, height });
      return true;
    });
    const positions = separateLabels(placed, { width: view.innerWidth, height: view.innerHeight });
    placed.forEach(({ tag }, index) => {
      tag.style.left = `${positions[index]!.left}px`;
      tag.style.top = `${positions[index]!.top}px`;
    });
    [...hints, ...regions].forEach(({ label, tag, element }, index) => {
      const isRegion = index >= hints.length;
      tag.hidden = !reachable[index] || (!isRegion && !label.startsWith(typed));
      if (isRegion) tag.toggleAttribute("data-active", element === scrolling);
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
      : session.beforeHover
        ? m(
            msg(
              "Hovering: letters press what appeared, Shift right-clicks, Backspace shows all hints, Esc closes",
            ),
          )
        : session.regions.length > 0
          ? m(
              msg(
                "Type letters to press or hover, Shift to right-click, 1–9 to scroll that area, Esc closes",
              ),
            )
          : m(msg("Type letters to press or hover, Shift to right-click, Esc closes"));
  };

  const open = (beforeHover: ReadonlySet<HTMLElement> | null = null) => {
    close();
    if (hover && !hover.target.isConnected) endHover();
    const elements = [...elementsIn(doc)];
    const pressable = findPressable(elements).filter((element) => !beforeHover?.has(element));
    const hoverable = beforeHover ? [] : findHoverable(elements);
    const regions = findRegions(elements);
    if (!beforeHover && pressable.length + hoverable.length + regions.length === 0) return;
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
    const labels = hintLabels(pressable.length + hoverable.length);
    const hints: Hint[] = [
      ...pressable.map((element, index) => ({
        element,
        label: labels[index]!,
        tag: tagFor(labels[index]!, "press"),
      })),
      ...hoverable.map((hover, index) => {
        const label = labels[pressable.length + index]!;
        return { element: hover.element, label, tag: tagFor(label, "hover"), hover };
      }),
    ];
    const regionHints: Hint[] = regions.map((element, index) => ({
      element,
      label: String(index + 1),
      tag: tagFor(String(index + 1), "region"),
    }));
    doc.body.append(host);
    host.showPopover();
    session = {
      host,
      status,
      outline,
      hints,
      regions: regionHints,
      tagSizes: [...hints, ...regionHints].map(({ tag }) => tag.getBoundingClientRect()),
      beforeHover,
      typed: "",
      scrolling: null,
      pendingG: false,
    };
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

  /** Hovers, then leaves hints only on what that brought up. */
  const hoverAndHint = (target: HTMLElement) => {
    if (!session) return;
    const before = new Set(
      session.hints.filter(({ hover }) => !hover).map(({ element }) => element),
    );
    startHover(target);
    open(before);
    const scan = () => {
      // Not under a half-typed label, whose letters could move.
      if (session?.beforeHover === before && !session.typed && !session.scrolling) open(before);
    };
    const scanSoon = () => {
      for (const delay of REVEAL_SCANS_MS) view.setTimeout(scan, delay);
    };
    scanSoon();
    // Cards open later, each in a container of its own at the end of the page.
    const cards = new MutationObserver((records) => {
      if (session?.beforeHover !== before) cards.disconnect();
      else if (records.some(({ addedNodes }) => [...addedNodes].some((node) => !isOwnHost(node))))
        scanSoon();
    });
    cards.observe(doc.body, { childList: true });
  };

  /** Shift on the letter that completes a label right-clicks. */
  const typeHint = (key: string, shiftKey: boolean) => {
    if (!session) return;
    if (key === "Backspace") {
      if (session.beforeHover && session.typed === "") {
        endHover();
        open();
        return;
      }
      session.typed = session.typed.slice(0, -1);
      place();
      return;
    }
    if (!isHintLetter(key)) return;
    const typed = session.typed + key;
    const matching = session.hints.filter(({ label }) => label.startsWith(typed));
    if (matching.length === 0) return;
    const [{ element, hover: hoverable, label }] = matching as [Hint];
    if (label === typed) {
      if (shiftKey) {
        close();
        if (!hoverable) focusForPress(element);
        openContextMenu(hoverable?.target ?? element, hoverable?.anchor ?? element);
        if (!hover?.target.contains(element)) endHover();
        return;
      }
      if (hoverable) {
        hoverAndHint(hoverable.target);
        return;
      }
      close();
      press(element);
      if (!hover?.target.contains(element)) endHover();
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
      endHover();
      return false;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const key = plainKey(event);
    if (key === "Escape") {
      close();
      endHover();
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
        typeHint(key.length > 1 ? key : key.toLowerCase(), event.shiftKey);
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
    toggle: () => {
      if (!session || session.scrolling) return open();
      close();
      endHover();
    },
    dispose: () => {
      unregisterToggle();
      close();
      endHover();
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
