/**
 * Vim keys for the composer, over plain text: the composer maps its document to a string where
 * blocks are separated by "\n" and inline chips are U+FFFC, runs a key through here, and applies
 * the resulting edit and cursor back to the document.
 */

export type VimMode = "insert" | "normal" | "visual";

export interface VimRegister {
  readonly text: string;
  readonly linewise: boolean;
}

export interface VimState {
  readonly mode: VimMode;
  /** Keys typed so far of an unfinished command, such as `d2` or `ci`. */
  readonly pending: string;
  /** Visual mode's fixed end, as a character index. */
  readonly visualAnchor: number | null;
  /** The x position a run of j and k keeps to while it crosses shorter rows. */
  readonly goalX: number | null;
}

export const INITIAL_VIM_STATE: VimState = {
  mode: "insert",
  pending: "",
  visualAnchor: null,
  goalX: null,
};

/** Moves over rows as displayed, where a long line wraps onto several. */
export type MoveRows = (
  cursor: number,
  rows: number,
  goalX: number | null,
) => { readonly cursor: number; readonly goalX: number };

export interface VimResult {
  readonly state: VimState;
  /** Character index of the cursor after the edit, in the edited text. */
  readonly cursor: number;
  readonly edit?: { readonly from: number; readonly to: number; readonly insert: string };
  readonly register?: VimRegister;
  readonly history?: "undo" | "redo";
}

/** What `handleVimKey` returns when the key is not for vim: the editor handles it as usual. */
export const VIM_PASS = null;

type Motion = {
  /** Target cursor index. */
  readonly to: number;
  readonly kind: "exclusive" | "inclusive" | "linewise";
};

type Range = { readonly from: number; readonly to: number; readonly linewise: boolean };

const OPERATORS = new Set(["d", "c", "y"]);

function lineStart(text: string, index: number): number {
  return text.lastIndexOf("\n", index - 1) + 1;
}

/** Index of the line's "\n", or the text length on the last line. */
function lineEnd(text: string, index: number): number {
  const end = text.indexOf("\n", index);
  return end === -1 ? text.length : end;
}

/** Normal mode keeps the cursor on a character, never past the end of a non-empty line. */
function clampNormal(text: string, index: number): number {
  const bounded = Math.max(0, Math.min(index, text.length));
  const start = lineStart(text, bounded);
  const end = lineEnd(text, bounded);
  return Math.max(start, Math.min(bounded, end - 1));
}

function charClass(char: string | undefined, bigWord: boolean): 0 | 1 | 2 {
  if (char === undefined || /\s/.test(char)) return 0;
  if (bigWord) return 1;
  return /\w/.test(char) ? 1 : 2;
}

function wordForward(text: string, index: number, bigWord: boolean): number {
  let i = index;
  const startClass = charClass(text[i], bigWord);
  if (startClass !== 0) {
    while (i < text.length && charClass(text[i], bigWord) === startClass) i++;
  }
  while (i < text.length && charClass(text[i], bigWord) === 0) {
    // An empty line is a word of its own.
    if (text[i] === "\n" && text[i + 1] === "\n") return i + 1;
    i++;
  }
  return i;
}

function wordEnd(text: string, index: number, bigWord: boolean): number {
  let i = index + 1;
  while (i < text.length && charClass(text[i], bigWord) === 0) i++;
  if (i >= text.length) return Math.max(0, text.length - 1);
  const cls = charClass(text[i], bigWord);
  while (i + 1 < text.length && charClass(text[i + 1], bigWord) === cls) i++;
  return i;
}

function wordBackward(text: string, index: number, bigWord: boolean): number {
  let i = index - 1;
  while (i > 0 && charClass(text[i], bigWord) === 0) i--;
  if (i <= 0) return 0;
  const cls = charClass(text[i], bigWord);
  while (i > 0 && charClass(text[i - 1], bigWord) === cls) i--;
  return i;
}

function firstNonBlank(text: string, index: number): number {
  let i = lineStart(text, index);
  const end = lineEnd(text, index);
  while (i < end && /[ \t]/.test(text[i]!)) i++;
  return i;
}

function verticalMove(text: string, index: number, lines: number): number {
  let start = lineStart(text, index);
  const column = index - start;
  for (let step = 0; step < Math.abs(lines); step++) {
    if (lines > 0) {
      const end = lineEnd(text, start);
      if (end >= text.length) break;
      start = end + 1;
    } else {
      if (start === 0) break;
      start = lineStart(text, start - 1);
    }
  }
  return Math.min(start + column, Math.max(start, lineEnd(text, start) - 1));
}

