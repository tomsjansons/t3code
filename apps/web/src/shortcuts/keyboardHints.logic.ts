// Without J and K: those scroll straight from the hints.
const HINT_LETTERS = "asdfghlewruiocmpnvtybzxq";

/** `count` distinct labels, shortest first. None starts another, so each fires on its last letter. */
export function hintLabels(count: number): string[] {
  const labels = [""];
  let expanded = 0;
  while (labels.length - expanded < count || labels.length === 1) {
    const prefix = labels[expanded++]!;
    for (const letter of HINT_LETTERS) labels.push(prefix + letter);
  }
  return labels.slice(expanded, expanded + count);
}

export function isHintLetter(key: string): boolean {
  return key.length === 1 && HINT_LETTERS.includes(key);
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

interface Position {
  readonly left: number;
  readonly top: number;
}

// Room for the 1px ring around each label.
const LABEL_GAP_PX = 2;
const MAX_POSITIONS_TRIED = 100;

/**
 * Where to put labels so that none covers another. Labels that fit stay where they are, and only
 * then do the rest take the nearest free spot, so one move never sets off a chain of them.
 */
export function separateLabels(labels: ReadonlyArray<Position & Size>, bounds: Size): Position[] {
  const taken: Array<Position & Size> = [];
  const coverer = (label: Position & Size) =>
    taken.find(
      (other) =>
        label.left < other.left + other.width + LABEL_GAP_PX &&
        other.left < label.left + label.width + LABEL_GAP_PX &&
        label.top < other.top + other.height + LABEL_GAP_PX &&
        other.top < label.top + label.height + LABEL_GAP_PX,
    );
  const homes = labels.map(({ left, top, width, height }) => ({
    left: Math.max(0, Math.min(left, bounds.width - width)),
    top: Math.max(0, Math.min(top, bounds.height - height)),
    width,
    height,
  }));
  const fits = homes.map((home) => {
    if (coverer(home)) return false;
    taken.push(home);
    return true;
  });

  const nearestFree = (home: Position & Size): Position & Size => {
    const { width, height } = home;
    const distance = ({ left, top }: Position) =>
      Math.abs(left - home.left) + Math.abs(top - home.top);
    const queue = [home];
    const seen = new Set<string>();
    for (let tried = 0; tried < MAX_POSITIONS_TRIED && queue.length > 0; tried++) {
      const nearest = queue.reduce((best, next) => (distance(next) < distance(best) ? next : best));
      queue.splice(queue.indexOf(nearest), 1);
      const other = coverer(nearest);
      if (!other) return nearest;
      for (const next of [
        { ...nearest, top: other.top + other.height + LABEL_GAP_PX },
        { ...nearest, left: other.left + other.width + LABEL_GAP_PX },
        { ...nearest, left: other.left - width - LABEL_GAP_PX },
        { ...nearest, top: other.top - height - LABEL_GAP_PX },
      ]) {
        const key = `${next.left},${next.top}`;
        if (
          seen.has(key) ||
          next.left < 0 ||
          next.top < 0 ||
          next.left + width > bounds.width ||
          next.top + height > bounds.height
        )
          continue;
        seen.add(key);
        queue.push(next);
      }
    }
    return home;
  };

  return homes.map((home, index) => {
    if (fits[index]) return home;
    const free = nearestFree(home);
    taken.push(free);
    return free;
  });
}

export type ScrollMove =
  | {
      readonly unit: "line" | "half" | "page";
      readonly direction: 1 | -1;
      readonly axis: "x" | "y";
    }
  | { readonly unit: "end"; readonly direction: 1 | -1; readonly axis: "y" };

const move = (
  unit: "line" | "half" | "page",
  direction: 1 | -1,
  axis: "x" | "y" = "y",
): ScrollMove => ({ unit, direction, axis });

const SCROLL_KEYS: Readonly<Record<string, ScrollMove>> = {
  j: move("line", 1),
  ArrowDown: move("line", 1),
  k: move("line", -1),
  ArrowUp: move("line", -1),
  h: move("line", -1, "x"),
  ArrowLeft: move("line", -1, "x"),
  l: move("line", 1, "x"),
  ArrowRight: move("line", 1, "x"),
  d: move("half", 1),
  u: move("half", -1),
  " ": move("page", 1),
  PageDown: move("page", 1),
  PageUp: move("page", -1),
  G: { unit: "end", direction: 1, axis: "y" },
  End: { unit: "end", direction: 1, axis: "y" },
  gg: { unit: "end", direction: -1, axis: "y" },
  Home: { unit: "end", direction: -1, axis: "y" },
};

/** `pendingG` is whether the previous key was the first half of `gg`. */
export function scrollMoveForKey(
  key: string,
  shiftKey: boolean,
  pendingG: boolean,
): ScrollMove | null {
  if (key === "g" && pendingG) return SCROLL_KEYS.gg!;
  if (key === " " && shiftKey) return move("page", -1);
  return SCROLL_KEYS[key] ?? null;
}
