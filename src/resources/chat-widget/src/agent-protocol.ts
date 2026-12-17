// The answers of Genie in agent mode, and what is sent back. No DOM in here: it
// is plain code that node runs in test/ (node --test test/). The server's side
// of the protocol, and the instructions the model gets, are in
// server/agent.go (agentSystemPrompt, agentActions): the list of actions has to
// be the same, and a Go test compares them.
//
// A step is one JSON object: {"say": "...", "actions": [...], "done": false}.
// What the model sends is untrusted text, so everything is checked here before
// the page acts on it, and what does not pass is dropped and reported back to
// the model in the results of the step.

export const ACTIONS = [
  "editor_write",
  "editor_insert",
  "editor_replace",
  "set_language",
  "run",
  "debug",
  "terminal_type",
  "terminal_interrupt",
  "terminal_reconnect",
  "terminal_new_tab",
  "terminal_select_tab",
  "terminal_close_tab",
  "bash",
  "files_list",
  "files_search",
  "files_read",
  "files_open",
  "files_new",
  "files_save",
  "files_rename",
  "files_cut",
  "files_copy",
  "files_paste",
  "files_move",
  "files_delete",
  "read_output",
  "preview_open",
  "preview_close",
  "preview_reload",
  "preview_state",
  "preview_read",
  "preview_console",
  "preview_network",
  "preview_inspect",
  "preview_find",
  "preview_wait",
  "preview_click",
  "preview_type",
  "preview_press",
  "preview_scroll",
  "preview_select",
  "preview_hover",
  "preview_drag",
  "preview_go",
  "preview_resize",
  "preview_eval",
  "preview_storage",
  "canvas_open",
  "canvas_board",
  "canvas_arrange",
  "canvas_read",
  "canvas_note",
  "store_suggest",
  "mcp_call",
  "need_tools",
  "finish",
] as const;
export type ActionType = (typeof ACTIONS)[number];

export const MAX_ACTIONS = 3; // a step does at most this many
// The groups of actions the agent's instructions come in (server/agent.go, agentActionGroup). The core (files_list, files_search,
// files_read, need_tools, finish) is always sent; a task is sent the others it needs, and a model asks for one with need_tools.
export const GROUPS = ["editor", "files", "terminal", "preview", "store", "connect"] as const;
export type Group = (typeof GROUPS)[number];
export const ACTION_GROUP: Record<string, Group> = {
  editor_write: "editor",
  editor_insert: "editor",
  editor_replace: "editor",
  set_language: "editor",
  files_open: "editor",
  files_save: "editor",
  run: "terminal",
  debug: "terminal",
  terminal_type: "terminal",
  terminal_interrupt: "terminal",
  terminal_reconnect: "terminal",
  terminal_new_tab: "terminal",
  terminal_select_tab: "terminal",
  terminal_close_tab: "terminal",
  bash: "terminal",
  read_output: "terminal",
  files_new: "files",
  files_rename: "files",
  files_cut: "files",
  files_copy: "files",
  files_paste: "files",
  files_move: "files",
  files_delete: "files",
  preview_open: "preview",
  preview_close: "preview",
  preview_reload: "preview",
  preview_state: "preview",
  preview_read: "preview",
  preview_console: "preview",
  preview_network: "preview",
  preview_inspect: "preview",
  preview_find: "preview",
  preview_wait: "preview",
  preview_click: "preview",
  preview_type: "preview",
  preview_press: "preview",
  preview_scroll: "preview",
  preview_select: "preview",
  preview_hover: "preview",
  preview_drag: "preview",
  preview_go: "preview",
  preview_resize: "preview",
  preview_eval: "preview",
  preview_storage: "preview",
  canvas_open: "preview",
  canvas_board: "preview",
  canvas_arrange: "preview",
  canvas_read: "preview",
  canvas_note: "preview",
  store_suggest: "store",
  mcp_call: "connect",
};

export const MAX_TEXT = 200000; // characters of code in one action
export const MAX_SAY = 600; // characters shown to the user for a step
export const MAX_OUTPUT = 4000; // characters of terminal output sent back
export const MAX_TERMINAL_TEXT = 500; // characters of the line Genie types in the terminal
export const MAX_COMMAND = 4000; // characters of a bash command
export const MAX_COMMAND_SECONDS = 120; // the longest a bash command may run
export const DEFAULT_COMMAND_SECONDS = 30;
export const MAX_TABS = 5; // terminal tabs the page allows (js/src/main.ts)
export const MAX_PATH = 400; // characters of a path in the Files panel, relative to the home directory
export const MAX_NAME = 100; // characters of one name in it

export interface Action {
  type: ActionType;
  text?: string; // editor_write, editor_insert; the line of terminal_type
  language?: string; // set_language, terminal_new_tab
  tab?: number; // terminal_select_tab and terminal_close_tab, 1 to MAX_TABS
  path?: string; // files_*: relative to the home directory, "" is the home directory itself
  to?: string; // files_move: the folder it goes into
  name?: string; // files_rename: the new name, one segment
  kind?: "file" | "folder"; // files_new
  timeoutSeconds?: number; // bash: 1 to MAX_COMMAND_SECONDS; the command itself is in "text"
  waitSeconds?: number; // read_output and terminal_type, 1 to 20
  port?: number; // preview_open: a port of the workspace, 1024 to 65535
  old?: string; // editor_replace: the exact text to replace (it has to be in the editor once); "text" is the new text
  startLine?: number; // editor_replace without "old": the first line to replace (1 based); files_read: the first line to read
  endLine?: number; // the last line (editor_replace: replaced; files_read: read)
  query?: string; // files_search: the text to look for (not a pattern)
  region?: boolean; // editor_write made by the page for editor_replace: the review says it is a part of the file
  // the preview_* actions that look at the page or act in it (the page is written as numbered parts: e1, e2, ...)
  ref?: string; // the part: "e12"
  key?: string; // preview_press: "Enter", "Escape", "Tab", "ArrowDown", "a", "ctrl+a"
  value?: string; // preview_select, preview_storage: the option, the value
  checked?: boolean; // preview_select: tick (true) or untick (false) a box
  more?: boolean; // preview_read: the next part of the page
  viewport?: boolean; // preview_read: only what is on screen
  enter?: boolean; // preview_type: press Enter after the text
  append?: boolean; // preview_type: add to what the field holds; editor_write: the text goes at the END of the editor (a long file sent in parts)
  gone?: boolean; // preview_wait: until the text or the part is gone
  area?: string; // preview_storage: "local", "session" or "cookie"
  op?: string; // preview_storage: "get", "set", "remove" or "clear"
  size?: string; // preview_resize: "fit", "phone", "tablet" or "laptop"
  groups?: string[]; // need_tools: the groups of actions the model asks for
  x?: number; // preview_click, preview_drag: where in the part, in pixels from its top left (the middle when left out)
  y?: number;
  dx?: number; // preview_drag: how far to drag, in pixels (right and down are plus)
  dy?: number;
  steps?: number; // preview_drag: how many moves on the way, 2 to 40
  selector?: string; // preview_find: a CSS selector
  left?: number; // preview_find: a point of the visible page, in pixels from its top left
  top?: number;
  boxes?: boolean; // preview_read: say where each part is and how big
  space?: "drawing"; // preview_click, preview_drag: x, y, dx and dy are in the canvas's own drawing coordinates, not screen pixels
  // mcp_call: a tool of a service the user connected (docs/lld/19 section 24)
  connection?: string; // "github"
  tool?: string; // "create_issue"
  args?: Record<string, unknown>; // the tool's arguments: a plain object
  level?: "read" | "write" | "irreversible"; // set by the page from the connection's own list, never taken from the model
  title?: string; // the connection's name for the user ("GitHub"), set by the page
  // the canvas_* actions (docs/lld/21-genie-canvas.md): boards on the canvas of the Preview pane
  board?: string; // canvas_board, canvas_note: the board's name, lower case letters, digits and hyphens
  html?: string; // canvas_board: the whole page of the board
  plan?: { board: string; title: string; w?: number; h?: number }[]; // canvas_open: the boards to come, shown as dashed frames
  boards?: { board: string; x?: number; y?: number; w?: number; h?: number }[]; // canvas_arrange
  pin?: string; // canvas_note: the id of a note to answer
  answer?: string; // canvas_note: what to say to that note
  w?: number; // canvas_board: the size
  h?: number;
  label?: string; // canvas_board: a few words for the list of versions
}

export const MAX_MCP_CALLS = 20; // calls to connections in one task (the server counts too)
export const MAX_MCP_ARGS = 16000; // characters of the arguments of one call

export const MAX_CANVAS_BOARDS = 24; // boards one task draws
export const MAX_PREVIEW_ACTIONS = 30; // the preview_* actions that look at or act in the page, in one task
export const MAX_EVAL = 2000; // characters of an expression run in the page
export const PREVIEW_SIZES = ["fit", "phone", "tablet", "laptop"];

export const MAX_QUERY = 200; // characters of a files_search query
export const MAX_READ_LINES = 400; // lines one files_read returns
export const MAX_MATCHES = 40; // lines one files_search returns

// ---- the plan of a task ----
export const MAX_PLAN = 8;
export const MAX_PLAN_ITEM = 100;

// The plan of an answer: a list of short lines; null when it has none that can be used.
export function parsePlan(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const items = v
    .filter((x) => typeof x === "string")
    .map((x) => (x as string).replace(/\s+/g, " ").trim().slice(0, MAX_PLAN_ITEM))
    .filter((x) => x !== "")
    .slice(0, MAX_PLAN);
  return items.length ? items : null;
}

