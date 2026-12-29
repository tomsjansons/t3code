import { describe, expect, it } from "vite-plus/test";

import {
  handleVimKey,
  INITIAL_VIM_STATE,
  type VimMode,
  type VimRegister,
  type VimState,
} from "./composerVim.logic";

/** Types `keys` one at a time into `text`, the way the composer feeds them. */
function type(text: string, cursor: number, keys: ReadonlyArray<string>, mode: VimMode = "normal") {
  let state: VimState = { ...INITIAL_VIM_STATE, mode };
  let register: VimRegister | null = null;
  for (const key of keys) {
    const result = handleVimKey({ state, key, text, cursor, register });
    if (result === null) return { text, cursor, mode: state.mode, passed: key };
    if (result.edit) {
      text = text.slice(0, result.edit.from) + result.edit.insert + text.slice(result.edit.to);
    }
    if (result.register) register = result.register;
    state = result.state;
    cursor = result.cursor;
  }
  return { text, cursor, mode: state.mode, register: register?.text };
}

const keys = (sequence: string) => [...sequence];

describe("handleVimKey", () => {
  it("leaves insert mode on Escape, stepping back onto the last character", () => {
    expect(type("hello", 5, ["Escape"], "insert")).toMatchObject({ cursor: 4, mode: "normal" });
  });

  it("passes keys it does not own to the composer", () => {
    expect(type("hi", 1, ["x"], "insert")).toMatchObject({ passed: "x", text: "hi" });
    expect(type("hi", 1, ["Enter"])).toMatchObject({ passed: "Enter" });
    // Escape in normal mode is left for the app, which stops a running turn.
    expect(type("hi", 1, ["Escape"])).toMatchObject({ passed: "Escape" });
  });

  it.each([
    ["w", "foo bar baz", 0, "w", 4],
    ["count w", "foo bar baz", 0, "2w", 8],
    ["e", "foo bar", 0, "e", 2],
    ["b", "foo bar", 5, "b", 4],
    ["$", "abc\nde", 0, "$", 2],
    ["0", "abc", 2, "0", 0],
    ["j keeps the column", "abc\nde", 2, "j", 5],
    ["k", "abc\nde", 5, "k", 1],
    ["G", "a\nb\nc", 0, "G", 4],
    ["gg", "a\nb\nc", 4, "gg", 0],
    ["f", "abcxdx", 0, "fx", 3],
    ["t", "abcxdx", 0, "tx", 2],
  ])("moves with %s", (_name, text, cursor, sequence, expected) => {
    expect(type(text, cursor, keys(sequence))).toMatchObject({ cursor: expected, mode: "normal" });
  });

  it.each([
    ["dw", "foo bar baz", 0, "dw", "bar baz", "normal"],
    ["dw stops at the line break", "foo bar\nbaz", 4, "dw", "foo \nbaz", "normal"],
    ["d2w", "a b c d", 0, "d2w", "c d", "normal"],
    ["cw changes to the word end", "foo bar", 0, "cw", " bar", "insert"],
    ["dd", "a\nb\nc", 2, "dd", "a\nc", "normal"],
    ["dd on the last line", "a\nb\nc", 4, "dd", "a\nb", "normal"],
    ["2dd", "a\nb\nc", 0, "2dd", "c", "normal"],
    ["dj", "a\nb\nc", 0, "dj", "c", "normal"],
    ["cc keeps the indent", "  foo\nbar", 3, "cc", "  \nbar", "insert"],
    ["D", "abc def", 2, "D", "ab", "normal"],
    ["d$ on an empty line keeps the line", "a\n\nb", 2, "d$", "a\n\nb", "normal"],
    ["3x", "abcdef", 1, "3x", "aef", "normal"],
    ["dt", "abcxd", 0, "dtx", "xd", "normal"],
    ["ciw", "foo bar baz", 5, "ciw", "foo  baz", "insert"],
    ["daw", "foo bar baz", 5, "daw", "foo baz", "normal"],
    ['ci"', 'say "hi there" ok', 7, 'ci"', 'say "" ok', "insert"],
    ["ci(", "f(a, b)", 3, "ci(", "f()", "insert"],
    ["o", "abc\nd", 1, "o", "abc\n\nd", "insert"],
    ["O", "abc", 1, "O", "\nabc", "insert"],
    ["r", "abc", 1, "rz", "azc", "normal"],
    ["J", "a\n  b", 0, "J", "a b", "normal"],
    ["~", "aB", 0, "~~", "Ab", "normal"],
    ["yyp", "a\nb", 0, "yyp", "a\na\nb", "normal"],
    ["xp swaps characters", "ab", 0, "xp", "ba", "normal"],
    ["visual delete across lines", "abc\ndef", 1, "vjd", "af", "normal"],
  ])("edits with %s", (_name, text, cursor, sequence, expected, mode) => {
    expect(type(text, cursor, keys(sequence))).toMatchObject({ text: expected, mode });
  });

  it("yanks a visual text object into the register", () => {
    expect(type("foo bar", 5, keys("viwy"))).toMatchObject({ register: "bar", text: "foo bar" });
  });

  it.each([
    ["labels the nearest match first", "vim is visual", 4, "svia", "vim is visual", 7, "normal"],
    // "s" would be next, but "vis" is in the text.
    [
      "skips letters that continue a match",
      "vim is visual",
      4,
      "svid",
      "vim is visual",
      0,
      "normal",
    ],
    ["keeps a label while more is typed", "xa xs xd xz", 0, "sxdh", "xa xs xd xz", 6, "normal"],
    ["gives up without a match", "one two", 4, "szx", "one wo", 4, "normal"],
    ["matches case once a capital is typed", "a A a", 0, "sAa", "a A a", 2, "normal"],
    ["goes to the next match on Enter", "a b a b", 3, "sb\n", "a b a b", 6, "normal"],
    ["works after an operator", "one two three", 0, "dsths", "hree", 0, "normal"],
    ["extends a visual selection", "one two six", 0, "vssad", "ix", 0, "normal"],
  ])("s %s", (_name, text, cursor, sequence, expected, at, mode) => {
    const typed = keys(sequence).map((key) => (key === "\n" ? "Enter" : key));
    expect(type(text, cursor, typed)).toMatchObject({ text: expected, cursor: at, mode });
  });

  it("asks the editor to undo and redo", () => {
    const state: VimState = { ...INITIAL_VIM_STATE, mode: "normal" };
    const base = { state, text: "a", cursor: 0, register: null };
    expect(handleVimKey({ ...base, key: "u" })).toMatchObject({ history: "undo" });
    expect(handleVimKey({ ...base, key: "<C-r>" })).toMatchObject({ history: "redo" });
  });
});
