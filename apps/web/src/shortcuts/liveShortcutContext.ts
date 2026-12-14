import { useSyncExternalStore } from "react";

import type { ShortcutMatchContext } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";

type ContextReader = () => Partial<ShortcutMatchContext>;

interface ContextSource {
  readonly view: Window;
  readonly read: ContextReader;
}

// Newest last: a later source's flags win.
const sources: ContextSource[] = [];

/**
 * Adds when-clause context only a mounted view knows (composerFocus, turnRunning, terminalOpen),
 * so the live shortcuts list can show what a key press would do right now.
 */
export function registerShortcutContextSource(view: Window, read: ContextReader): () => void {
  const source = { view, read };
  sources.push(source);
  return () => {
    const index = sources.lastIndexOf(source);
    if (index !== -1) sources.splice(index, 1);
  };
}

function readLiveShortcutContext(view: Window): Partial<ShortcutMatchContext> {
  const doc = view.document;
  const context: Partial<ShortcutMatchContext> = {
    terminalFocus: isTerminalFocused(doc),
    previewFocus: isPreviewFocused(doc),
    editableFocus: isEditableFocused(doc.activeElement),
    modelPickerOpen: isModelPickerOpen(doc),
  };
  for (const source of sources) {
    if (source.view !== view) continue;
    try {
      Object.assign(context, source.read());
    } catch {
      // A view tearing down can fail to read; its focus flags no longer matter.
    }
  }
  return context;
}

function contextKey(context: Partial<ShortcutMatchContext>): string {
  return Object.keys(context)
    .filter((key) => context[key])
    .toSorted()
    .join(",");
}

// Focus moves, typing (composer emptiness) and clicks change the context; the interval catches
// state no event announces, such as a turn finishing.
const REFRESH_EVENTS = ["focusin", "focusout", "keyup", "pointerup"] as const;
const REFRESH_INTERVAL_MS = 1000;

const snapshots = new WeakMap<
  Window,
  { readonly key: string; readonly context: Partial<ShortcutMatchContext> }
>();

function snapshot(view: Window): Partial<ShortcutMatchContext> {
  const context = readLiveShortcutContext(view);
  const key = contextKey(context);
  const previous = snapshots.get(view);
  if (previous?.key === key) return previous.context;
  snapshots.set(view, { key, context });
  return context;
}

/** The when-clause context of this view, kept current as focus and state change. */
export function useLiveShortcutContext(view: Window = window): Partial<ShortcutMatchContext> {
  return useSyncExternalStore(
    (onChange) => {
      for (const type of REFRESH_EVENTS) view.addEventListener(type, onChange, true);
      const interval = view.setInterval(onChange, REFRESH_INTERVAL_MS);
      return () => {
        for (const type of REFRESH_EVENTS) view.removeEventListener(type, onChange, true);
        view.clearInterval(interval);
      };
    },
    () => snapshot(view),
  );
}