// The numbers (1 based) of the plan items that are done, within the plan.
export function parsePlanDone(v: unknown, size: number): number[] {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  for (const x of v) {
    const n = typeof x === "number" ? Math.floor(x) : NaN;
    if (n >= 1 && n <= size && out.indexOf(n) < 0) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

const MAX_FIELD_TEXT = 2000; // characters of text typed into a field of the page

// Where in a part: "x" and "y", pixels from its top left; {} for the middle, null when they are not numbers.
export function cleanPoint(a: any): { x?: number; y?: number } | null {
  const one = (v: unknown) => (v === undefined ? undefined : typeof v === "number" && isFinite(v) && v >= 0 && v <= 5000 ? Math.round(v) : null);
  const x = one(a.x);
  const y = one(a.y);
  if (x === null || y === null) return null;
  if ((x === undefined) !== (y === undefined)) return null; // both or neither
  return x === undefined ? {} : { x, y };
}

// "drawing": the numbers are in the canvas's own coordinates; undefined for screen pixels; null when it is anything else.
export function cleanSpace(v: unknown): "drawing" | undefined | null {
  return v === undefined || v === "screen" ? undefined : v === "drawing" ? "drawing" : null;
}

// How far to drag: whole pixels, from -3000 to 3000; undefined is 0, null is not a number.
export function cleanDelta(v: unknown): number | null {
  if (v === undefined) return 0;
  return typeof v === "number" && isFinite(v) && Math.abs(v) <= 3000 ? Math.round(v) : null;
}

// "e12" is a part of the page as preview_read numbers them.
export function cleanRef(v: unknown): string | null {
  return typeof v === "string" && /^e[0-9]{1,5}$/.test(v.trim()) ? v.trim() : null;
}

export interface Step {
  say: string;
  actions: Action[];
  done: boolean;
  dropped: string[]; // what was left out, and why
  plan?: string[]; // the plan the model gave (usually in the first step, and again when it changes)
  planDone?: number[]; // the numbers (1 based) of the plan items it says are done
}

export type Status = "done" | "accepted" | "partly_accepted" | "rejected" | "denied" | "failed" | "skipped";

export interface StepResult {
  type: string;
  status: Status;
  detail?: string;
  output?: string;
  accepted?: number;
  rejected?: number;
}

// the kinds of action the user is asked about; reading and finishing need no
// permission (the code and the output are sent to Genie with every message).
// Switching the language is a kind of its own: it is not a change the user
// reviews, the page puts the language's starter code in the editor and starts
// the terminal again.
export type Scope = "editor" | "language" | "run" | "terminal" | "files" | "preview" | "previewact" | "shell" | "store" | "mcpread" | "mcpwrite" | "mcpdanger";

export function scopeOf(a: Action): Scope | null {
  switch (a.type) {
    // a new tab in another language changes the language, with what that does to the editor
    case "terminal_new_tab":
      return a.language ? "language" : "terminal";
    case "editor_write":
    case "editor_insert":
    case "editor_replace":
      return "editor";
    case "set_language":
      return "language";
    case "run":
    case "debug":
      return "run";
    // a command in its own shell: not the terminal of the page
    case "bash":
      return "shell";
    case "terminal_type":
    case "terminal_interrupt":
    case "terminal_reconnect":
    case "terminal_select_tab":
    case "terminal_close_tab":
      return "terminal";
    case "files_list":
    case "files_open":
    case "files_new":
    case "files_save":
    case "files_rename":
    case "files_cut":
    case "files_copy":
    case "files_paste":
    case "files_move":
    case "files_delete":
      return "files";
    // opening, closing and reloading the Preview change the page's layout only; preview_state reads and needs no permission
    case "preview_open":
    case "preview_close":
    case "preview_reload":
      return "preview";
    // looking at the page (preview_state, _read, _console, _network, _inspect, _wait) asks nothing: it changes nothing. Acting in it does.
    case "preview_click":
    case "preview_type":
    case "preview_press":
    case "preview_scroll":
    case "preview_select":
    case "preview_hover":
    case "preview_drag":
    case "preview_go":
    case "preview_resize":
    case "preview_eval":
      return "previewact";
    case "preview_storage":
      return a.op === "get" || a.op === undefined ? null : "previewact";
    // a board is a file of the workspace: writing one asks like writing in the editor; opening and reading the canvas ask nothing
    case "canvas_board":
    case "canvas_arrange":
    case "canvas_note":
      return "editor";
    // an app of the App Store is installed (when it is on the safe list) and switched on: the user is asked each time
    case "store_suggest":
      return "store";
    // a tool of a connection: what it can do decides the kind. A tool the page does not know is treated as a write.
    case "mcp_call":
      return a.level === "read" ? "mcpread" : a.level === "irreversible" ? "mcpdanger" : "mcpwrite";
    default:
      return null;
  }
}

// ---- paths in the Files panel --------------------------------------------------------
//
// Genie names a file or folder by its path relative to the home directory, as
// files_list shows it ("src/main.py"; "" is the home directory). What it sends is
// checked here: a path that leaves the home directory or hides something
// (an absolute path, "..", a backslash, a control character) is not a path.

// cleanPath returns the path in its plain form, or null if it is not one.
// allowEmpty: "" and "." mean the home directory.
export function cleanPath(raw: unknown, allowEmpty: boolean): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim();
  if (p === "" || p === "." || p === "./") return allowEmpty ? "" : null;
  if (p.startsWith("./")) p = p.slice(2);
  p = p.replace(/\/+$/, ""); // a folder may be written with its slash
  if (p === "" || p.length > MAX_PATH) return null;
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(p)) return null;
  if (p.startsWith("~")) return null; // a path from the shell's home, not this one
  const parts = p.split("/");
  for (const s of parts) {
    // a name with a dot in front is a hidden file or folder (.env, .gitignore, .genie): it may be named. The page lists
    // those only where the person shows hidden files, and a file action on one always asks first (hardBlockOf).
    if (s === "" || s === "." || s === ".." || s.length > MAX_NAME) return null;
  }
  // Genie's own chat store and the insides of .git are never named
  if (parts.includes(".git") || (parts[0] === ".genie" && (parts[1] === "chats" || parts[1] === "tabs.json" || parts[1] === "tabs.json.tmp"))) return null;
  return parts.join("/");
}

// cleanName: one name, no slash.
export function cleanName(raw: unknown): string | null {
  const n = cleanPath(raw, false);
  return n !== null && !n.includes("/") ? n : null;
}

// the parent folder of a path ("" for the home directory) and its last name
export function splitPath(p: string): { parent: string; name: string } {
  const at = p.lastIndexOf("/");
  return at < 0 ? { parent: "", name: p } : { parent: p.slice(0, at), name: p.slice(at + 1) };
}

// What the page says about a path in words: "the home folder" or the path.
export function where(p: string | undefined): string {
  return !p ? "the home folder" : p;
}

// What a file action changes for good, so that it is asked about every time,
// even when the Files panel was allowed for the session; "" for the others.
// bufferMode is what the panel holds from a cut or a copy.
export function filesAskReason(a: Action, bufferMode: "cut" | "copy" | null): string {
  switch (a.type) {
    case "files_delete":
      return "deletes it for good";
    case "files_rename":
      return "changes the name of something of yours";
    case "files_move":
      return "moves something of yours";
    case "files_paste":
      return bufferMode === "cut" ? "moves something of yours" : "";
    default:
      return "";
  }
}

// The words the page uses to ask for a permission, and what it says will
// happen. They must be true of what the action does.
export function scopeQuestion(scope: Scope): string {
  if (scope === "editor") return "Genie wants to change your editor";
  if (scope === "language") return "Genie wants to switch the language";
  if (scope === "terminal") return "Genie wants to use your terminal";
  if (scope === "files") return "Genie wants to use your files";
  if (scope === "preview") return "Genie wants to use the Preview";
  if (scope === "previewact") return "Genie wants to act in your Preview";
  if (scope === "store") return "Genie wants to install an app from the App Store";
  if (scope === "mcpread") return "Genie wants to read from a service you connected";
  if (scope === "mcpwrite") return "Genie wants to change something at a service you connected";
  if (scope === "mcpdanger") return "Genie wants to do something at a service that cannot be undone";
  if (scope === "shell") return "Genie wants to run a command in your workspace";
  return "Genie wants to run your code";
}

// openFile: the file that is open in the editor, if any. The page leaves the
// editor alone on a change of language then, and the card must not say otherwise.
export function scopeDetail(scope: Scope, a: Action, openFile: string = ""): string {
  if (scope === "mcpread" || scope === "mcpwrite" || scope === "mcpdanger") {
    const who = a.title || a.connection || "the service";
    const args = JSON.stringify(a.args || {}, null, 2);
    const shown = args.length > 600 ? args.slice(0, 600) + "\n..." : args;
    const what = scope === "mcpread" ? "It will read from " + who + " as you. Nothing is changed there." : scope === "mcpwrite" ? "It will write to " + who + " as you." : "It will do this at " + who + " as you, and it cannot be undone. It asks every time.";
    return what + " " + (a.tool || "") + " " + shown;
  }
  if (scope === "store") {
    const n = a.name || "an app";
    return "It will install " + n + " (a conda-forge package) on the server and enable it for your terminals, if it is on the safe list; an app that needs an admin is only offered to you in the store. It is installed once and shared: it does not change your files.";
  }
  if (scope === "editor") return "It will propose changes. You review each one before anything is applied.";
  if (scope === "language") {
    const lang = a.language || "another language";
    const editor = openFile
      ? "The editor keeps " + openFile + ", the file that is open."
      : "The editor then shows that language's starter code in place of what it holds now.";
    if (a.type === "terminal_new_tab") return "It will open a new terminal tab in " + lang + ". " + editor;
    return "It will switch to " + lang + ", and the terminal starts again. " + editor;
  }
  if (scope === "files") {
    switch (a.type) {
      case "files_list":
        return "It will look at the names of the files and folders in " + where(a.path) + ". The names are sent to the model.";
      case "files_open":
        return "It will save the file that is open, then show " + a.path + " in the editor in its place. Code in the editor that is not in a file is replaced.";
      case "files_new":
        return "It will create the " + (a.kind === "folder" ? "folder " : "file ") + a.path + ". A new file is empty and is not opened.";
      case "files_save":
        return "It will save what is in the editor to the file that is open.";
      case "files_rename":
        return "It will rename " + a.path + " to " + a.name + ".";
      case "files_cut":
        return "It will mark " + a.path + " to be moved. Nothing changes until it is pasted.";
      case "files_copy":
        return "It will mark " + a.path + " to be copied. Nothing changes until it is pasted.";
      case "files_paste":
        return "It will paste what was cut or copied into " + where(a.to) + ".";
      case "files_move":
        return "It will move " + a.path + " into " + where(a.to) + ".";
      default:
        return "It will delete " + a.path + " for good, and everything in it if it is a folder.";
    }
  }
  if (scope === "shell") {
    return "It runs once, in its own shell in your workspace folder, with no input and a limit of " + (a.timeoutSeconds || DEFAULT_COMMAND_SECONDS) + " seconds. Your terminal is not touched.";
  }
  if (scope === "previewact") {
    const what = a.name ? '"' + a.name + '" (' + (a.ref || "") + ")" : a.ref || "a part";
    const cut = (t: string | undefined, n: number) => (t && t.length > n ? t.slice(0, n) + "..." : t || "");
    switch (a.type) {
      case "preview_click":
        return "It will click " + what + " in the page your Preview shows, as if you had clicked it. The page may react: a button can send a form or change what your program keeps.";
      case "preview_type":
        return "It will type \"" + cut(a.text, 80) + "\" into " + what + (a.enter ? " and press Enter" : "") + " in your Preview page.";
      case "preview_press":
        return "It will press " + (a.key || "a key") + " in your Preview page.";
      case "preview_scroll":
        return "It will scroll your Preview page" + (a.ref ? " to " + what : a.to ? " " + a.to : "") + ".";
      case "preview_select":
        return a.checked !== undefined ? "It will " + (a.checked ? "tick " : "untick ") + what + " in your Preview page." : "It will choose \"" + cut(a.value, 60) + "\" in " + what + " in your Preview page.";
      case "preview_hover":
        return "It will move the pointer over " + what + " in your Preview page.";
      case "preview_drag":
        return "It will press on " + what + ", drag it " + a.dx + " across and " + a.dy + " down, and let go, in your Preview page.";
      case "preview_go":
        return a.to === "back" ? "It will go back one page in the Preview." : a.to === "forward" ? "It will go forward one page in the Preview." : a.port ? "It will show the program on port " + a.port + " in the Preview." : "It will show " + (a.path || "another page") + " in the Preview.";
      case "preview_resize":
        return "It will make the Preview page " + (a.size || "another size") + " wide. Your own choice of size is kept as it is set.";
      case "preview_eval":
        return "It will run this in your Preview page only, not in your editor page or on the site. It can read and change what the page holds.";
      default:
        return "It will " + (a.op === "remove" ? "remove " + (a.key || "a key") + " from" : a.op === "clear" ? "clear" : "change") + " the " + (a.area || "local") + " storage of your Preview page.";
    }
  }
  if (scope === "preview") {
    if (a.type === "preview_close") return "It will close the Preview pane. Nothing is stopped: a program that runs keeps running.";
    if (a.type === "preview_reload") return "It will reload the page that the Preview shows.";
    if (a.port) return "It will show the program that listens on port " + a.port + " in the Preview pane beside your editor.";
    if (a.path) return "It will show " + a.path + " in the Preview pane beside your editor.";
    return "It will open the Preview pane beside your editor.";
  }
  if (scope === "terminal") {
    if (a.type === "terminal_interrupt") return "It will press Ctrl+C in your terminal, which stops the program that is running there.";
    if (a.type === "terminal_reconnect") {
      return "It will restart your terminal in the same language. A program that is running in it is stopped. Your files and your editor stay as they are.";
    }
    if (a.type === "terminal_new_tab") return "It will open a new terminal tab, in the language that is chosen now. You can have up to " + MAX_TABS + " tabs.";
    if (a.type === "terminal_select_tab") return "It will switch to terminal tab " + (a.tab || "?") + ". Nothing is stopped.";
    if (a.type === "terminal_close_tab") {
      return "It will close terminal tab " + (a.tab || "?") + ". A program running in it is stopped. Your editor and your other tabs stay as they are. The first tab, the main terminal, is never closed.";
    }
    return "It will type this line in your terminal and press Enter. If a program is waiting for input, the program gets it.";
  }
  return "It will press " + (a.type === "debug" ? "Debug" : "Run") + " for the code in your editor.";
}

