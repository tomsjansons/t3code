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
