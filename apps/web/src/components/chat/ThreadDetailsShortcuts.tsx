import {
  type KeybindingCommand,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts/keybindings";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { activeKeybindingRules, formatShortcutKeyParts } from "~/keybindings";
import { useLiveShortcutContext } from "~/shortcuts/liveShortcutContext";
import { commandLabel, keybindingGroupFor } from "../settings/KeybindingsSettings.logic";
import { Kbd, KbdGroup } from "../ui/kbd";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// Nine numbered jumps read as one row each.
const JUMP_GROUPS: ReadonlyArray<{
  readonly commands: ReadonlyArray<KeybindingCommand>;
  readonly label: string | Msg;
}> = [
  { commands: THREAD_JUMP_KEYBINDING_COMMANDS, label: msg("Jump to thread") },
  { commands: MODEL_PICKER_JUMP_KEYBINDING_COMMANDS, label: msg("Pick model") },
];

// Most specific first: the focus that decides which keys apply.
const FOCUS_LABELS: ReadonlyArray<readonly [string, string | Msg]> = [
  ["modelPickerOpen", msg("Model picker")],
  ["terminalFocus", msg({ context: "keyboard focus: the terminal" })`Terminal`],
  ["previewFocus", msg({ context: "keyboard focus: the browser preview" })`Preview`],
  ["composerFocus", msg({ context: "keyboard focus: the prompt editor" })`Composer`],
  ["editableFocus", msg("Text field")],
];

interface ShortcutRow {
  readonly id: string;
  readonly label: string;
  readonly keys: ReadonlyArray<string>;
}

function rowsFor(
  rules: ReadonlyArray<ResolvedKeybindingRule>,
  resolve: MessageResolver,
): ReadonlyArray<{ readonly id: string; readonly title: string; readonly rows: ShortcutRow[] }> {
  const groups = new Map<string, { id: string; title: string; rows: ShortcutRow[] }>();
  const add = (command: KeybindingCommand, row: ShortcutRow) => {
    const group = keybindingGroupFor(command);
    const entry = groups.get(group.id) ?? { id: group.id, title: resolve(group.title), rows: [] };
    entry.rows.push(row);
    groups.set(group.id, entry);
  };
  const summarized = new Set<KeybindingCommand>();
  for (const jump of JUMP_GROUPS) {
    const first = rules.find((rule) => jump.commands.includes(rule.command));
    if (!first) continue;
    for (const command of jump.commands) summarized.add(command);
    const keys = formatShortcutKeyParts(first.shortcut);
    add(first.command, {
      id: `jump:${first.command}`,
      label: resolve(jump.label),
      keys: [...keys.slice(0, -1), "1–9"],
    });
  }
  for (const rule of rules) {
    if (summarized.has(rule.command)) continue;
    add(rule.command, {
      id: `${rule.command}:${formatShortcutKeyParts(rule.shortcut).join("+")}`,
      label: commandLabel(rule.command, resolve),
      keys: formatShortcutKeyParts(rule.shortcut),
    });
  }
  return [...groups.values()];
}

/** The keys that would do something right now, following focus as it moves. */
export function ThreadDetailsShortcuts({
  keybindings,
}: {
  readonly keybindings: ResolvedKeybindingsConfig;
}) {
  const gt = useGT();
  const m = useMessages();
  const context = useLiveShortcutContext();
  const groups = rowsFor(activeKeybindingRules(keybindings, { context }), m);
  const focus = FOCUS_LABELS.find(([flag]) => context[flag]);

  return (
    <ThreadDetailsSection
      headingId="thread-details-shortcuts-heading"
      title={gt`Shortcuts`}
      actions={
        focus ? (
          <span className="truncate text-2xs text-muted-foreground">{m(focus[1])}</span>
        ) : null
      }
    >
      <div
        data-thread-details-shortcut-list
        className="flex max-h-96 flex-col gap-2 overflow-y-auto px-2.5 text-xs"
      >
        {groups.map((group) => (
          <section key={group.id} aria-label={group.title}>
            <h4 className="pb-0.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
              {group.title}
            </h4>
            <ul className="m-0 flex list-none flex-col p-0">
              {group.rows.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 py-0.5">
                  <span className="min-w-0 truncate">{row.label}</span>
                  <KbdGroup className="shrink-0">
                    {row.keys.map((part, index) => (
                      <Kbd key={index === row.keys.length - 1 ? "key" : part}>{part}</Kbd>
                    ))}
                  </KbdGroup>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </ThreadDetailsSection>
  );
}