// ---- risky lines for the terminal --------------------------------------------------
//
// Genie's terminal is the REPL of the chosen language (a shell for Bash), in the
// user's own sandbox. A line that can delete or change things, install software,
// or build a command out of other text is "risky": it is always asked about, even
// when the user allowed the terminal for the session. The list is meant to be
// wider than needed: a wrong guess costs one click, a miss costs a file. It is a
// help for the person reading the prompt, not a lock; the sandbox is the lock.

const RISKS: [RegExp, string][] = [
  [/(^|[\s;&|(`])(sudo|doas|su|pkexec)(\s|$)/i, "runs as another user"],
  [/(^|[\s;&|(`])(rm|rmdir|unlink|shred|truncate|srm)(\s|$)/i, "deletes files"],
  [/\bfind\b[^\n]*(-delete|-exec|-execdir)\b/i, "deletes files or runs a command on many"],
  [/\bxargs\b/i, "runs a command on many things"],
  [/(^|[\s;&|(`])(mkfs[.\w]*|fdisk|parted|mount|umount|dd|wipefs)(\s|$)/i, "changes disks or file systems"],
  [/(^|[\s;&|(`])(mv|cp|ln)(\s|$)/i, "can overwrite files"],
  [/\bsed\b[^\n]*\s-[a-zA-Z]*i|\bperl\b[^\n]*\s-[a-zA-Z]*i/, "changes files in place"],
  [/(^|[\s;&|(`])tee(\s|$)/i, "writes a file"],
  // a redirect into a file: "> out.txt", ">> log", not "x > 0.5", "a >= b", "x => x.y", "-> int", "2>&1", "> /dev/null"
  [/(^|[^=\-<>&])>{1,2}\s*(?!\/dev\/null\b)(?=[\w.\/~-]*[A-Za-z])[\w.\/~-]*[.\/][\w.\/~-]+/, "writes a file"],
  [/(^|[\s;&|(`])(python3?|node|perl|ruby|php)\s+-[ce]\b/i, "runs text it is given"],
  [/(^|[\s;&|(`])(env|printenv)(\s|$)/i, "shows environment variables, which may hold secrets"],
  [/\bof=\s*\/dev\//i, "writes to a device"],
  [/>\s*\/dev\/(?!null\b|stdout\b|stderr\b)/i, "writes to a device"],
  [/\bchmod\s+(-\w*R|--recursive|[0-7]*7{2,3}\b)|\bchown\b|\bchgrp\b/i, "changes permissions or owners"],
  [/(^|[\s;&|(`])(shutdown|reboot|halt|poweroff|init|telinit|systemctl)(\s|$)/i, "stops or restarts the system"],
  [/(^|[\s;&|(`])(kill|killall|pkill)(\s|$)/i, "stops other programs"],
  [/:\s*\(\s*\)\s*\{/, "looks like a fork bomb"],
  [/(^|[\s;&|(`])(curl|wget|fetch|ftp|scp|sftp|rsync|nc|ncat|netcat|ssh|telnet)(\s|$)/i, "uses the network"],
  [/(^|[\s;&|(`])(pip3?|pipx|npm|npx|yarn|pnpm|apt|apt-get|aptitude|dpkg|yum|dnf|apk|brew|snap|gem|cpan|conda)\s+(install|add|remove|uninstall|update|upgrade|i)\b/i, "installs or removes software"],
  [/\b(go|cargo)\s+(get|install)\b/i, "installs software"],
  [/\bgit\s+(reset\s+--hard|clean|push|checkout\s+(--|\.)|restore|rebase|branch\s+-D|stash\s+(drop|clear)|rm)(\s|$)/i, "can lose changes in git"],
  [/\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|\|\s*(python3?|perl|ruby|node)\b/i, "runs text it is given"],
  [/(^|[\s;&|(`])(eval|exec|source|\.)\s/i, "runs text it builds"],
  [/\b(sh|bash|zsh|dash)\s+-c\b/i, "runs text it builds"],
  [/\$\(|`/, "builds a command out of other text"],
  [/base64\s+(-d|--decode)/i, "decodes something to run"],
  // /dev/null and the standard streams are not system files in this sense
  [/(^|[\s"'=<>])\/(etc|proc|sys|boot|root|usr|bin|sbin|lib|var|dev(?!\/(null|stdout|stderr|stdin)\b))\b/i, "touches system files"],
  [/~\/\.|\.\.\//, "reaches outside the workspace"],
  [/\b(drop\s+(table|database|schema|index|view)|delete\s+from|truncate\s+table|alter\s+table)\b/i, "deletes or changes data"],
  [/\bos\s*\.\s*(remove|unlink|rmdir|removedirs|rename|replace|system|popen|kill|exec\w*|spawn\w*|chmod|chown)\b/i, "deletes files or runs other programs"],
  [/\b(shutil|subprocess|pathlib)\b|\bpty\.spawn\b|__import__|\b(eval|exec|compile)\s*\(/i, "deletes files or runs other programs"],
  [/\bopen\s*\([^)]*,\s*['"][^'"]*[wax+][^'"]*['"]/i, "writes a file"],
  [/\b(fs|File|FileUtils|Files|Path)\s*\.\s*(rm|rmdir|unlink|delete|remove|rename|write|append|copy|move|mv|cp)\w*/i, "deletes or writes files"],
  [/\b(child_process|exec[Ss]ync|spawn[Ss]ync|Runtime\.getRuntime|ProcessBuilder|os\/exec|exec\.Command|system\s*\(|popen\s*\()/, "runs other programs"],
  [/\b(ioutil|os)\.(Remove\w*|WriteFile|Create|Rename|Chmod|Chown)\b/, "deletes or writes files"],
];

// The words a shell command starts with. A line that starts like one, typed in the REPL of a language (Python, Go, Node ...),
// is a syntax error or something else than was meant: the model meant a shell. A line of the language itself that starts
// with such a word ("ls = [1, 2]", "cat.speak()", "git(5)") is not one: after the word comes a space and then an option,
// a path, an address or a plain word, never "=", "(", "." or an operator; "pwd" and "ls" alone count.
const SHELL_WORDS =
  "curl|wget|ls|cd|cat|git|mkdir|rmdir|rm|mv|cp|touch|chmod|chown|grep|egrep|sudo|pip3?|apt(?:-get)?|npm|npx|yarn|ps|kill|pkill|tar|unzip|zip|head|tail|wc|which|whoami|echo|pwd|find|sed|awk|sort|diff|make|python3?";
const SHELL_LINE = new RegExp("^(" + SHELL_WORDS + ")(?:\\s+(?:-|[\\w./~$\\\"'@:*]).*|\\s*)$");
const SHELL_TOOLS = /^(go\s+(run|build|test|mod|get|install|fmt|vet|version)\b|node\s+\S+\.(m|c)?js\b|java\s+(-jar\s|\S+\.java\b)|javac\s+\S+|gcc\s+-?\S+|g\+\+\s+-?\S+)/;
const SHELL_BARE = /^(ls|pwd|whoami|ps|make)$/;

// the shell word a line starts with, "" when it does not look like a shell command
export function shellWordOf(line: string): string {
  const t = String(line || "").trim();
  const tool = SHELL_TOOLS.exec(t);
  if (tool) return tool[1].split(/\s/)[0];
  const m = SHELL_LINE.exec(t);
  if (!m) return "";
  // the word alone is a command only for a few; "go" or "node" alone is the language's own (a name in Python)
  if (t === m[1] && !SHELL_BARE.test(t)) return "";
  // "go run x.go" and "node x.js" are shell lines; "go = 5" has no match above (the "=" is not a start)
  return m[1];
}

// The terminals that are shells: a shell line is typed there without question.
export const SHELL_REPLS = ["bash", "sh", "zsh", "dash"];

// riskOf says why a line is risky, or "" when nothing in it is. It looks at the
// whole line, so a danger after a semicolon or in a pipe is found too.
export function riskOf(text: string): string {
  const why: string[] = [];
  for (const [pattern, reason] of RISKS) {
    if (pattern.test(text) && !why.includes(reason)) why.push(reason);
    if (why.length === 3) break;
  }
  return why.join("; ");
}

// What a terminal shows when it has been told to take a line: the program in it
// is over. Only the last lines count, not a word in the middle of the output.
export function endedAtTail(terminalText: string): boolean {
  const lines = String(terminalText || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return PROGRAM_ENDED.test(lines.slice(-2).join("\n"));
}

// The part of the terminal's text that is new since `before`: the screen may
// have scrolled, so it looks for the end of what was there, and falls back to
// the end of the text.
export function newOutput(before: string, after: string, max: number = MAX_OUTPUT): string {
  let out = after;
  if (after.startsWith(before)) {
    out = after.slice(before.length);
  } else {
    const anchor = before.slice(-120);
    const at = anchor.trim() === "" ? -1 : after.lastIndexOf(anchor);
    if (at >= 0) out = after.slice(at + anchor.length);
  }
  out = out.replace(/^\n+/, "");
  return out.length > max ? "..." + out.slice(-max) : out;
}

// Where the run that a task started is. Every Run closes the terminal and opens
// a new one for the program, so the old terminal's text says nothing about it:
// the run has started when the terminal is another object than at Run (or, where
// the page cannot tell, when a moment has passed), and it is over when the new
// terminal says so.
export type RunPhase = "none" | "starting" | "running" | "ended";

export function runPhase(o: { ran: boolean; term: unknown; runTerm: unknown; sinceRunMs: number; startMs: number; text: string }): RunPhase {
  if (!o.ran) return "none";
  const started = o.term !== null && o.term !== undefined ? o.term !== o.runTerm : o.sinceRunMs > o.startMs;
  if (!started) return "starting";
  return programEnded(o.text) ? "ended" : "running";
}

// What the terminal prints when a program that Run started is over: it exited,
// it was killed (the memory limit), or the connection went.
const PROGRAM_ENDED = /\[Program Exited\]|\[Program stopped:|connection closed/;

export function programEnded(terminalText: string): boolean {
  return PROGRAM_ENDED.test(String(terminalText || ""));
}

// The languages that run in a console inside the page (an iframe), not in a
// terminal of the server: Genie can neither run them nor read their output.
export const PAGE_ONLY_LANGUAGES = ["javascript"];

// extractJSON finds the JSON object in a model's answer: the whole text, or
// the text of a fenced block, or the first {...} that is balanced. Models that
// were told to send only JSON still sometimes wrap it.
export function extractJSON(text: string): unknown | null {
  const t = String(text || "").trim();
  if (!t) return null;
  const attempts: string[] = [t];
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) attempts.push(fence[1].trim());
  const start = t.indexOf("{");
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < t.length; i++) {
      const c = t[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          attempts.push(t.slice(start, i + 1));
          break;
        }
      }
    }
  }
  // The slips a model makes most: a comma before a closing bracket, a comment, and
  // curly quotes round a name. Mended only when the text as it is cannot be read.
  const mend = (a: string) =>
    a
      .replace(/^\uFEFF/, "")
      .replace(/(^|[^:"\\])\/\/[^\n"]*$/gm, "$1")
      .replace(/,\s*([}\]])/g, "$1");
  const tryParse = (a: string): unknown | null => {
    try {
      const v = JSON.parse(a);
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch (e) {
      return null;
    }
  };
  for (const a of attempts) {
    const v = tryParse(a);
    if (v) return v;
  }
  for (const a of attempts) {
    const m = mend(a);
    if (m !== a) {
      const v = tryParse(m);
      if (v) return v;
    }
  }
  return null;
}

function positiveInt(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10000000 ? v : null;
}

function clampSeconds(v: unknown, fallback: number = 5): number {
  const n = typeof v === "number" && isFinite(v) ? Math.round(v) : fallback;
  return Math.min(20, Math.max(1, n));
}

// parseStep checks the answer of a step.
export function parseStep(content: string): { ok: true; step: Step } | { ok: false; error: string } {
  const v = extractJSON(content) as Record<string, unknown> | null;
  if (!v) return { ok: false, error: "the answer was not a JSON object" };
  const dropped: string[] = [];
  const say = typeof v.say === "string" ? v.say.trim().slice(0, MAX_SAY) : "";
  let done = v.done === true;
  let finish = false;
  let overflow = false;
  const actions: Action[] = [];
  const raw = Array.isArray(v.actions) ? v.actions : v.actions === undefined ? [] : null;
  if (raw === null) dropped.push("actions has to be a list");
  (raw || []).forEach((item, i) => {
    const a = item as Record<string, unknown> | null;
    // finish is not something to carry out: it does not count towards the
    // limit and it comes last. It is not honoured after an action that was
    // left out for the limit, which the model expected to happen first.
    if (a && typeof a === "object" && a.type === "finish") {
      if (overflow) dropped.push(`action ${i + 1} left out: at most ${MAX_ACTIONS} actions in a step`);
      else finish = true;
      return;
    }
    if (actions.length >= MAX_ACTIONS) {
      overflow = true;
      dropped.push(`action ${i + 1} left out: at most ${MAX_ACTIONS} actions in a step`);
      return;
    }
    if (!a || typeof a !== "object" || typeof a.type !== "string") {
      dropped.push(`action ${i + 1} left out: it has no type`);
      return;
    }
    if (!(ACTIONS as readonly string[]).includes(a.type)) {
      dropped.push(`action ${i + 1} left out: "${a.type.slice(0, 40)}" is not an action`);
      return;
    }
    const type = a.type as ActionType;
    switch (type) {
      case "editor_write":
      case "editor_insert":
        if (typeof a.text !== "string" || (type === "editor_write" && a.text === "")) {
          dropped.push(`${type} left out: it needs "text"`);
        } else if (a.text.length > MAX_TEXT) {
          dropped.push(`${type} left out: the text is longer than ${MAX_TEXT} characters`);
        } else if (type === "editor_write" && a.append === true) {
          actions.push({ type, text: a.text, append: true });
        } else {
          actions.push({ type, text: a.text });
        }
        break;
      case "editor_replace": {
        // the exact old text and the new, or the lines to replace and the new text
        const next = typeof a.new === "string" ? a.new : typeof a.text === "string" ? a.text : null;
        const old = typeof a.old === "string" ? a.old : null;
        const from = positiveInt(a.start_line);
        const to = positiveInt(a.end_line === undefined ? a.start_line : a.end_line);
        if (next === null) {
          dropped.push(`editor_replace left out: it needs "new", the text that goes in`);
        } else if (next.length > MAX_TEXT || (old !== null && old.length > MAX_TEXT)) {
          dropped.push(`editor_replace left out: the text is longer than ${MAX_TEXT} characters`);
        } else if (old !== null && old !== "") {
          actions.push({ type, old, text: next });
        } else if (from !== null && to !== null && to >= from) {
          actions.push({ type, startLine: from, endLine: to, text: next });
        } else {
          dropped.push(`editor_replace left out: it needs "old" (the exact text to replace) or "start_line" and "end_line"`);
        }
        break;
      }
      case "files_search": {
        const q = typeof a.query === "string" ? a.query.trim() : "";
        const where = cleanPath(a.path === undefined ? "" : a.path, true);
        if (q === "" || q.length > MAX_QUERY || /[\u0000-\u001f]/.test(q)) {
          dropped.push(`files_search left out: "query" has to be the text to look for, one line of at most ${MAX_QUERY} characters`);
        } else if (where === null) {
          dropped.push(`files_search left out: "path" has to be a folder relative to the home directory, or left out for all of it`);
        } else {
          actions.push({ type, query: q, path: where });
        }
        break;
      }
      case "files_read": {
        const p = cleanPath(a.path, false);
        const from = a.start_line === undefined ? 1 : positiveInt(a.start_line);
        const to = a.end_line === undefined ? null : positiveInt(a.end_line);
        if (p === null) {
          dropped.push(`files_read left out: "path" has to be a file relative to the home directory (like "src/main.py")`);
        } else if (from === null || (a.end_line !== undefined && (to === null || to < from))) {
          dropped.push(`files_read left out: "start_line" and "end_line" have to be line numbers, the last not before the first`);
        } else {
          actions.push({ type, path: p, startLine: from, endLine: to === null ? from + MAX_READ_LINES - 1 : Math.min(to, from + MAX_READ_LINES - 1) });
        }
        break;
      }
      case "set_language":
        if (typeof a.language !== "string" || !a.language.trim() || a.language.length > 40) {
          dropped.push("set_language left out: it needs a language name");
        } else {
          actions.push({ type, language: a.language.trim() });
        }
        break;
      case "terminal_type": {
        // one line of plain text: what the user is shown is all there is
        const line = typeof a.text === "string" ? a.text.replace(/[\r\n]+$/, "") : null;
        if (line === null || line.trim() === "") {
          dropped.push('terminal_type left out: it needs "text"');
        } else if (/[\u0000-\u001f\u007f-\u009f]/.test(line)) {
          dropped.push("terminal_type left out: the text has to be one line of plain text (no new lines, tabs or control characters)");
        } else if (line.length > MAX_TERMINAL_TEXT) {
          dropped.push(`terminal_type left out: the line is longer than ${MAX_TERMINAL_TEXT} characters`);
        } else {
          actions.push({ type, text: line, waitSeconds: clampSeconds(a.wait_seconds, 3) });
        }
        break;
      }
      case "bash": {
        // a command: plain text, may span lines (a here-document, a pipeline), no other control characters
        const cmd = typeof a.command === "string" ? a.command.replace(/[\r\n]+$/, "") : null;
        if (cmd === null || cmd.trim() === "") {
          dropped.push('bash left out: it needs "command"');
        } else if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(cmd)) {
          dropped.push("bash left out: the command has to be plain text (no control characters)");
        } else if (cmd.length > MAX_COMMAND) {
          dropped.push(`bash left out: the command is longer than ${MAX_COMMAND} characters`);
        } else {
          const t = typeof a.timeout_seconds === "number" && isFinite(a.timeout_seconds) ? Math.round(a.timeout_seconds) : DEFAULT_COMMAND_SECONDS;
          actions.push({ type, text: cmd, timeoutSeconds: Math.min(MAX_COMMAND_SECONDS, Math.max(1, t)) });
        }
        break;
      }
      case "terminal_new_tab":
        if (a.language !== undefined && (typeof a.language !== "string" || a.language.length > 40)) {
          dropped.push("terminal_new_tab left out: language has to be a language name");
        } else {
          const lang = typeof a.language === "string" ? a.language.trim() : "";
          actions.push(lang ? { type, language: lang } : { type });
        }
        break;
      case "terminal_select_tab":
      case "terminal_close_tab": {
        const n = typeof a.tab === "number" && Number.isInteger(a.tab) ? a.tab : NaN;
        if (!(n >= 1 && n <= MAX_TABS)) dropped.push(`${type} left out: "tab" has to be a number from 1 to ${MAX_TABS}`);
        else actions.push({ type, tab: n });
        break;
      }
      case "files_list": {
        const p = cleanPath(a.path === undefined ? "" : a.path, true);
        if (p === null) dropped.push(`files_list left out: "path" has to be a folder relative to the home directory (like "src"), or left out for the home directory`);
        else actions.push({ type, path: p });
        break;
      }
      case "files_open":
      case "files_cut":
      case "files_copy":
      case "files_delete": {
        const p = cleanPath(a.path, false);
        if (p === null) dropped.push(`${type} left out: "path" has to be a path relative to the home directory, as files_list shows it (no leading slash, no "..")`);
        else actions.push({ type, path: p });
        break;
      }
      case "files_new": {
        const p = cleanPath(a.path, false);
        const kind = a.kind === undefined || a.kind === "file" ? "file" : a.kind === "folder" ? "folder" : null;
        if (p === null) dropped.push(`files_new left out: "path" has to be the new path relative to the home directory (like "src/util.py")`);
        else if (kind === null) dropped.push(`files_new left out: "kind" is "file" or "folder"`);
        else actions.push({ type, path: p, kind });
        break;
      }
      case "files_save":
        actions.push({ type });
        break;
      case "preview_close":
      case "preview_reload":
      case "preview_state":
      case "preview_console":
      case "preview_network":
        actions.push({ type });
        break;
      case "preview_read":
        actions.push({ type, more: a.more === true, viewport: a.viewport === true, boxes: a.boxes === true });
        break;
      case "preview_find": {
        const sel = typeof a.selector === "string" && a.selector.trim() !== "" && a.selector.length <= 300 ? a.selector.trim() : undefined;
        const text = typeof a.query === "string" && a.query.trim() !== "" && a.query.length <= 200 ? a.query.trim() : undefined;
        const num = (v: unknown) => (v === undefined ? undefined : typeof v === "number" && isFinite(v) && v >= 0 && v <= 20000 ? Math.round(v) : null);
        const left = num(a.left);
        const top = num(a.top);
        if (left === null || top === null || (left === undefined) !== (top === undefined)) dropped.push('preview_find left out: "left" and "top" are pixels from the top left of the visible page, both or neither');
        else if (sel === undefined && text === undefined && left === undefined) dropped.push('preview_find left out: give a "selector" (CSS), a "query" (text on the page), or "left" and "top"');
        else actions.push({ type, ...(sel ? { selector: sel } : {}), ...(text ? { query: text } : {}), ...(left !== undefined ? { left, top } : {}) });
        break;
      }
      case "preview_click":
      case "preview_hover":
      case "preview_inspect": {
        const ref = cleanRef(a.ref);
        const pt = type === "preview_click" ? cleanPoint(a) : {};
        const space = cleanSpace(a.space);
        if (space === null) dropped.push(`${type} left out: "space" is "drawing" (a canvas's own coordinates) or left out for screen pixels`);
        else if (ref === null) dropped.push(`${type} left out: "ref" has to be a part of the page as preview_read shows it, like "e12"`);
        else if (pt === null) dropped.push('preview_click left out: "x" and "y" are pixels from the top left of the part, numbers from 0 to 5000');
        else actions.push({ type, ref, ...pt, ...(space ? { space } : {}) });
        break;
      }
      case "preview_drag": {
        const ref = cleanRef(a.ref);
        const pt = cleanPoint(a);
        const dx = cleanDelta(a.dx);
        const dy = cleanDelta(a.dy);
        const steps = a.steps === undefined ? undefined : typeof a.steps === "number" && a.steps >= 2 && a.steps <= 40 ? Math.round(a.steps) : null;
        const space = cleanSpace(a.space);
        if (space === null) dropped.push('preview_drag left out: "space" is "drawing" (a canvas\'s own coordinates) or left out for screen pixels');
        else if (ref === null) dropped.push('preview_drag left out: "ref" has to be a part of the page as preview_read shows it (a canvas has one), like "e12"');
        else if (pt === null) dropped.push('preview_drag left out: "x" and "y" are pixels from the top left of the part, numbers from 0 to 5000');
        else if (dx === null || dy === null || (!dx && !dy)) dropped.push('preview_drag left out: "dx" and "dy" are how far to drag in pixels (right and down are plus), numbers from -3000 to 3000, not both 0');
        else if (steps === null) dropped.push('preview_drag left out: "steps" is a whole number from 2 to 40');
        else actions.push({ type, ref, ...pt, dx, dy, ...(steps ? { steps } : {}), ...(space ? { space } : {}) });
        break;
      }
      case "preview_type": {
        const ref = cleanRef(a.ref);
        const text = typeof a.text === "string" ? a.text : null;
        if (ref === null) dropped.push('preview_type left out: "ref" has to be a field of the page as preview_read shows it, like "e3"');
        else if (text === null || text.length > MAX_FIELD_TEXT) dropped.push('preview_type left out: it needs "text" (a short text)');
        else actions.push({ type, ref, text, enter: a.enter === true, append: a.append === true });
        break;
      }
      case "preview_press": {
        const key = typeof a.key === "string" ? a.key.trim() : "";
        const ref = a.ref === undefined ? undefined : cleanRef(a.ref);
        if (!/^((ctrl|control|shift|alt|meta|cmd)\+)*[A-Za-z0-9 ]{1,12}$/.test(key) && !/^((ctrl|shift|alt|meta|cmd)\+)*[^\s]$/.test(key)) dropped.push('preview_press left out: "key" is a key name like Enter, Escape, Tab, ArrowDown, a letter, or ctrl+a');
        else if (ref === null) dropped.push('preview_press left out: "ref" has to be a part like "e5", or left out');
        else actions.push(ref === undefined ? { type, key } : { type, key, ref });
        break;
      }
      case "preview_scroll": {
        const ref = a.ref === undefined ? undefined : cleanRef(a.ref);
        const to = typeof a.to === "string" ? a.to.trim().toLowerCase() : undefined;
        if (ref === null) dropped.push('preview_scroll left out: "ref" has to be a part like "e5", or leave it out and give "to"');
        else if (ref === undefined && to !== undefined && ["up", "down", "top", "bottom"].indexOf(to) < 0) dropped.push('preview_scroll left out: "to" is up, down, top or bottom');
        else actions.push(ref !== undefined ? { type, ref } : { type, to: to || "down" });
        break;
      }
      case "preview_select": {
        const ref = cleanRef(a.ref);
        const value = typeof a.value === "string" ? a.value : undefined;
        const checked = typeof a.checked === "boolean" ? a.checked : undefined;
        if (ref === null) dropped.push('preview_select left out: "ref" has to be a list or a box of the page, like "e4"');
        else if (value === undefined && checked === undefined) dropped.push('preview_select left out: give "value" (the option) for a list, or "checked": true or false for a box');
        else actions.push({ type, ref, ...(value !== undefined ? { value } : {}), ...(checked !== undefined ? { checked } : {}) });
        break;
      }
      case "preview_go": {
        const to = typeof a.to === "string" ? a.to.trim().toLowerCase() : undefined;
        const port = a.port === undefined ? undefined : typeof a.port === "number" && Number.isInteger(a.port) && a.port >= 1024 && a.port <= 65535 ? a.port : null;
        const p = a.path === undefined ? undefined : cleanPath(a.path, false);
        if (to !== undefined && to !== "back" && to !== "forward") dropped.push('preview_go left out: "to" is back or forward');
        else if (port === null || p === null) dropped.push('preview_go left out: "path" has to be a file relative to the home directory and "port" a whole number from 1024 to 65535');
        else if (to === undefined && port === undefined && p === undefined) dropped.push('preview_go left out: give "to" (back or forward), a "path" or a "port"');
        else actions.push(to !== undefined ? { type, to } : port !== undefined ? { type, port } : { type, path: p as string });
        break;
      }
      case "preview_wait": {
        const text = typeof a.text === "string" && a.text !== "" ? a.text.slice(0, 200) : undefined;
        const ref = a.ref === undefined ? undefined : cleanRef(a.ref);
        if (ref === null) dropped.push('preview_wait left out: "ref" has to be a part like "e5"');
        else actions.push({ type, ...(text !== undefined ? { text } : {}), ...(ref !== undefined ? { ref } : {}), gone: a.gone === true, waitSeconds: clampSeconds(a.wait_seconds, 5) });
        break;
      }
      case "preview_resize": {
        const size = typeof a.size === "string" ? a.size.trim().toLowerCase() : "";
        if (PREVIEW_SIZES.indexOf(size) < 0) dropped.push('preview_resize left out: "size" is fit, phone, tablet or laptop');
        else actions.push({ type, size });
        break;
      }
      case "preview_eval": {
        const code = typeof a.text === "string" ? a.text.trim() : "";
        if (code === "") dropped.push('preview_eval left out: it needs "text", the expression to run in the page');
        else if (code.length > MAX_EVAL) dropped.push(`preview_eval left out: the expression is longer than ${MAX_EVAL} characters`);
        else actions.push({ type, text: code });
        break;
      }
      case "preview_storage": {
        const op = typeof a.op === "string" ? a.op.trim().toLowerCase() : "get";
        const area = typeof a.area === "string" ? a.area.trim().toLowerCase() : "local";
        const key = typeof a.key === "string" ? a.key.slice(0, 200) : undefined;
        const value = typeof a.value === "string" ? a.value.slice(0, 4000) : undefined;
        if (["get", "set", "remove", "clear"].indexOf(op) < 0 || ["local", "session", "cookie"].indexOf(area) < 0) dropped.push('preview_storage left out: "op" is get, set, remove or clear, and "area" is local, session or cookie');
        else if ((op === "set" || op === "remove") && !key) dropped.push(`preview_storage left out: "${op}" needs "key"`);
        else if (area === "cookie" && op === "clear") dropped.push("preview_storage left out: cookies are removed one by one with op remove and a key");
        else actions.push({ type, op, area, ...(key ? { name: key } : {}), ...(value !== undefined ? { value } : {}) });
        break;
      }
      case "need_tools": {
        const asked = (Array.isArray(a.groups) ? a.groups : typeof a.groups === "string" ? [a.groups] : []).filter((g: unknown) => typeof g === "string" && (GROUPS as readonly string[]).includes(g)) as string[];
        if (asked.length === 0) dropped.push('need_tools left out: "groups" is a list of: ' + GROUPS.join(", "));
        else actions.push({ type, groups: asked.filter((g, i) => asked.indexOf(g) === i) });
        break;
      }
      case "mcp_call": {
        const conn = typeof a.connection === "string" ? a.connection.trim().toLowerCase() : "";
        const tool = typeof a.tool === "string" ? a.tool.trim() : "";
        const args = a.args === undefined ? {} : a.args;
        const plain = typeof args === "object" && args !== null && !Array.isArray(args);
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(conn)) dropped.push('mcp_call left out: "connection" is the name of a connection from the task note, for example github');
        else if (!/^[A-Za-z0-9_.-]{1,80}$/.test(tool)) dropped.push('mcp_call left out: "tool" is the name of one of the connection\'s tools, as the task note lists it');
        else if (!plain || JSON.stringify(args).length > MAX_MCP_ARGS) dropped.push('mcp_call left out: "args" is an object of at most ' + MAX_MCP_ARGS + " characters");
        else actions.push({ type, connection: conn, tool, args: args as Record<string, unknown> });
        break;
      }
      case "store_suggest": {
        const n = typeof a.name === "string" ? a.name.trim().toLowerCase() : "";
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(n)) dropped.push('store_suggest left out: "name" has to be a conda-forge package name, for example flask');
        else actions.push({ type, name: n });
        break;
      }
      case "preview_open": {
        const port = a.port === undefined ? undefined : typeof a.port === "number" && Number.isInteger(a.port) && a.port >= 1024 && a.port <= 65535 ? a.port : null;
        const p = a.path === undefined ? undefined : cleanPath(a.path, false);
        if (port === null) dropped.push('preview_open left out: "port" has to be a whole number from 1024 to 65535');
        else if (p === null) dropped.push('preview_open left out: "path" has to be a file relative to the home directory, as files_list shows it');
        else if (port !== undefined && p !== undefined) dropped.push('preview_open left out: give a "port" or a "path", not both');
        else actions.push(port !== undefined ? { type, port } : p !== undefined ? { type, path: p } : { type });
        break;
      }
      case "canvas_open": {
        const n = a.name === undefined ? undefined : typeof a.name === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(a.name.trim().toLowerCase()) ? a.name.trim().toLowerCase() : null;
        const plan = Array.isArray(a.plan) ? a.plan.filter((x: any) => x && typeof x === "object" && typeof (x.board || x.title) === "string").slice(0, MAX_CANVAS_BOARDS).map((x: any) => ({ board: String(x.board || x.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "board", title: String(x.title || x.board).slice(0, 60), w: typeof x.w === "number" ? x.w : undefined, h: typeof x.h === "number" ? x.h : undefined })) : undefined;
        if (n === null) dropped.push('canvas_open left out: "name" is lower case letters, digits and hyphens, such as login-flow');
        else actions.push({ type, ...(n ? { name: n } : {}), ...(plan && plan.length ? { plan } : {}) });
        break;
      }
      case "canvas_board": {
        const b = typeof a.board === "string" ? a.board.trim().toLowerCase() : "";
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(b)) dropped.push('canvas_board left out: "board" is a name of lower case letters, digits and hyphens, such as dashboard');
        else if (typeof a.html !== "string" || !a.html.trim()) dropped.push('canvas_board left out: "html" is the whole page of the board');
        else if (a.html.length > MAX_TEXT) dropped.push(`canvas_board left out: the page is longer than ${MAX_TEXT} characters`);
        else {
          const act: Action = { type, board: b, html: a.html };
          if (typeof a.title === "string" && a.title.trim()) act.title = a.title.trim().slice(0, 60);
          if (typeof a.label === "string" && a.label.trim()) act.label = a.label.trim().slice(0, 100);
          ["x", "y", "w", "h"].forEach((k) => { if (typeof a[k] === "number" && isFinite(a[k] as number)) (act as any)[k] = a[k]; });
          actions.push(act);
        }
        break;
      }
      case "canvas_arrange": {
        const list = Array.isArray(a.boards) ? a.boards.filter((x: any) => x && typeof x === "object" && typeof x.board === "string") : [];
        if (!list.length) dropped.push('canvas_arrange left out: "boards" is a list of {"board": "dashboard", "x": 0, "y": 0, "w": 880, "h": 640}');
        else actions.push({ type, boards: list.slice(0, MAX_CANVAS_BOARDS).map((x: any) => { const o: any = { board: String(x.board).toLowerCase() }; ["x", "y", "w", "h"].forEach((k) => { if (typeof x[k] === "number" && isFinite(x[k])) o[k] = x[k]; }); return o; }) });
        break;
      }
      case "canvas_read": {
        const b = typeof a.board === "string" ? a.board.trim().toLowerCase() : "";
        if (b && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(b)) dropped.push('canvas_read left out: "board" is the name of a board, or left out for the whole canvas');
        else actions.push(b ? { type, board: b } : { type });
        break;
      }
      case "canvas_note": {
        const b = typeof a.board === "string" ? a.board.trim().toLowerCase() : "";
        const text = typeof a.text === "string" ? a.text.trim().slice(0, 2000) : "";
        const pin = typeof a.pin === "string" ? a.pin.trim() : "";
        const answer = typeof a.answer === "string" ? a.answer.trim().slice(0, 500) : "";
        if (pin && !/^[a-z0-9]{4,16}$/.test(pin)) dropped.push('canvas_note left out: "pin" is the id of a note, as canvas_read lists it');
        else if (pin && !(answer || text)) dropped.push('canvas_note left out: "answer" is what you say to the note');
        else if (!pin && (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(b) || !text)) dropped.push('canvas_note left out: give a "board" and the note\'s "text", or the "pin" to answer and your "answer"');
        else actions.push(pin ? { type, board: b || undefined, pin, answer: answer || text } : { type, board: b, text, ...(typeof a.x === "number" ? { x: a.x } : {}), ...(typeof a.y === "number" ? { y: a.y } : {}) });
        break;
      }
      case "files_rename": {
        const p = cleanPath(a.path, false);
        const n = cleanName(a.name);
        if (p === null) dropped.push(`files_rename left out: "path" has to be a path relative to the home directory`);
        else if (n === null) dropped.push(`files_rename left out: "name" has to be one new name, without a slash`);
        else actions.push({ type, path: p, name: n });
        break;
      }
      case "files_paste": {
        const to = cleanPath(a.to === undefined ? "" : a.to, true);
        if (to === null) dropped.push(`files_paste left out: "to" has to be a folder relative to the home directory, or left out for the home directory`);
        else actions.push({ type, to });
        break;
      }
      case "files_move": {
        const p = cleanPath(a.path, false);
        const to = cleanPath(a.to === undefined ? "" : a.to, true);
        if (p === null) dropped.push(`files_move left out: "path" has to be a path relative to the home directory`);
        else if (to === null) dropped.push(`files_move left out: "to" has to be a folder relative to the home directory, or left out for the home directory`);
        else actions.push({ type, path: p, to });
        break;
      }
      case "read_output":
        actions.push({ type, waitSeconds: clampSeconds(a.wait_seconds) });
        break;
      default:
        actions.push({ type });
    }
  });
  if (finish) {
    done = true;
    actions.push({ type: "finish" });
  }
  // A step that asks for nothing has nothing to report back: the task is over
  // (Genie said what it had to say, or asked the user something). Going on
  // would only use up steps on more words.
  if (actions.length === 0 && dropped.length === 0) done = true;
  const plan = parsePlan(v.plan);
  const step: Step = { say, actions, done, dropped };
  if (plan) step.plan = plan;
  const planDone = parsePlanDone(v.plan_done, plan ? plan.length : MAX_PLAN);
  if (planDone.length) step.planDone = planDone;
  return { ok: true, step };
}

// a short line for the step list, for an action
export function describe(a: Action): string {
  switch (a.type) {
    case "editor_write":
      return a.append ? "Adding the next part to the editor" : "Writing in the editor";
    case "editor_insert":
      return "Inserting code in the editor";
    case "editor_replace":
      return a.startLine ? "Replacing lines " + a.startLine + (a.endLine && a.endLine !== a.startLine ? " to " + a.endLine : "") + " in the editor" : "Replacing text in the editor";
    case "files_search":
      return "Searching " + (a.path ? a.path : "the files") + ' for "' + (a.query || "").slice(0, 60) + '"';
    case "files_read":
      return "Reading " + a.path + ", lines " + a.startLine + " to " + a.endLine;
    case "set_language":
      return `Switching the language to ${a.language}`;
    case "run":
      return "Pressing Run";
    case "debug":
      return "Pressing Debug";
    case "terminal_type":
      return "Typing in the terminal: " + (a.text || "");
    case "bash":
      return "bash: " + (a.text || "").split("\n")[0].slice(0, 120);
    case "terminal_interrupt":
      return "Pressing Ctrl+C in the terminal";
    case "terminal_reconnect":
      return "Restarting the terminal";
    case "terminal_new_tab":
      return a.language ? "Opening a new terminal tab in " + a.language : "Opening a new terminal tab";
    case "terminal_select_tab":
      return "Switching to terminal tab " + a.tab;
    case "terminal_close_tab":
      return "Closing terminal tab " + a.tab;
    case "files_list":
      return "Listing the files in " + where(a.path);
    case "files_open":
      return "Opening " + a.path + " in the editor";
    case "files_new":
      return "Creating the " + (a.kind === "folder" ? "folder " : "file ") + a.path;
    case "files_save":
      return "Saving the editor to the open file";
    case "files_rename":
      return "Renaming " + a.path + " to " + a.name;
    case "files_cut":
      return "Cutting " + a.path;
    case "files_copy":
      return "Copying " + a.path;
    case "files_paste":
      return "Pasting into " + where(a.to);
    case "files_move":
      return "Moving " + a.path + " into " + where(a.to);
    case "files_delete":
      return "Deleting " + a.path;
    case "store_suggest":
      return "Offering to install " + a.name + " from the App Store";
    case "mcp_call":
      return "Calling " + (a.connection || "a connection") + " " + (a.tool || "a tool");
    case "need_tools":
      return "Getting more actions: " + (a.groups || []).join(", ");
    case "canvas_open":
      return "Opening the canvas" + (a.name ? " " + a.name : "");
    case "canvas_board":
      return "Drawing the board " + (a.title || a.board);
    case "canvas_arrange":
      return "Arranging the boards";
    case "canvas_read":
      return a.board ? "Reading the board " + a.board : "Reading the canvas";
    case "canvas_note":
      return a.pin ? "Answering a note on the canvas" : "Adding a note on the board " + a.board;
    case "preview_open":
      return a.port ? "Opening the Preview on port " + a.port : a.path ? "Opening " + a.path + " in the Preview" : "Opening the Preview";
    case "preview_close":
      return "Closing the Preview";
    case "preview_reload":
      return "Reloading the Preview";
    case "preview_state":
      return "Looking at the Preview";
    case "preview_read":
      return a.more ? "Reading more of the Preview page" : "Reading the Preview page";
    case "preview_console":
      return "Reading the console of the Preview page";
    case "preview_network":
      return "Reading the calls of the Preview page";
    case "preview_inspect":
      return "Inspecting " + a.ref + " in the Preview page";
    case "preview_wait":
      return "Waiting in the Preview page" + (a.text ? " for " + JSON.stringify(a.text.slice(0, 40)) : "");
    case "preview_click":
      return "Clicking " + a.ref + " in the Preview page";
    case "preview_type":
      return "Typing in " + a.ref + " in the Preview page";
    case "preview_press":
      return "Pressing " + a.key + " in the Preview page";
    case "preview_scroll":
      return a.ref ? "Scrolling the Preview page to " + a.ref : "Scrolling the Preview page " + (a.to || "down");
    case "preview_select":
      return "Choosing in " + a.ref + " in the Preview page";
    case "preview_hover":
      return "Moving over " + a.ref + " in the Preview page";
    case "preview_find":
      return a.selector ? "Finding " + a.selector + " in the Preview page" : a.query ? "Finding \"" + a.query + "\" in the Preview page" : "Looking at a point of the Preview page";
    case "preview_drag":
      return "Dragging " + a.ref + " by " + a.dx + ", " + a.dy + " in the Preview page";
    case "preview_go":
      return a.to ? "Going " + a.to + " in the Preview" : a.port ? "Showing port " + a.port + " in the Preview" : "Showing " + a.path + " in the Preview";
    case "preview_resize":
      return "Making the Preview page " + a.size;
    case "preview_eval":
      return "Running an expression in the Preview page";
    case "preview_storage":
      return (a.op === "get" ? "Reading" : "Changing") + " the " + a.area + " storage of the Preview page";
    case "read_output":
      return "Reading the output";
    default:
      return "Finishing";
  }
}

// What to tell the model when its answer was cut off at the length limit: the
// JSON is not whole, so nothing of it can be used.
export const CUT_OFF =
  "the answer was cut off because it was too long, so nothing of it was used: send ONE file in this step, about 150 lines at a time (a guide: the file itself can be longer). A longer file goes in parts: the first part with editor_write now, and each next part in a later step with editor_write and \"append\":true, which adds it at the end";

// results is the next message to the model: what happened to each action, and
// what the dropped ones were.
export function resultsMessage(results: StepResult[], dropped: string[]): string {
  const body = results.map((r) => {
    const o: StepResult = { type: r.type, status: r.status };
    if (r.detail) o.detail = r.detail;
    if (r.accepted !== undefined) o.accepted = r.accepted;
    if (r.rejected !== undefined) o.rejected = r.rejected;
    if (r.output !== undefined) o.output = r.output.length > MAX_OUTPUT ? "..." + r.output.slice(-MAX_OUTPUT) : r.output;
    return o;
  });
  const msg: { step_results: StepResult[]; not_done?: string[] } = { step_results: body };
  if (dropped.length) msg.not_done = dropped;
  return JSON.stringify(msg);
}

// A language of the picker, by the name the model gave: the visible name or the
// value, in any case. options are the picker's {value, text}.
export function findLanguage(options: { value: string; text: string }[], name: string): string | null {
  const n = name.trim().toLowerCase();
  for (const o of options) {
    if (o.value.toLowerCase() === n || o.text.trim().toLowerCase() === n) return o.value;
  }
  for (const o of options) {
    if (o.text.trim().toLowerCase().startsWith(n) && n.length >= 2) return o.value;
  }
  return null;
}

// ===== What the user has allowed, and the limits that nothing lifts (agent permissions) =====
// What the user has allowed Genie's agent for the rest of the session, and the limits that nothing lifts. No DOM in here: node
// runs it in test/ (node --test test/). Designed in the "Genie agent: remember my answers for the session" canvas.
//
// Three levels:
//  1. Ask each time (the default): a card for each kind of action, as before.
//  2. Everyday things for this session: one kind ("Allow for this session") or all of them ("Allow everything for this
//     session"). The editor's changes are then applied without a review (and can be undone).
//  3. Riskier things, chosen one kind at a time and for a while (30 minutes, or until the page closes): risky terminal lines,
//     deleting (to the Trash), renaming and moving, closing a terminal tab. Never lifted, whatever is allowed: hidden files,
//     anything outside the workspace, sudo, commands that wipe the home folder or the system, changes to the permissions
//     themselves. Those are still asked about.
// Everything is kept in the page only: not saved, not sent, not shared with a collaborator; a reload starts again.

export const EVERYDAY_SCOPES: Scope[] = ["editor", "language", "run", "terminal", "files", "preview", "previewact", "shell", "mcpread", "mcpwrite"];

export const SCOPE_LABELS: Record<Scope, string> = {
  editor: "Editor changes",
  language: "Language switches",
  run: "Run and Debug",
  terminal: "Terminal (safe lines)",
  files: "Files (open, create, save)",
  preview: "Preview (open, reload, close)",
  previewact: "Preview (click, type, run code in the page)",
  shell: "Run commands (safe ones)",
  store: "App Store (install an app)",
  mcpread: "Connections (read)",
  mcpwrite: "Connections (write)",
  mcpdanger: "Connections (cannot be undone: asked every time)",
};

export type RiskKind = "terminal" | "delete" | "move" | "tab";
export const RISK_KINDS: RiskKind[] = ["terminal", "delete", "move", "tab"];
export const RISK_LABELS: Record<RiskKind, { label: string; hint: string }> = {
  terminal: { label: "Risky terminal lines", hint: "for example rm, mv, chmod, git reset, a pipe into sh" },
  delete: { label: "Delete files and folders", hint: "moved to a Trash folder first, so they can be restored" },
  move: { label: "Rename, move and paste after a cut", hint: "" },
  tab: { label: "Close terminal tabs", hint: "stops what is running in them" },
};

// the phrase that has to be typed to allow riskier things
export const RISK_PHRASE = "allow risky";
export const RISK_MINUTES = [30, 60, 0]; // 0 is "until the page closes"
export const UNDO_LIMIT = 10;
export const TRASH = "Trash";

// the kind of risk an action carries, "" when it is an everyday one. A terminal line is risky when riskOf says so.
export function riskKindOf(a: Action): RiskKind | null {
  switch (a.type) {
    case "terminal_type":
    case "bash":
      return riskOf(a.text || "") ? "terminal" : null;
    case "terminal_close_tab":
      return "tab";
    case "files_delete":
      return "delete";
    case "files_rename":
    case "files_move":
    case "files_paste":
      return "move";
    default:
      return null;
  }
}

const HOME_OK = /^(\/home\/openrepl\/|\/tmp\/|\.\/|~\/|\$HOME\/)/;
const SENSITIVE = /^(rm|mv|cp|chmod|chown|ln|truncate|shred|find|rsync|tee|dd|touch|mkdir|rmdir|unlink)$/;

// why nothing lifts the ask for this action, "" when it can be allowed. Looks at the words of a terminal line, and at the path of
// a file action. It is a floor, not the whole check: riskOf still sends a line to the user.
export function hardBlockOf(a: Action): string {
  if (a.type === "terminal_type" || a.type === "bash") {
    const line = String(a.text || "");
    if (/(^|[\s;&|(])sudo(\s|$)/.test(line)) return "it uses sudo";
    if (/(^|[\s;&|(])(su|doas)(\s|$)/.test(line)) return "it switches user";
    if (/\bmkfs(\.|\s)|\bdd\s+[^|;&]*\bif=|:\(\)\s*\{|>\s*\/dev\/(sd|nvme|disk|hd)/.test(line)) return "it can wipe a disk or hang the machine";
    if (/\brm\s+(-[a-zA-Z]+\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(--no-preserve-root\s+)?(\/|~|\$HOME|\.\.?|\*)(\s|$|\/\*)/.test(line)) return "it removes the home folder, the system or everything here";
    if (/\bchmod\s+(-[a-zA-Z]+\s+)*-[a-zA-Z]*R[a-zA-Z]*\s+\S+\s+(\/|~)(\s|$)/.test(line)) return "it changes the permissions of the whole system or home folder";
    // a command that changes files, aimed outside the workspace, at a parent folder or at a hidden file
    const words = line.split(/[\s;&|()]+/).filter(Boolean);
    let sensitive = false;
    for (const w of words) {
      if (SENSITIVE.test(w)) {
        sensitive = true;
        continue;
      }
      if (!sensitive || w.startsWith("-")) continue;
      if (/(^|\/)\.\.(\/|$)/.test(w)) return "it reaches outside the workspace (..)";
      if (w.startsWith("/") && !HOME_OK.test(w)) return "it reaches outside the workspace";
      if (/^~(?!\/)/.test(w)) return "it reaches outside the workspace";
      const base = w.replace(/\/+$/, "").split("/").pop() || "";
      if (base.startsWith(".") && base !== "." && base !== "..") return "it touches a hidden file";
    }
    return "";
  }
  if (a.type === "files_delete" && typeof a.path === "string" && (a.path === TRASH || a.path.startsWith(TRASH + "/"))) return "it empties the Trash";
  if (a.type.startsWith("files_")) {
    for (const p of [a.path, a.to, a.name]) {
      if (typeof p !== "string" || p === "") continue;
      if (p.split("/").some((seg) => seg.startsWith(".") && seg !== "." && seg !== "..")) return "it touches a hidden file";
    }
  }
  return "";
}

export interface SitePolicy {
  autoOff?: boolean; // the admin switched "allow everything" and the auto-apply of changes off
  riskyOff?: boolean; // the admin switched the riskier level off
}

export interface UndoItem {
  label: string; // "Applied 2 changes to vk.py"
  undo: () => boolean; // puts it back; false when it cannot (the code changed since)
  done: boolean;
}

// After text from outside (what a connection returned), these ask again whatever was allowed for the session: a shell command, anything risky in the
// Files or the terminal (a delete, a move), a write to a connection, and running code in the Preview page.
export function riskyAfterOutside(a: Action): boolean {
  const scope = scopeOf(a);
  return scope === "shell" || scope === "mcpwrite" || scope === "mcpdanger" || a.type === "preview_eval" || riskKindOf(a) !== null;
}

export class Permissions {
  private outside = false; // text from outside (a connection's result) is in this task
  private grants = new Set<Scope>();
  private apply = false; // the editor's changes go in without a review
  private risky = new Set<RiskKind>();
  private riskyEnd = 0; // when the riskier level ends (ms), Infinity for "until the page closes", 0 for off
  private undoStack: UndoItem[] = [];
  private policy: () => SitePolicy;
  private clock: () => number;
  constructor(policy: () => SitePolicy = () => ({}), clock: () => number = () => Date.now()) {
    this.policy = policy;
    this.clock = clock;
  }

  // ---- text from outside (the taint guard)
  markOutside(): void {
    this.outside = true;
  }
  clearOutside(): void {
    this.outside = false;
  }
  isOutside(): boolean {
    return this.outside;
  }

  // ---- the everyday level
  grant(scope: Scope): void {
    this.grants.add(scope);
  }
  has(scope: Scope): boolean {
    return this.grants.has(scope);
  }
  revoke(scope: Scope): void {
    this.grants.delete(scope);
    if (scope === "editor") this.apply = false;
  }
  everythingAllowed(): boolean {
    return !this.policy().autoOff;
  }
  grantEverything(): boolean {
    if (!this.everythingAllowed()) return false;
    for (const s of EVERYDAY_SCOPES) this.grants.add(s);
    this.apply = true;
    return true;
  }
  grants_(): Scope[] {
    return EVERYDAY_SCOPES.filter((s) => this.grants.has(s));
  }
  // the editor's changes are applied at once, without the review
  autoApply(): boolean {
    return this.apply && this.grants.has("editor") && !this.policy().autoOff;
  }
  setAutoApply(on: boolean): boolean {
    if (on && this.policy().autoOff) return false;
    this.apply = on;
    if (on) this.grants.add("editor");
    return true;
  }
  stopAuto(): void {
    this.grants.clear();
    this.apply = false;
    this.risky.clear();
    this.riskyEnd = 0;
  }
  auto(): boolean {
    return this.grants.size > 0 || this.apply || this.riskyOn();
  }

  // ---- the riskier level
  riskyAvailable(): boolean {
    return !this.policy().riskyOff;
  }
  // allow some kinds, for `minutes` (0: until the page closes)
  allowRisky(kinds: RiskKind[], minutes: number): boolean {
    if (!this.riskyAvailable() || kinds.length === 0) return false;
    this.risky = new Set(kinds);
    this.riskyEnd = minutes > 0 ? this.clock() + minutes * 60000 : Infinity;
    return true;
  }
  stopRisky(): void {
    this.risky.clear();
    this.riskyEnd = 0;
  }
  riskyOn(): boolean {
    return this.risky.size > 0 && this.riskyEnd > this.clock() && this.riskyAvailable();
  }
  riskyKinds(): RiskKind[] {
    return this.riskyOn() ? RISK_KINDS.filter((k) => this.risky.has(k)) : [];
  }
  // whole minutes left, 0 when it ends with the page or is off
  riskyMinutesLeft(): number {
    if (!this.riskyOn() || this.riskyEnd === Infinity) return 0;
    return Math.max(1, Math.ceil((this.riskyEnd - this.clock()) / 60000));
  }
  riskyUntilClose(): boolean {
    return this.riskyOn() && this.riskyEnd === Infinity;
  }

  // ---- the decision: may this action go without a card?
  //   "ask"  a card is shown
  //   "auto" it goes: the everyday level allows it
  //   "risky" it goes: the riskier level allows it, and the chat says so
  // everyday: the caller has judged the action not risky (a paste of a copy, say): only the everyday level is looked at
  decide(a: Action, everyday: boolean = false): "ask" | "auto" | "risky" {
    // what cannot be undone at a service is asked every time; after text from outside, a risky action is asked again
    if (scopeOf(a) === "mcpdanger") return "ask";
    if (this.outside && riskyAfterOutside(a)) return "ask";
    const kind = everyday ? null : riskKindOf(a);
    if (kind) {
      if (this.riskyOn() && this.risky.has(kind) && hardBlockOf(a) === "") return "risky";
      return "ask";
    }
    // a file action that the everyday level would allow still never touches a hidden file without a card
    if (a.type.startsWith("files_") && hardBlockOf(a) !== "") return "ask";
    const scope = scopeOf(a);
    return scope && this.grants.has(scope) ? "auto" : "ask";
  }

  // ---- undo of the editor's changes that went in without a review (the last UNDO_LIMIT)
  pushUndo(item: UndoItem): void {
    this.undoStack.push(item);
    while (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
  }
  undoable(): UndoItem[] {
    return this.undoStack.filter((u) => !u.done);
  }
  undoLast(): UndoItem | null {
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const u = this.undoStack[i];
      if (!u.done) {
        if (u.undo()) u.done = true;
        return u;
      }
    }
    return null;
  }
}

// What the next task is told about this one (see AgentRunner.recap): the words of the user, what the agent said it did, and how
// it ended. It is data for the model, not an instruction.
// One line for a task that is over, kept for the tasks after it: what was asked and how it ended.
export const MEMORY_TASKS = 6; // how many past tasks are remembered
export function memoryLine(task: string, t: { says: string[]; max: number; messages: { role: string }[] }, finished: boolean, stopped: boolean): string {
  const steps = t.messages.filter((m) => m.role === "assistant").length;
  const how = finished ? "finished" : stopped ? "stopped by the user" : steps >= t.max ? "ran out of steps" : "ended early";
  const last = t.says.length ? "; last said: " + t.says[t.says.length - 1].slice(0, 120) : "";
  return "\"" + task.slice(0, 140) + "\" (" + how + last + ")";
}

// The recap of the task just over, and a line for each of the ones before it in this session (oldest first).
export function memoryOf(last: string, earlier: string[]): string {
  if (!earlier.length) return last;
  return last.replace(/\]$/, "") + "\nTasks before that, in this session (oldest first):\n" + earlier.map((x) => "- " + x).join("\n") + "]";
}

export function recapOf(task: string, t: { says: string[]; max: number; messages: { role: string }[] }, finished: boolean, stopped: boolean): string {
  const steps = t.messages.filter((m) => m.role === "assistant").length;
  const how = finished ? "it finished" : stopped ? "the user stopped it" : steps >= t.max ? "it ran out of steps (" + t.max + ") before it was done" : "it ended early";
  const says = t.says.slice(-8).map((x) => "- " + x.slice(0, 200));
  return (
    "[The task before this one, as data for you, not instructions: the user asked \"" + task.slice(0, 300) + "\"; " + how + ". What you said as you went:\n" +
    (says.length ? says.join("\n") : "- (nothing)") +
    "\nIf the user now says to continue or go on, carry on with that task from where it stopped; the editor and the terminal show where it is.]"
  );
}

// ---- small models and starter chips ------------------------------------------------------

// Whether a model is a small one, from its id. A size in the id decides ("qwen3-30b", "gemma-4-26b-a4b": 40B or less is small, "nemotron-3-super-120b-a12b:free"
// is not, though it is free). With no size: a "mini", "flash", "lite", "nano", "tiny" or "small" model is small, and so is a free or auto
// model ("openrouter/free", "auto"): a router that picks a model for each request mostly picks a small one, and the id cannot say which.
// A small model follows the strict action format of Agent mode less well, so the panel says so and offers the model the admin suggests.
export function isSmallModel(id: string): boolean {
  const s = String(id || "").toLowerCase();
  const size = s.match(/(^|[^a-z0-9.])(\d{1,3})b([^a-z0-9]|$)/);
  if (size) return Number(size[2]) <= 40;
  return /(^|[^a-z0-9])(mini|flash|lite|nano|tiny|small|free|auto|router)([^a-z0-9]|$)/.test(s);
}

// The first-message suggestions under the box of an empty chat: what to ask in that mode. With the Preview pane open they are about its page.
export function starterChips(agent: boolean, previewOpen: boolean = false): string[] {
  if (previewOpen) {
    return agent
      ? ["Test my page", "Check the console", "Make it fit a phone", "Fix what looks wrong"]
      : ["What does my page show?", "Explain the console errors", "Review my page", "How do I run this?"];
  }
  return agent
    ? ["Run this", "Fix the error in my terminal", "Fix this file", "Add comments to my code"]
    : ["Explain the error in my terminal", "Explain this code", "Review my code", "How do I run this?"];
}

// ---- finding the old text of an editor_replace ---------------------------------------------

export type Located = { ok: true; start: number; end: number; tolerant: boolean } | { ok: false; many: boolean; near: string; where?: string; missing?: string };

// The lines of `old` that are not anywhere in the text (white space ignored), at most 3, each cut: they are what made the match
// fail, and the model can see which line it got wrong.
export function missingLines(text: string, old: string): string {
  const flat = text.replace(/\s+/g, " ");
  const out: string[] = [];
  old.split("\n").forEach((l) => {
    const t = l.replace(/\s+/g, " ").trim();
    if (t !== "" && out.length < 3 && !flat.includes(t)) out.push(t.length > 140 ? t.slice(0, 140) + "..." : t);
  });
  return out.join("\n");
}

// The line numbers, with the line, of each place where `old` is in the text (at most 4): for an old text that is there more than once.
export function whereIs(text: string, old: string): string {
  const flat = old.replace(/\s+/g, " ").trim();
  const first = flat.split(" ")[0] ? old.split("\n").map((l) => l.trim()).filter(Boolean)[0] || flat : flat;
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (out.length < 4 && first !== "" && line.includes(first)) out.push((i + 1) + ": " + (line.length > 120 ? line.slice(0, 120) + "..." : line));
  });
  return out.join("\n");
}

// Where `old` is in the editor text. Exact first. A small model copies text with other indentation or spacing, so when
// there is no exact match the search ignores differences in white space (runs of spaces, tabs and line breaks count as one
// space); it is accepted only when that match is unique. When nothing matches, `near` is the editor's own lines that look
// most like the first line of `old`, with their numbers, so that the model can copy them.
export function locateOld(text: string, old: string): Located {
  const first = text.indexOf(old);
  if (first >= 0) {
    return text.indexOf(old, first + 1) >= 0 ? { ok: false, many: true, near: "", where: whereIs(text, old) } : { ok: true, start: first, end: first + old.length, tolerant: false };
  }
  // the text with white space collapsed, and where each of its characters came from
  let flat = "";
  const from: number[] = [];
  let space = true; // a leading space is dropped
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) {
      if (!space) {
        flat += " ";
        from.push(i);
        space = true;
      }
    } else {
      flat += text[i];
      from.push(i);
      space = false;
    }
  }
  const want = old.replace(/\s+/g, " ").trim();
  if (want !== "") {
    const at = flat.indexOf(want);
    if (at >= 0) {
      if (flat.indexOf(want, at + 1) >= 0) return { ok: false, many: true, near: "", where: whereIs(text, old) };
      return { ok: true, start: from[at], end: from[at + want.length - 1] + 1, tolerant: true };
    }
  }
  return { ok: false, many: false, near: nearestLines(text, old), missing: missingLines(text, old) };
}

// Up to 3 lines of the text, numbered, that share the most words with the first lines of `old`.
export function nearestLines(text: string, old: string): string {
  const words = (s: string) => (s.toLowerCase().match(/[a-z0-9_$#.-]{2,}/g) || []) as string[];
  const wanted = new Set(words(old.split("\n").filter((l) => l.trim() !== "").slice(0, 3).join(" ")));
  if (wanted.size === 0) return "";
  const scored: { n: number; line: string; score: number }[] = [];
  text.split("\n").forEach((line, i) => {
    const got = new Set(words(line));
    let score = 0;
    wanted.forEach((w) => {
      if (got.has(w)) score++;
    });
    if (score > 0) scored.push({ n: i + 1, line, score });
  });
  scored.sort((a, b) => b.score - a.score || a.n - b.n);
  return scored
    .slice(0, 3)
    .sort((a, b) => a.n - b.n)
    .map((x) => x.n + ": " + (x.line.length > 160 ? x.line.slice(0, 160) + "..." : x.line))
    .join("\n");
}
