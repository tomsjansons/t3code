import { splitListItemAt } from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import { Extension } from "@tiptap/core";
import { redo, undo } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import {
  handleVimKey,
  INITIAL_VIM_STATE,
  jumpMatches,
  type MoveRows,
  pendingJumpPattern,
  VIM_PASS,
  type VimRegister,
  type VimResult,
  type VimState,
} from "./composerVim.logic";

const composerVimPluginKey = new PluginKey<VimState>("composerVim");

/** The unnamed register, shared by every composer so yank in one pastes in another. */
let unnamedRegister: VimRegister | null = null;

interface TextModel {
  readonly text: string;
  /** Document position of each character, plus one past the end. */
  readonly positions: ReadonlyArray<number>;
}

/** The document as vim sees it: blocks joined by "\n", hard breaks as "\n", chips as U+FFFC. */
function textModel(doc: ProseMirrorNode): TextModel {
  let text = "";
  const positions: number[] = [];
  let lastBlockEnd: number | null = null;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (lastBlockEnd !== null) {
      text += "\n";
      positions.push(lastBlockEnd);
    }
    lastBlockEnd = pos + node.nodeSize - 1;
    node.forEach((child, offset) => {
      const childPos = pos + 1 + offset;
      if (child.isText) {
        const value = child.text ?? "";
        text += value;
        for (let index = 0; index < value.length; index++) positions.push(childPos + index);
      } else {
        text += child.type.name === "hardBreak" ? "\n" : "￼";
        positions.push(childPos);
      }
    });
    return false;
  });
  positions.push(lastBlockEnd ?? 1);
  return { text, positions };
}

function indexAt(model: TextModel, pos: number): number {
  let low = 0;
  let high = model.positions.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (model.positions[mid]! <= pos) low = mid;
    else high = mid - 1;
  }
  return low;
}

function posAt(model: TextModel, index: number): number {
  return model.positions[Math.max(0, Math.min(index, model.positions.length - 1))]!;
}

function applyEdit(tr: Transaction, model: TextModel, edit: NonNullable<VimResult["edit"]>) {
  const from = posAt(model, edit.from);
  tr.delete(from, posAt(model, edit.to));
  // Chips cannot be pasted back as text; their placeholder is dropped.
  const insert = edit.insert.replaceAll("￼", "");
  if (insert.length === 0) return;
  const $from = tr.doc.resolve(from);
  if ($from.parent.type.spec.code) {
    tr.insertText(insert, from);
    return;
  }
  const added = insert.endsWith("\n") && $from.parentOffset === 0 ? "before" : "after";
  let pos = from;
  insert.split("\n").forEach((line, index) => {
    if (index > 0) {
      if (splitListItemAt(tr, pos, added)) {
        pos += 4;
      } else {
        tr.split(pos);
        pos += 2;
      }
    }
    if (line.length > 0) {
      tr.insertText(line, pos);
      pos += line.length;
    }
  });
  // A line opened beside a heading is plain text, as Enter leaves it.
  if (insert === "\n" && $from.parent.type.name === "heading") {
    const opened = added === "before" ? from : pos;
    tr.setBlockType(opened, opened, tr.doc.type.schema.nodes.paragraph!);
  }
}

function selectionFor(doc: ProseMirrorNode, state: VimState, cursor: number) {
  const model = textModel(doc);
  if (state.mode === "visual" && state.visualAnchor !== null) {
    const anchor = state.visualAnchor;
    return anchor <= cursor
      ? TextSelection.create(doc, posAt(model, anchor), posAt(model, cursor + 1))
      : TextSelection.create(doc, posAt(model, anchor + 1), posAt(model, cursor));
  }
  return TextSelection.create(doc, posAt(model, cursor));
}

/** In visual mode the head is one past the last selected character when selecting forward. */
function cursorIndex({ selection }: EditorState, vimState: VimState, model: TextModel): number {
  const past = vimState.mode === "visual" && selection.head > selection.anchor;
  return indexAt(model, past ? selection.head - 1 : selection.head);
}

/** Walks the characters' boxes, since the browser has no lookup for a wrapped line's rows. */
function rowMover(view: EditorView, model: TextModel): MoveRows {
  const boxAt = (index: number) => view.coordsAtPos(posAt(model, index), 1);
  type Box = ReturnType<typeof boxAt>;
  const middle = (box: Box) => (box.top + box.bottom) / 2;
  return (cursor, rows, goalX) => {
    const step = Math.sign(rows);
    let row = boxAt(cursor);
    const goal = goalX ?? row.left;
    const sameRow = (box: Box) =>
      // Hidden text has no box.
      box.bottom === box.top || (step > 0 ? middle(box) <= row.bottom : middle(box) >= row.top);
    const inText = (index: number) => index >= 0 && index <= model.text.length;
    let index = cursor;
    for (let moved = 0; moved < Math.abs(rows); moved++) {
      let next = index;
      while (inText(next) && sameRow(boxAt(next))) next += step;
      if (!inText(next)) break;
      row = boxAt(next);
      index = next;
      let nearest = Infinity;
      for (; inText(next); next += step) {
        const box = boxAt(next);
        if (!sameRow(box)) break;
        const distance = Math.abs(box.left - goal);
        if (box.bottom > box.top && distance < nearest) {
          nearest = distance;
          index = next;
        }
      }
    }
    return { cursor: index, goalX: goal };
  };
}