function lineIndexStart(text: string, line: number): number {
  let start = 0;
  for (let current = 0; current < line; current++) {
    const end = lineEnd(text, start);
    if (end >= text.length) break;
    start = end + 1;
  }
  return start;
}

function findInLine(
  text: string,
  index: number,
  key: "f" | "F" | "t" | "T",
  char: string,
  count: number,
): number | null {
  const start = lineStart(text, index);
  const end = lineEnd(text, index);
  const forward = key === "f" || key === "t";
  let i = index;
  for (let found = 0; found < count; found++) {
    if (!forward && i === 0) return null;
    i = forward ? text.indexOf(char, i + 1) : text.lastIndexOf(char, i - 1);
    if (i === -1 || i < start || i >= end) return null;
  }
  if (key === "t") return i - 1;
  if (key === "T") return i + 1;
  return i;
}

const JUMP_LABELS = "asdfghjklqwertyuiopzxcvbnmASDFGHJKLQWERTYUIOPZXCVBNM";
const PENDING_JUMP = /^(?:[1-9]\d*)?(?:[dcy](?:[1-9]\d*)?)?s(.*)$/s;

export interface JumpMatch {
  readonly from: number;
  readonly to: number;
  readonly label: string | null;
}

/** What has been typed after `s`, or null when no jump is being typed. */
export function pendingJumpPattern(state: VimState): string | null {
  return PENDING_JUMP.exec(state.pending)?.[1] ?? null;
}

/** Where `pattern` starts; a pattern without capitals matches either case. */
function findPattern(text: string, pattern: string): number[] {
  const flags = pattern === pattern.toLowerCase() ? "gi" : "g";
  const literal = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(text.matchAll(new RegExp(literal, flags)), (match) => match.index);
}

/**
 * The matches of `s` + `pattern`, in text order. The nearest get a label that no match continues
 * with, so the next key is either a label or more of the pattern, never both.
 */
export function jumpMatches(text: string, cursor: number, pattern: string): JumpMatch[] {
  let labels = new Map<number, string>();
  let starts: number[] = [];
  for (let length = 1; length <= pattern.length; length++) {
    const typed = pattern.slice(0, length);
    const previous = labels;
    labels = new Map();
    starts = findPattern(text, typed);
    const nearest = starts.toSorted((a, b) => Math.abs(a - cursor) - Math.abs(b - cursor));
    const free = new Set(
      [...JUMP_LABELS].filter((label) => findPattern(text, typed + label).length === 0),
    );
    // A match keeps its label while more is typed, so the letter being read does not change.
    for (const start of nearest) {
      const label = previous.get(start);
      if (label !== undefined && free.delete(label)) labels.set(start, label);
    }
    for (const start of nearest) {
      if (labels.has(start)) continue;
      const [label] = free;
      if (label === undefined) break;
      free.delete(label);
      labels.set(start, label);
    }
  }
  return starts.map((from) => ({
    from,
    to: from + pattern.length,
    label: labels.get(from) ?? null,
  }));
}

/** Reads the keys after `s`: the last one is a label, Enter for the next match, or more pattern. */
function parseJump(text: string, cursor: number, typed: string): Motion | "incomplete" | null {
  if (typed === "") return "incomplete";
  const last = typed.at(-1)!;
  const matches = jumpMatches(text, cursor, typed.slice(0, -1));
  const target =
    last === "\n"
      ? (matches.find((match) => match.from > cursor) ?? matches[0])
      : matches.find((match) => match.label === last);
  if (target) return { to: target.from, kind: "inclusive" };
  return last !== "\n" && findPattern(text, typed).length > 0 ? "incomplete" : null;
}

