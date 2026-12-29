# Keyboard focus

Navigate T3 Code's workspace, sidebar, and settings entirely from the keyboard on web and desktop. See [Keybindings](./keybindings.md) to customize shortcuts.

## Move between workspace areas

Press `F6` or `Shift+F6` to cycle between visible workspace areas—the Threads sidebar, conversation, composer, and open panels (or the section list and content pane in Settings). Each area remembers its last focused control, and hidden areas are skipped.

In a web browser, plain `F6` may focus the browser toolbar. Use `mod+F6` and `mod+Shift+F6` instead (`Cmd` on macOS, `Ctrl` elsewhere), or run **Focus Next / Previous Workspace Area** from the command palette.

## Press and scroll anything with hints

Press `mod+Shift+F` (`Cmd` on macOS, `Ctrl` elsewhere), or run **Show keyboard hints** from the command palette. A letter appears on everything you can press or hover, and a number on every area that scrolls.

- **Yellow letters** press that control, or put the cursor in that field.
- **Blue letters** hover, where buttons or a preview card only appear under the mouse. New letters then show on just what appeared. `Backspace` goes back to all hints. The hover ends when you press `Esc`, move the mouse, or carry on typing.
- **`Shift` with the last letter** right-clicks instead, which opens the control's context menu if it has one.
- **A number** starts scrolling that area. Each area scrolls on its own, and your cursor stays where it was. Press another number to switch areas.
- `J` / `K` (or the arrow keys) scroll a little, `D` / `U` half a page, `Space` / `Shift+Space` a page, `H` / `L` sideways, `G G` / `G` to the top or bottom. `F` shows the letters again.
- `J` / `K` while the letters show scroll the area you used last.
- `Esc` closes the hints. It never stops a running agent while they are open.

In a focused terminal on Linux and Windows, `Ctrl+Shift+F` searches the terminal instead; press `F6` to leave it first. Hints do not reach inside web pages in the browser panel.

## Browse threads and settings

- `Tab`: Moves through each thread row and its actions.
- `Up` / `Down`: Moves between threads (or Settings sections) without opening them.
- `Enter`: Opens the focused thread or toggles a group.
- `Right` / `Left`: Expands and collapses groups.
- `F2`: Renames the focused thread.
- `Shift+F10` (or Context Menu key): Opens the focused thread's menu (`Esc` closes it).

## Focus behavior

- Closing the command palette returns focus to the composer in chat (or the previous control elsewhere).
- While the command palette or model picker is open, number shortcuts select its entries instead of switching threads.
- If you resume typing in the composer while a terminal is starting, the composer keeps focus when the terminal finishes loading.