function runVimKey(view: EditorView, key: string): boolean {
  const vimState = composerVimPluginKey.getState(view.state) ?? INITIAL_VIM_STATE;
  const model = textModel(view.state.doc);
  const result = handleVimKey({
    state: vimState,
    key,
    text: model.text,
    cursor: cursorIndex(view.state, vimState, model),
    register: unnamedRegister,
    moveRows: rowMover(view, model),
  });
  if (result === VIM_PASS) return false;
  if (result.register) unnamedRegister = result.register;

  if (result.history) {
    const command = result.history === "undo" ? undo : redo;
    command(view.state, view.dispatch);
    view.dispatch(view.state.tr.setMeta(composerVimPluginKey, result.state));
    return true;
  }

  const tr = view.state.tr;
  if (result.edit) applyEdit(tr, model, result.edit);
  tr.setSelection(selectionFor(tr.doc, result.state, result.cursor));
  tr.setMeta(composerVimPluginKey, result.state);
  view.dispatch(tr.scrollIntoView());
  return true;
}

function normalizeKey(event: KeyboardEvent): string | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.key === "r") return "<C-r>";
    // oxlint-disable-next-line t3code/no-untranslated-copy -- key name
    if (event.key === "[") return "Escape";
    return null;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  return event.key;
}

function cursorDecorations(state: EditorState, vimState: VimState): DecorationSet {
  if (vimState.mode !== "normal" || !state.selection.empty) return DecorationSet.empty;
  const model = textModel(state.doc);
  const index = indexAt(model, state.selection.head);
  const char = model.text[index];
  const pos = posAt(model, index);
  if (char === undefined || char === "\n" || char === "￼") {
    return DecorationSet.create(state.doc, [
      Decoration.widget(pos, () => {
        const block = document.createElement("span");
        block.className = "composer-vim-cursor composer-vim-cursor-empty";
        return block;
      }),
    ]);
  }
  return DecorationSet.create(state.doc, [
    Decoration.inline(pos, posAt(model, index + 1), { class: "composer-vim-cursor" }),
  ]);
}

/** The matches of a jump being typed, each with the letter that goes there. */
function jumpDecorations(state: EditorState, vimState: VimState, pattern: string): Decoration[] {
  const model = textModel(state.doc);
  const cursor = cursorIndex(state, vimState, model);
  return jumpMatches(model.text, cursor, pattern).flatMap(({ from, to, label }) => {
    const end = posAt(model, to - 1) + 1;
    const match = Decoration.inline(posAt(model, from), end, { class: "composer-vim-jump-match" });
    if (label === null) return [match];
    const tag = Decoration.widget(
      end,
      () => {
        const element = document.createElement("span");
        element.className = "composer-vim-jump-label";
        element.textContent = label;
        return element;
      },
      { side: -1, key: `jump-${label}` },
    );
    return [match, tag];
  });
}

export interface ComposerVimOptions {
  /** Read on every key, so turning vim mode off in settings takes effect at once. */
  isEnabled: () => boolean;
}

export const ComposerVimExtension = Extension.create<ComposerVimOptions>({
  name: "composerVim",
  addOptions() {
    return { isEnabled: () => false };
  },
  addProseMirrorPlugins() {
    const { isEnabled } = this.options;
    return [
      new Plugin<VimState>({
        key: composerVimPluginKey,
        state: {
          init: () => INITIAL_VIM_STATE,
          apply: (tr, value) => {
            const next = tr.getMeta(composerVimPluginKey) as VimState | undefined;
            if (next) return next;
            // Sending clears the composer; the next prompt starts in insert mode.
            if (tr.docChanged && value.mode !== "insert" && tr.doc.textContent.length === 0) {
              return INITIAL_VIM_STATE;
            }
            // A click or an outside edit ends an unfinished command.
            if (tr.docChanged || tr.selectionSet) return { ...value, pending: "", goalX: null };
            return value;
          },
        },
        props: {
          attributes: (state): Record<string, string> => {
            if (!isEnabled()) return {};
            const vimState = composerVimPluginKey.getState(state) ?? INITIAL_VIM_STATE;
            const jumping = pendingJumpPattern(vimState) !== null;
            return {
              "data-vim-mode": vimState.mode,
              ...(jumping ? { "data-vim-jump": "" } : {}),
            };
          },
          decorations: (state) => {
            if (!isEnabled()) return DecorationSet.empty;
            const vimState = composerVimPluginKey.getState(state) ?? INITIAL_VIM_STATE;
            const cursor = cursorDecorations(state, vimState);
            const pattern = pendingJumpPattern(vimState);
            if (!pattern) return cursor;
            return cursor.add(state.doc, jumpDecorations(state, vimState, pattern));
          },
          handleDOMEvents: {
            // Normal and visual mode own every printable key before the composer's own handling.
            keydown: (view, event) => {
              if (!isEnabled()) return false;
              const mode = composerVimPluginKey.getState(view.state)?.mode ?? "insert";
              if (mode === "insert") return false;
              const key = normalizeKey(event);
              if (key === null) return false;
              if (!runVimKey(view, key)) return false;
              event.preventDefault();
              return true;
            },
          },
          // The composer sends every mode's Escape here, after its own, which closes menus first.
          handleKeyDown: (view, event) => {
            if (!isEnabled()) return false;
            const key = normalizeKey(event);
            if (key !== "Escape") return false;
            if (!runVimKey(view, key)) return false;
            event.preventDefault();
            return true;
          },
        },
      }),
    ];
  },
});

/** The composer's vim mode, or null when vim mode is off. */
export function composerVimMode(state: EditorState, enabled: boolean): VimState["mode"] | null {
  if (!enabled) return null;
  return composerVimPluginKey.getState(state)?.mode ?? "insert";
}