/** Parses `[count]motion` from `keys`: "incomplete" when more keys may finish it. */
function parseMotion(
  text: string,
  cursor: number,
  keys: string,
  count: number,
): Motion | "incomplete" | null {
  const head = keys[0];
  if (head === undefined) return "incomplete";
  switch (head) {
    case "h":
      return { to: Math.max(lineStart(text, cursor), cursor - count), kind: "exclusive" };
    case "l":
    case " ":
      return { to: Math.min(lineEnd(text, cursor), cursor + count), kind: "exclusive" };
    case "j":
      return { to: verticalMove(text, cursor, count), kind: "linewise" };
    case "k":
      return { to: verticalMove(text, cursor, -count), kind: "linewise" };
    case "w":
    case "W": {
      let to = cursor;
      for (let step = 0; step < count; step++) to = wordForward(text, to, head === "W");
      return { to, kind: "exclusive" };
    }
    case "e":
    case "E": {
      let to = cursor;
      for (let step = 0; step < count; step++) to = wordEnd(text, to, head === "E");
      return { to, kind: "inclusive" };
    }
    case "b":
    case "B": {
      let to = cursor;
      for (let step = 0; step < count; step++) to = wordBackward(text, to, head === "B");
      return { to, kind: "exclusive" };
    }
    case "0":
      return { to: lineStart(text, cursor), kind: "exclusive" };
    case "^":
      return { to: firstNonBlank(text, cursor), kind: "exclusive" };
    case "$": {
      const target = verticalMove(text, cursor, count - 1);
      const start = lineStart(text, target);
      const end = lineEnd(text, target);
      // On an empty line there is no last character to include.
      if (start === end) return { to: start, kind: "exclusive" };
      return { to: end - 1, kind: "inclusive" };
    }
    case "G":
      return {
        to: firstNonBlank(text, lineIndexStart(text, count === 0 ? Infinity : count - 1)),
        kind: "linewise",
      };
    case "g":
      if (keys.length < 2) return "incomplete";
      if (keys[1] === "g") {
        return { to: firstNonBlank(text, lineIndexStart(text, count - 1)), kind: "linewise" };
      }
      return null;
    case "f":
    case "F":
    case "t":
    case "T": {
      if (keys.length < 2) return "incomplete";
      const to = findInLine(text, cursor, head, keys[1]!, count);
      if (to === null) return null;
      return { to, kind: head === "f" || head === "t" ? "inclusive" : "exclusive" };
    }
    case "s":
      return parseJump(text, cursor, keys.slice(1));
    default:
      return null;
  }
}

