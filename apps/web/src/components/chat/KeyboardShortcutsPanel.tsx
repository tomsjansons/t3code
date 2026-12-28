import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { formatShortcutKeyParts } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  buildKeybindingRows,
  commandLabel,
  filterKeybindingRows,
  groupKeybindingRows,
  type KeybindingRow,
} from "../settings/KeybindingsSettings.logic";
import { Input } from "../ui/input";
import { Kbd, KbdGroup } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Switch } from "../ui/switch";

/** Vim keys the composer understands, shown while vim mode is on. */
// Key names stay English; descriptions are translated.
const VIM_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["Esc / Ctrl+[", msg("Normal mode")],
  ["i a I A o O", msg("Insert before, after, line start, line end, below, above")],
  ["v", msg("Visual mode")],
  ["h j k l", msg("Left, down, up, right")],
  ["w b e  W B E", msg("Word forward, back, end")],
  ["0 ^ $", msg("Line start, first non-blank, line end")],
  ["gg G", msg("First line, last line")],
  ["f t F T", msg("Find character in line")],
  ["d c y", msg("Delete, change, yank + motion")],
  ["dd cc yy", msg("Whole line")],
  ['iw aw i" a( …', msg("Text objects")],
  ["x X s S D C Y", msg("Character and line shortcuts")],
  ["p P", msg("Paste after, before")],
  ["r J ~", msg("Replace, join lines, toggle case")],
  ["u Ctrl+R", msg("Undo, redo")],
  ["Enter", msg("Send, in any mode")],
];

function ShortcutKeys({ row }: { row: KeybindingRow }) {
  if (!row.binding) return null;
  const parts = formatShortcutKeyParts(row.binding.shortcut);
  return (
    <KbdGroup className="shrink-0">
      {parts.map((part, index) => (
        <Kbd key={index === parts.length - 1 ? "key" : part}>{part}</Kbd>
      ))}
    </KbdGroup>
  );
}

/** Every active keybinding, grouped and searchable, for learning the app without a mouse. */
export function KeyboardShortcutsPanel() {
  const gt = useGT();
  const m = useMessages();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const vimMode = useClientSettings((settings) => settings.composerVimMode);
  const [query, setQuery] = useState("");

  const rows = buildKeybindingRows(keybindings, navigator.platform, sendShortcut, m).filter(
    (row) => row.when !== "false",
  );
  const groups = groupKeybindingRows(filterKeybindingRows(rows, query, m));

  return (
    <div data-testid="keyboard-shortcuts-panel" className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border/60 p-1.5">
        <Input
          type="search"
          size="sm"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={gt`Search shortcuts`}
          aria-label={gt`Search shortcuts`}
          // The panel opens from the keyboard; typing should filter straight away.
          autoFocus
        />
        <label className="mt-1.5 flex items-center justify-between gap-3 px-1 text-xs">
          <T>Vim mode in the composer</T>
          <Switch
            checked={vimMode}
            onCheckedChange={(checked) =>
              void updateClientSettings({ composerVimMode: Boolean(checked) })
            }
            aria-label={gt`Vim mode`}
          />
        </label>
      </div>
      <ScrollArea scrollFade className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-2">
          {groups.map((group) => (
            <section key={group.id} aria-label={m(group.title)}>
              <h3 className="px-1 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                {m(group.title)}
              </h3>
              <ul className="m-0 flex list-none flex-col p-0">
                {group.rows.map((row) => (
                  <li
                    key={row.id}
                    className="flex items-center justify-between gap-3 rounded-(--control-radius) px-1 py-1 text-xs hover:bg-accent/50"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{commandLabel(row.command, m)}</span>
                      {row.when !== "true" ? (
                        <span className="truncate font-mono text-2xs text-muted-foreground">
                          {row.when}
                        </span>
                      ) : null}
                    </span>
                    <ShortcutKeys row={row} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {groups.length === 0 ? (
            <p className="px-1 py-4 text-center text-xs text-muted-foreground">
              <T>No shortcuts match.</T>
            </p>
          ) : null}
          {vimMode && query.trim() === "" ? (
            <section aria-label={gt`Vim`}>
              <h3 className="px-1 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                <T>Vim</T>
              </h3>
              <ul className="m-0 flex list-none flex-col p-0">
                {VIM_KEYS.map(([keys, description]) => (
                  <li
                    key={keys}
                    className="flex items-center justify-between gap-3 px-1 py-1 text-xs"
                  >
                    <span className="min-w-0 truncate">{m(description)}</span>
                    <Kbd className="shrink-0">{keys}</Kbd>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
