import { Kbd } from "@pexveth/shared-ui";

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "Everywhere",
    items: [
      ["Ctrl+K", "Search or run a command"],
      ["Ctrl+1 … Ctrl+9", "Go to Chat, Studio, API, Projects, Agents, Workflows, Knowledge, Extensions, Integrations"],
      ["Ctrl+0", "Go to Settings"],
      ["Ctrl+,", "Open Settings"],
      ["Esc", "Close a dialog or menu"],
    ],
  },
  {
    title: "Chat",
    items: [
      ["Enter", "Send the message"],
      ["Shift+Enter", "New line"],
      ["Ctrl+Enter", "Save an edited message and resend"],
      ["Esc", "Cancel editing; clear the chat search"],
    ],
  },
  {
    title: "Studio",
    items: [
      ["Ctrl+P", "Go to file"],
      ["Ctrl+S", "Save the file"],
      ["Ctrl+W", "Close the tab"],
      ["Ctrl+Shift+F", "Search in files"],
      ["Ctrl+`", "Show or hide the terminal"],
      ["Ctrl+F", "Find in the file"],
      ["F2", "Rename the selected file or folder"],
      ["Delete", "Move the selected file to the Recycle Bin"],
      ["Ctrl+Enter", "Commit (in Source control)"],
    ],
  },
];

/** Every keyboard shortcut the app actually handles. */
export function ShortcutsSettings() {
  return (
    <section>
      <h2 className="settings__title">Keyboard shortcuts</h2>
      <div className="shortcuts">
        {GROUPS.map((g) => (
          <div key={g.title} className="hub__panel shortcuts__group">
            <h3 className="settings__subtitle">{g.title}</h3>
            <dl className="shortcuts__list">
              {g.items.map(([keys, what]) => (
                <div key={keys + what} className="shortcuts__row">
                  <dt>{what}</dt>
                  <dd>{keys.includes("…") ? <span className="pv-kbd-text">{keys}</span> : <Kbd keys={keys} />}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