const PAIRS: Record<string, readonly [string, string]> = {
  "(": ["(", ")"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[", "]"],
  "]": ["[", "]"],
  "{": ["{", "}"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["<", ">"],
  ">": ["<", ">"],
};

/** `iw`, `aw`, `i"`, `a(` and the like: the range they select around the cursor. */
function parseTextObject(text: string, cursor: number, keys: string): Range | "incomplete" | null {
  const scope = keys[0];
  if (scope !== "i" && scope !== "a") return null;
  if (keys.length < 2) return "incomplete";
  const object = keys[1]!;
  const inner = scope === "i";
  if (object === "w" || object === "W") {
    const big = object === "W";
    const start = lineStart(text, cursor);
    const end = lineEnd(text, cursor);
    if (start === end) return null;
    const cls = charClass(text[cursor], big);
    let from = cursor;
    let to = cursor + 1;
    while (from > start && charClass(text[from - 1], big) === cls) from--;
    while (to < end && charClass(text[to], big) === cls) to++;
    if (!inner) {
      const trailing = to;
      while (to < end && charClass(text[to], big) === 0) to++;
      if (to === trailing) while (from > start && charClass(text[from - 1], big) === 0) from--;
    }
    return { from, to, linewise: false };
  }
  if (object === '"' || object === "'" || object === "`") {
    const start = lineStart(text, cursor);
    const end = lineEnd(text, cursor);
    const line = text.slice(start, end);
    const column = cursor - start;
    const quotes: number[] = [];
    for (let i = 0; i < line.length; i++) if (line[i] === object) quotes.push(i);
    for (let pair = 0; pair + 1 < quotes.length; pair += 2) {
      const open = quotes[pair]!;
      const close = quotes[pair + 1]!;
      if (column <= close && (column >= open || pair === 0)) {
        return inner
          ? { from: start + open + 1, to: start + close, linewise: false }
          : { from: start + open, to: start + close + 1, linewise: false };
      }
    }
    return null;
  }
  const pair = PAIRS[object];
  if (!pair) return null;
  const [openChar, closeChar] = pair;
  let depth = 0;
  let open = -1;
  for (let i = text[cursor] === closeChar ? cursor - 1 : cursor; i >= 0; i--) {
    if (text[i] === closeChar && i !== cursor) depth++;
    else if (text[i] === openChar) {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  if (open === -1) return null;
  depth = 0;
  let close = -1;
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === openChar) depth++;
    else if (text[i] === closeChar) {
      if (depth === 0) {
        close = i;
        break;
      }
      depth--;
    }
  }
  if (close === -1) return null;
  return inner
    ? { from: open + 1, to: close, linewise: false }
    : { from: open, to: close + 1, linewise: false };
}

function motionRange(cursor: number, motion: Motion, text: string): Range {
  const from = Math.min(cursor, motion.to);
  const to = Math.max(cursor, motion.to);
  if (motion.kind === "linewise") {
    return { from: lineStart(text, from), to: lineEnd(text, to), linewise: true };
  }
  return {
    from,
    to: motion.kind === "inclusive" ? Math.min(text.length, to + 1) : to,
    linewise: false,
  };
}

function lineRange(text: string, cursor: number, count: number): Range {
  const from = lineStart(text, cursor);
  let to = lineEnd(text, cursor);
  for (let line = 1; line < count && to < text.length; line++) to = lineEnd(text, to + 1);
  return { from, to, linewise: true };
}

function normal(cursor: number, text: string, extra?: Partial<VimResult>): VimResult {
  return {
    state: { mode: "normal", pending: "", visualAnchor: null, goalX: null },
    cursor: clampNormal(text, cursor),
    ...extra,
  };
}

function insertAt(cursor: number, extra?: Partial<VimResult>): VimResult {
  return { state: INITIAL_VIM_STATE, cursor, ...extra };
}

function withEdit(text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to);
}

/** Applies operator `op` to `range`; linewise deletes take the line break with them. */
function operate(op: string, range: Range, text: string): VimResult {
  const register: VimRegister = {
    text: text.slice(range.from, range.to),
    linewise: range.linewise,
  };
  if (op === "y") {
    return normal(range.from, text, { register });
  }
  if (op === "c") {
    if (range.linewise) {
      const indent = text.slice(range.from, firstNonBlank(text, range.from));
      return insertAt(range.from + indent.length, {
        edit: { from: range.from, to: range.to, insert: indent },
        register,
      });
    }
    return insertAt(range.from, { edit: { from: range.from, to: range.to, insert: "" }, register });
  }
  // d
  if (range.linewise) {
    let { from, to } = range;
    if (to < text.length) to += 1;
    else if (from > 0) from -= 1;
    const next = withEdit(text, from, to, "");
    const landing = from < next.length && from === range.from ? from : lineStart(next, from);
    return normal(firstNonBlank(next, landing), next, {
      edit: { from, to, insert: "" },
      register,
    });
  }
  const next = withEdit(text, range.from, range.to, "");
  return normal(range.from, next, {
    edit: { from: range.from, to: range.to, insert: "" },
    register,
  });
}

function paste(
  text: string,
  cursor: number,
  register: VimRegister,
  before: boolean,
  count: number,
) {
  const body = register.text.repeat(count);
  if (register.linewise) {
    if (before) {
      const at = lineStart(text, cursor);
      const insert = `${body}\n`;
      return normal(
        firstNonBlank(withEdit(text, at, at, insert), at),
        withEdit(text, at, at, insert),
        {
          edit: { from: at, to: at, insert },
        },
      );
    }
    const at = lineEnd(text, cursor);
    const insert = `\n${body}`;
    const next = withEdit(text, at, at, insert);
    return normal(firstNonBlank(next, at + 1), next, { edit: { from: at, to: at, insert } });
  }
  const lineEmpty = lineStart(text, cursor) === lineEnd(text, cursor);
  const at = before || lineEmpty ? cursor : Math.min(cursor + 1, lineEnd(text, cursor));
  const next = withEdit(text, at, at, body);
  return normal(at + body.length - 1, next, { edit: { from: at, to: at, insert: body } });
}

function splitCount(keys: string): { count: number | null; rest: string } {
  const match = /^([1-9][0-9]*)?(.*)$/s.exec(keys)!;
  return { count: match[1] ? Number(match[1]) : null, rest: match[2] ?? "" };
}

/** `[count]j` and `[count]k` as rows down, or null for any other keys. */
function rowsDown(rest: string, count: number): number | null {
  return rest === "j" ? count : rest === "k" ? -count : null;
}

/**
 * Runs one key in normal or visual mode. Returns `VIM_PASS` for keys vim leaves alone
 * (Enter, chords with Ctrl/Meta other than Ctrl+R, keys typed in insert mode). Without
 * `moveRows`, j and k move by whole lines, as they always do after an operator.
 */
export function handleVimKey(input: {
  readonly state: VimState;
  readonly key: string;
  readonly text: string;
  readonly cursor: number;
  readonly register: VimRegister | null;
  readonly moveRows?: MoveRows;
}): VimResult | typeof VIM_PASS {
  const { state, text, register, moveRows } = input;
  const jumpPattern = pendingJumpPattern(state);
  let key = input.key === "Backspace" ? "h" : input.key;
  const cursor = Math.max(0, Math.min(input.cursor, text.length));

  if (state.mode === "insert") {
    if (key !== "Escape") return VIM_PASS;
    // Leaving insert mode steps back onto the last typed character.
    const back = cursor > lineStart(text, cursor) ? cursor - 1 : cursor;
    return normal(back, text);
  }

  if (jumpPattern !== null) {
    if (input.key === "Shift" || input.key === "CapsLock") return VIM_PASS;
    if (input.key === "Enter") key = "\n";
    else if (input.key === "Backspace" && jumpPattern !== "") {
      return { state: { ...state, pending: state.pending.slice(0, -1) }, cursor };
    } else if (input.key.length !== 1) return { state: { ...state, pending: "" }, cursor };
  }

  if (key === "Escape") {
    if (state.pending === "" && state.mode === "normal") return VIM_PASS;
    return normal(cursor, text);
  }
  if (key === "<C-r>") {
    return { state: { ...state, pending: "" }, cursor, history: "redo" };
  }
  if (key.length !== 1) return VIM_PASS;

  const keys = state.pending + key;
  const pendingOnly = (): VimResult => ({ state: { ...state, pending: keys }, cursor });
  const cancel = (): VimResult => ({ state: { ...state, pending: "" }, cursor });

  if (state.mode === "visual")
    return visualKey(state, keys, text, cursor, register, moveRows, pendingOnly, cancel);

  const { count: firstCount, rest } = splitCount(keys);
  if (rest === "") return pendingOnly();
  const count = firstCount ?? 1;
  const head = rest[0]!;

  if (OPERATORS.has(head)) {
    const tail = rest.slice(1);
    const { count: secondCount, rest: target } = splitCount(tail);
    if (target === "") return pendingOnly();
    const total = count * (secondCount ?? 1);
    if (target === head) {
      return operate(head, lineRange(text, cursor, total), text);
    }
    const object = parseTextObject(text, cursor, target);
    if (object === "incomplete") return pendingOnly();
    if (object) return operate(head, object, text);
    // `cw` on a word changes to its end, as `ce` does.
    const motionKeys =
      head === "c" && (target === "w" || target === "W") && charClass(text[cursor], false) !== 0
        ? target === "w"
          ? "e"
          : "E"
        : target;
    const motion = parseMotion(
      text,
      cursor,
      motionKeys,
      motionKeys === "G" ? (secondCount ?? firstCount ?? 0) : total,
    );
    if (motion === "incomplete") return pendingOnly();
    if (!motion) return cancel();
    let range = motionRange(cursor, motion, text);
    // `dw` on a line's last word stops at the line break.
    if ((target === "w" || target === "W") && !range.linewise) {
      range = { ...range, to: Math.min(range.to, Math.max(lineEnd(text, cursor), range.from)) };
    }
    return operate(head, range, text);
  }

  const rows = rowsDown(rest, count);
  if (rows !== null && moveRows) {
    const moved = moveRows(cursor, rows, state.goalX);
    const result = normal(moved.cursor, text);
    return { ...result, state: { ...result.state, goalX: moved.goalX } };
  }

  const motion = parseMotion(text, cursor, rest, head === "G" ? (firstCount ?? 0) : count);
  if (motion === "incomplete") return pendingOnly();
  if (motion) return normal(motion.to, text);

  switch (head) {
    case "i":
      return insertAt(cursor);
    case "a":
      return insertAt(Math.min(cursor + 1, lineEnd(text, cursor)));
    case "I":
      return insertAt(firstNonBlank(text, cursor));
    case "A":
      return insertAt(lineEnd(text, cursor));
    case "o": {
      const at = lineEnd(text, cursor);
      return insertAt(at + 1, { edit: { from: at, to: at, insert: "\n" } });
    }
    case "O": {
      const at = lineStart(text, cursor);
      return insertAt(at, { edit: { from: at, to: at, insert: "\n" } });
    }
    case "x": {
      const end = lineEnd(text, cursor);
      if (cursor >= end) return cancel();
      return operate(
        "d",
        { from: cursor, to: Math.min(end, cursor + count), linewise: false },
        text,
      );
    }
    case "X": {
      const start = lineStart(text, cursor);
      if (cursor <= start) return cancel();
      return operate(
        "d",
        { from: Math.max(start, cursor - count), to: cursor, linewise: false },
        text,
      );
    }
    case "S":
      return operate("c", lineRange(text, cursor, count), text);
    case "D":
      return operate(
        "d",
        { from: cursor, to: lineEnd(text, verticalMove(text, cursor, count - 1)), linewise: false },
        text,
      );
    case "C":
      return operate(
        "c",
        { from: cursor, to: lineEnd(text, verticalMove(text, cursor, count - 1)), linewise: false },
        text,
      );
    case "Y":
      return operate("y", lineRange(text, cursor, count), text);
    case "p":
    case "P":
      if (!register) return cancel();
      return paste(text, cursor, register, head === "P", count);
    case "u":
      return { state: { ...state, pending: "" }, cursor, history: "undo" };
    case "r": {
      if (rest.length < 2) return pendingOnly();
      const end = lineEnd(text, cursor);
      if (cursor + count > end) return cancel();
      const replacement = rest[1]!.repeat(count);
      const next = withEdit(text, cursor, cursor + count, replacement);
      return normal(cursor + count - 1, next, {
        edit: { from: cursor, to: cursor + count, insert: replacement },
      });
    }
    case "J": {
      const end = lineEnd(text, cursor);
      if (end >= text.length) return cancel();
      let nextStart = end + 1;
      while (nextStart < text.length && /[ \t]/.test(text[nextStart]!)) nextStart++;
      const insert = text[nextStart] === "\n" || nextStart >= text.length ? "" : " ";
      return normal(end, withEdit(text, end, nextStart, insert), {
        edit: { from: end, to: nextStart, insert },
      });
    }
    case "~": {
      const end = Math.min(lineEnd(text, cursor), cursor + count);
      if (cursor >= end) return cancel();
      const original = text.slice(cursor, end);
      const swapped = [...original]
        .map((char) => (char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()))
        .join("");
      return normal(end, withEdit(text, cursor, end, swapped), {
        edit: { from: cursor, to: end, insert: swapped },
      });
    }
    case "v":
      return {
        state: {
          mode: "visual",
          pending: "",
          visualAnchor: clampNormal(text, cursor),
          goalX: null,
        },
        cursor: clampNormal(text, cursor),
      };
    case "g":
      return rest.length < 2 ? pendingOnly() : cancel();
    default:
      return cancel();
  }
}

function visualKey(
  state: VimState,
  keys: string,
  text: string,
  cursor: number,
  register: VimRegister | null,
  moveRows: MoveRows | undefined,
  pendingOnly: () => VimResult,
  cancel: () => VimResult,
): VimResult {
  const anchor = state.visualAnchor ?? cursor;
  const { count: firstCount, rest } = splitCount(keys);
  if (rest === "") return pendingOnly();
  const head = rest[0]!;
  const selection: Range = {
    from: Math.min(anchor, cursor),
    to: Math.min(text.length, Math.max(anchor, cursor) + 1),
    linewise: false,
  };
  switch (head) {
    case "d":
    case "x":
      return operate("d", selection, text);
    case "c":
      return operate("c", selection, text);
    case "y":
      return operate("y", selection, text);
    case "p":
    case "P": {
      if (!register) return cancel();
      const next = withEdit(text, selection.from, selection.to, register.text);
      return normal(selection.from + Math.max(0, register.text.length - 1), next, {
        edit: { from: selection.from, to: selection.to, insert: register.text },
        register: { text: text.slice(selection.from, selection.to), linewise: false },
      });
    }
    case "o":
      return {
        state: { ...state, pending: "", visualAnchor: cursor, goalX: null },
        cursor: anchor,
      };
    case "v":
      return normal(cursor, text);
    case "i":
    case "a": {
      const object = parseTextObject(text, cursor, rest);
      if (object === "incomplete") return pendingOnly();
      if (!object || object.to <= object.from) return cancel();
      return {
        state: { ...state, pending: "", visualAnchor: object.from, goalX: null },
        cursor: object.to - 1,
      };
    }
  }
  const rows = rowsDown(rest, firstCount ?? 1);
  if (rows !== null && moveRows) {
    const moved = moveRows(cursor, rows, state.goalX);
    return {
      state: { ...state, pending: "", goalX: moved.goalX },
      cursor: clampNormal(text, moved.cursor),
    };
  }
  const motion = parseMotion(
    text,
    cursor,
    rest,
    head === "G" ? (firstCount ?? 0) : (firstCount ?? 1),
  );
  if (motion === "incomplete") return pendingOnly();
  if (!motion) return cancel();
  return {
    state: { ...state, pending: "", goalX: null },
    cursor: clampNormal(text, motion.to),
  };
}
