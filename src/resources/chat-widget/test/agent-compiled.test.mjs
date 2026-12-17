// The agent's loop, run as the build tool leaves it.
//
// The other tests read the TypeScript. This one builds src/agent.ts with
// microbundle, the tool that builds the widget (it rewrites async functions into
// promise chains, and has got loops wrong: see async-loops.test.mjs), and drives
// the built AgentRunner with a scripted model, a few pretend page elements and a
// pretend page. What is checked is what a user would see go wrong: a task that
// ends where it should go on, a step that runs with what it should have skipped,
// a box that is never given back.
//
// It takes a few seconds: the build, and the short waits the runner makes so
// that a user can see where Genie is.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
let outDir = "";
let AgentRunner = null;

// ---- a page, as much of one as the runner touches ---------------------------------

class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parentElement = null;
    this.className = "";
    this.text = "";
    this.attrs = {};
    this.listeners = {};
  }
  get classList() {
    const self = this;
    const list = () => self.className.split(/\s+/).filter(Boolean);
    return {
      add: (c) => {
        if (!list().includes(c)) self.className = list().concat([c]).join(" ");
      },
      remove: (c) => {
        self.className = list().filter((x) => x !== c).join(" ");
      },
      contains: (c) => list().includes(c),
    };
  }
  set textContent(v) {
    this.text = String(v);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  append(...kids) {
    kids.forEach((k) => this.appendChild(k));
  }
  appendChild(k) {
    k.parentElement = this;
    this.children.push(k);
    return k;
  }
  prepend(k) {
    k.parentElement = this;
    this.children.unshift(k);
  }
  insertBefore(k, ref) {
    k.parentElement = this;
    const i = this.children.indexOf(ref);
    if (i < 0) this.children.push(k);
    else this.children.splice(i, 0, k);
    return k;
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  getAttribute(k) {
    return this.attrs[k];
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  click() {
    (this.listeners.click || []).forEach((fn) => fn({}));
  }
  focus() {}
  scrollIntoView() {}
  get firstChild() {
    return this.children[0] || null;
  }
  querySelectorAll(sel) {
    const out = [];
    const match = (e) => (sel.startsWith(".") ? e.classList.contains(sel.slice(1)) : e.tag === sel);
    const walk = (n) =>
      n.children.forEach((c) => {
        if (match(c)) out.push(c);
        walk(c);
      });
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A task with a scripted model. Each entry of `script` is one answer of the
// model: an object (sent as the JSON the model would write), a string (sent as
// it is, for answers that are not JSON), {http: 500, error: "..."} for a refusal
// of the server, {hang: true} for a model that never answers, {cut: "..."} for an
// answer that was cut off at the length limit.
function setup(script, opts = {}) {
  const log = { requests: [], said: [], notes: [], states: [], typed: [], events: [], reports: [], genieEvents: [], prefilled: null, checkpoints: [], changeCounts: [], restored: [] };
  const messages = new El("div");
  const reviewEl = new El("div"); // the Review bar above the box (the panel's container)
  const term = { text: opts.terminal || "$ ", object: {} };
  globalThis.fetch = (url, init) => {
    log.requests.push(JSON.parse(init.body));
    const next = script.shift();
    if (next === undefined) return Promise.resolve({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({ error: { message: "the script is over" } }) });
    if (next && next.hang) return new Promise(() => {});
    // a streamed answer: the pieces of text the body delivers one at a time
    if (next && next.sse) {
      const pieces = next.sse.slice();
      const headers = { "X-OpenREPL-Agent-Task": "token-1", "X-OpenREPL-Agent-Step": log.requests.length + "/" + (opts.max || 8), "Content-Type": "text/event-stream" };
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: (k) => headers[k] || null },
        body: { getReader: () => ({ read: async () => (pieces.length ? { done: false, value: new TextEncoder().encode(pieces.shift()) } : { done: true, value: undefined }) }) },
      });
    }
    // an answer as a call of the step function (server/agent_tools.go)
    if (next && next.toolCall) {
      const headers = { "X-OpenREPL-Agent-Task": "token-1", "X-OpenREPL-Agent-Step": log.requests.length + "/" + (opts.max || 8) };
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: (k) => headers[k] || null },
        json: async () => ({ choices: [{ message: { content: null, tool_calls: [{ type: "function", function: { name: "step", arguments: JSON.stringify(next.toolCall) } }] }, finish_reason: "tool_calls" }] }),
      });
    }
    if (next && next.http) return Promise.resolve({ ok: false, status: next.http, headers: { get: () => null }, json: async () => ({ error: { message: next.error, code: next.code } }) });
    const content = typeof next === "string" ? next : next.cut !== undefined ? next.cut : JSON.stringify(next);
    const headers = { "X-OpenREPL-Agent-Task": "token-1", "X-OpenREPL-Agent-Step": log.requests.length + "/" + (opts.max || 8) };
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: (k) => headers[k] || null },
      json: async () => ({ choices: [{ message: { content }, finish_reason: next && next.cut !== undefined ? "length" : "stop" }] }),
    });
  };
  const host = {
    url: () => "http://test/chat/completions",
    headers: () => ({}),
    modelFields: (id) => ({ model: id || "test-model" }),
    modelId: () => "test-model",
    checkpoint: (c) => log.checkpoints.push(c),
    reviewContainer: () => reviewEl,
    changes: (n) => log.changeCounts.push(n),
    restoreFile: async (path, text, expect) => (log.restored.push([path, text, expect]), opts.restoreFails ? { ok: false, error: opts.restoreFails } : { ok: true }),
    // the Genie log hears of failed steps, a stuck task and a retry; a stronger model may be offered; a hint goes in the chat box
    event: (e) => log.genieEvents.push(e),
    escalation: opts.escalation ? () => opts.escalation : undefined,
    prefill: (text) => {
      log.prefilled = text;
    },
    ideContext: () => ({ role: "system", content: opts.context ? opts.context() : "ide context" }),
    editorText: () => (opts.editorText ? opts.editorText() : ""),
    chatBefore: () => (opts.chatBefore ? opts.chatBefore() : ""),
    contextNote: () => (opts.contextNote ? opts.contextNote() : ""),
    stream: () => !!opts.stream,
    readFiles: opts.readFiles ? (req, signal) => opts.readFiles(req, signal) : undefined,
    taskCredits: async () => (opts.credits === undefined ? null : opts.credits),
    report: (info) => log.reports.push(info),
    terminalText: () => term.text,
    terminal: () => term.object,
    terminalType: (data) => {
      log.typed.push(data);
      if (opts.onType) opts.onType(data, term);
      return opts.terminalTakesInput !== false;
    },
    thinking: () => {},
    tabs: () => ({ count: 1, active: 1 }),
    terminalReady: () => true,
    reconnect: () => {
      term.object = {};
      term.text = "fresh $ ";
      return true;
    },
    addTab: () => false,
    selectTab: () => false,
    closeTab: () => false,
    files: {
      ready: () => true,
      reveal: () => {},
      info: (p) => (p === "" ? { exists: true, type: "folder" } : p === "a.py" ? { exists: true, type: "file" } : { exists: false }),
      current: () => "",
      buffer: () => null,
      list: () => ({ ok: true, entries: ["a.py"], truncated: false }),
      open: async () => ({ ok: true }),
      create: async () => ({ ok: true }),
      save: async () => ({ ok: true }),
      rename: async () => ({ ok: true }),
      cut: () => ({ ok: true }),
      copy: () => ({ ok: true }),
      paste: async () => ({ ok: true }),
      move: async () => ({ ok: true }),
      remove: async () => {
        log.removed = true;
        return { ok: true };
      },
    },
    userSaid: async (t) => {
      log.said.push("user: " + t);
    },
    genieSaid: async (t) => {
      log.said.push("genie: " + t);
    },
    note: async (t) => {
      log.notes.push(t);
    },
    messages: () => messages,
    maxSteps: () => opts.max || 8,
    uid: () => "u1",
    repl: () => opts.repl || "",
    // what the panel's button is told while the panel may be closed
    attention: (on) => log.events.push(on ? "needs you" : "free"),
    progress: (n, max) => log.events.push("step " + n + "/" + max),
    ended: (outcome) => log.events.push("ended " + outcome),
  };
  const runner = new AgentRunner(host, (s) => log.states.push(s));
  // answers the permission cards as they come: (title, buttons) => the label to press
  let answering = true;
  const answers = (async () => {
    while (answering) {
      const card = messages.querySelector(".cw-agent__ask");
      if (card && opts.answer) {
        const title = card.querySelector(".cw-agent__ask-title").textContent;
        const buttons = card.querySelectorAll("button");
        const label = opts.answer(title, buttons.map((b) => b.textContent));
        (log.asked = log.asked || []).push(title + " [" + buttons.map((b) => b.textContent).join("/") + "] -> " + label);
        buttons.find((b) => b.textContent === label).click();
      }
      await sleep(5);
    }
  })();
  const done = async (p) => {
    await p;
    answering = false;
    await answers;
  };
  const steps = () => messages.querySelectorAll(".cw-agent__step").map((s) => s.textContent);
  const header = () => (messages.querySelector(".cw-agent__count") || { textContent: "" }).textContent;
  // what was sent back to the model after step n (1 based): the results of its actions
  const results = (n) => {
    const req = log.requests[n];
    const last = req.messages.filter((m) => m.role === "user").pop();
    return JSON.parse(last.content);
  };
  return { runner, log, done, steps, header, results, messages, review: reviewEl };
}

before(() => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-built-"));
  const out = path.join(outDir, "agent.js");
  execFileSync(
    process.execPath,
    [path.join(root, "node_modules", "microbundle", "dist", "cli.js"), "-i", "test/fixtures/agent-entry.ts", "-o", out, "-f", "cjs", "--no-pkg-main", "--generateTypes", "false", "--no-sourcemap", "--define", "process.env.NODE_ENV=production"],
    { cwd: root, stdio: "pipe" }
  );
  globalThis.document = {
    createElement: (tag) => new El(tag),
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  globalThis.window = { location: { pathname: "/" } };
  AgentRunner = createRequire(import.meta.url)(out).AgentRunner;
});

after(() => {
  if (outDir) fs.rmSync(outDir, { recursive: true, force: true });
});

test("built: a task that is done in one step", async () => {
  const t = setup([{ say: "Nothing to do.", actions: [], done: true }]);
  await t.done(t.runner.start("hello"));
  assert.equal(t.log.requests.length, 1);
  assert.deepEqual(t.log.said, ["user: hello", "genie: Nothing to do."]);
  assert.deepEqual(t.log.notes, []);
  assert.deepEqual(t.log.states, ["running", "idle"]);
  assert.equal(t.messages.querySelectorAll(".cw-agent").length, 0, "an answer with nothing done is not a task card");
  assert.equal(t.runner.running, false);
  // the first request starts a task, with the user's words and the page's context
  assert.equal(t.log.requests[0].context, "agent");
  assert.equal(t.log.requests[0].agent_task, "");
  assert.deepEqual(t.log.requests[0].messages.map((m) => m.role), ["user", "system"]);
});

test("built: an answer that cannot be read is asked for again, and the task goes on", async () => {
  // the bug this file is for: the `continue` after "asking again" was dropped by
  // the build tool, and the step went on with an answer that was not there
  const t = setup(["Sure! I will help you with that.", { say: "Here it is.", actions: [], done: true }]);
  await t.done(t.runner.start("do a thing"));
  assert.equal(t.log.requests.length, 2, "the model was not asked again");
  assert.deepEqual(t.log.notes, [], "the task must not end with an error: " + t.log.notes.join(" | "));
  assert.deepEqual(t.log.said, ["user: do a thing", "genie: Here it is."]);
  assert.equal(t.header(), "Finished");
  // the second request tells the model what was wrong with the first answer, and carries the task's token
  const told = t.results(1);
  assert.deepEqual(told.step_results, []);
  assert.match(told.not_done[0], /not a JSON object/);
  assert.equal(t.log.requests[1].agent_task, "token-1");
  assert.ok(t.steps().some((s) => /could not be read; asking again/.test(s)));
});

test("built: a second unreadable answer ends the task, with words for the user", async () => {
  const t = setup(["nope", "still nope", { say: "never asked", actions: [], done: true }]);
  await t.done(t.runner.start("do a thing"));
  assert.equal(t.log.requests.length, 2, "a third request was made");
  assert.equal(t.log.notes.length, 1);
  assert.match(t.log.notes[0], /could not put together a usable step/);
  assert.deepEqual(t.log.said, ["user: do a thing"], "an error is not something Genie said");
  assert.notEqual(t.header(), "Finished");
  assert.deepEqual(t.log.states, ["running", "idle"]);
});

test("built: an answer cut off at the length limit says so, to the model and to the user", async () => {
  const t = setup([{ cut: '{"say":"x","actions":[{"type":"editor_write","text":"aaa' }, { cut: '{"say":"x","actions":[{"type":"edi' }, { cut: '{"say":"x","actions":[{"type":"e' }]);
  await t.done(t.runner.start("write a lot"));
  // a cut-off answer gets one more try than another unreadable one: three in all
  assert.equal(t.log.requests.length, 3);
  assert.match(t.results(1).not_done[0], /cut off because it was too long/);
  assert.match(t.results(1).not_done[0], /ONE file/);
  assert.match(t.log.notes[0], /too long for one answer/);
});

test("built: a refusal of the server ends the task and gives the box back", async () => {
  const t = setup([{ http: 429, error: "You have started 20 tasks in the last hour, which is the limit.", code: "agent_task_limit" }]);
  await t.done(t.runner.start("anything"));
  assert.equal(t.log.requests.length, 1);
  assert.deepEqual(t.log.notes, ["You have started 20 tasks in the last hour, which is the limit."]);
  assert.deepEqual(t.log.states, ["running", "idle"]);
  assert.equal(t.runner.running, false);
});

test("built: at the last step of a stretch the user is asked whether to carry on, and Stop here ends the task", async () => {
  // an action that is not in the protocol is dropped and reported, so the task is not done
  const again = { say: "", actions: [{ type: "shell", text: "ls" }], done: false };
  const t = setup([again, again, again, again, again], { max: 3, answer: (title) => (/step limit/.test(title) ? "Stop here" : "Allow once") });
  await t.done(t.runner.start("go on for ever"));
  assert.equal(t.log.requests.length, 3, "the loop did not stop at the limit");
  assert.deepEqual(t.log.asked, ["Paused at the step limit [Carry on/Stop here] -> Stop here"]);
  assert.match(t.results(1).not_done[0], /"shell" is not an action/);
  assert.notEqual(t.header(), "Finished");
  assert.match(t.header(), /paused/);
});

test("built: carrying on goes on with the same task and its token, a stretch at a time, up to three times", async () => {
  const again = { say: "", actions: [{ type: "shell", text: "ls" }], done: false };
  let asks = 0;
  const t = setup([again, again, again, again, again, again, again, again, again, again, again, again, again, again], {
    max: 2,
    answer: (title) => (++asks <= 3 ? "Carry on" : "Stop here"),
  });
  await t.done(t.runner.start("go on for ever"));
  // 2 steps, carry, 2, carry, 2, carry, 2, then the fourth question is not asked: three carries are all there is
  assert.equal(t.log.requests.length, 8);
  assert.equal(t.log.asked.length, 3);
  assert.equal(t.log.requests[0].agent_carry, undefined);
  assert.equal(t.log.requests[2].agent_carry, true, "the first step after a carry says so");
  assert.equal(t.log.requests[3].agent_carry, undefined, "the next one does not");
  assert.equal(t.log.requests[2].agent_task, "token-1", "the same task");
  assert.match(t.log.notes[t.log.notes.length - 1], /carried on 3 times/);
});

test("built: a task that passes its budget is asked about, carries on when the user says so, and ends when not", async () => {
  const go = { say: "", actions: [{ type: "shell", text: "x" }], done: false };
  const t = setup([go, { http: 429, code: "agent_budget", error: "This task has used 42 of the 40 credits one task may use." }, { say: "Done.", actions: [], done: true }], { answer: () => "Carry on" });
  await t.done(t.runner.start("work"));
  assert.deepEqual(t.log.asked, ["This task has used its budget [Carry on/Stop here] -> Carry on"]);
  assert.equal(t.log.requests.length, 3);
  assert.equal(t.log.requests[1].agent_carry, undefined);
  assert.equal(t.log.requests[2].agent_carry, true);
  assert.equal(t.header(), "Finished");
  // the user says no: the task ends, nothing is lost, no error is shown
  const no = setup([go, { http: 429, code: "agent_budget", error: "This task has used 42 of the 40 credits one task may use." }], { answer: () => "Stop here" });
  await no.done(no.runner.start("work"));
  assert.equal(no.log.requests.length, 2);
  assert.deepEqual(no.log.notes, []);
  assert.notEqual(no.header(), "Finished");
});

test("built: the question names what is done of the plan, and Stop while it is open answers no", async () => {
  const step = { say: "", plan: ["One", "Two", "Three"], plan_done: [1], actions: [{ type: "shell", text: "ls" }], done: false };
  const t = setup([step, { say: "", actions: [{ type: "shell", text: "ls" }], done: false }], { max: 2 });
  const running = t.runner.start("work");
  for (let i = 0; i < 100 && !t.messages.querySelector(".cw-agent__ask"); i++) await sleep(10);
  const text = t.messages.querySelector(".cw-agent__ask-text").textContent;
  assert.match(text, /1 of 3 plan items are done/);
  assert.match(text, /up to 2 more steps/);
  t.runner.stop();
  await t.done(running);
  assert.equal(t.log.requests.length, 2);
  assert.equal(t.messages.querySelectorAll(".cw-agent__ask").length, 0, "the question was left open");
  assert.deepEqual(t.log.states, ["running", "stopping", "idle"]);
});

test("built: the results of the actions go back to the model, in order, and a denial is one of them", async () => {
  const t = setup(
    [
      { say: "Looking, then running.", actions: [{ type: "files_list" }, { type: "run" }], done: false },
      { say: "Done.", actions: [{ type: "finish" }], done: false },
    ],
    { answer: (title) => (/run your code/.test(title) ? "Deny" : "Allow for this session") }
  );
  await t.done(t.runner.start("list and run"));
  assert.equal(t.log.requests.length, 2);
  const r = t.results(1).step_results;
  assert.deepEqual(r.map((x) => x.type + ":" + x.status), ["files_list:done", "run:denied"]);
  assert.equal(r[0].output, "a.py");
  assert.equal(t.header(), "Finished");
  assert.deepEqual(t.log.said, ["user: list and run", "genie: Looking, then running.", "genie: Done."]);
  assert.equal(t.log.asked.length, 2, "one question for the files, one for Run: " + t.log.asked.join(" | "));
});

test("built: a skill that names its actions limits the task to them: the others are refused, and the model is told which are left", async () => {
  const t = setup(
    [
      { say: "Listing, then running.", actions: [{ type: "files_list" }, { type: "files_read", path: "a.py" }], done: false },
      { say: "Done.", actions: [{ type: "finish" }], done: false },
    ],
    { answer: () => "Allow for this session" }
  );
  await t.done(t.runner.start("review it", "", ["files_read", "files_search"]));
  const r = t.results(1).step_results;
  assert.equal(r[0].type + ":" + r[0].status, "files_list:failed", "an action that the skill does not list is refused");
  assert.match(r[0].detail, /allows only these actions: files_read, files_search/);
  assert.equal(r[1].type, "files_read", "reading is never taken away");
  assert.notEqual(r[1].detail || "", "the skill does not allow it");
  // a task with no limit is as it was
  const free = setup([{ say: "Listing.", actions: [{ type: "files_list" }], done: false }, { say: "Done.", actions: [{ type: "finish" }], done: false }], { answer: () => "Allow for this session" });
  await free.done(free.runner.start("list it"));
  assert.equal(free.results(1).step_results[0].status, "done");
});

test("built: what is asked about every time is asked again after a session grant, and what cannot be done is not asked about", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "files_list" }, { type: "files_delete", path: "a.py" }, { type: "files_delete", path: "missing.py" }], done: false },
      { say: "", actions: [{ type: "terminal_close_tab", tab: 1 }], done: true },
    ],
    { answer: (title, buttons) => (buttons.includes("Allow for this session") ? "Allow for this session" : "Allow once") }
  );
  await t.done(t.runner.start("clean up"));
  const r = t.results(1).step_results;
  assert.deepEqual(r.map((x) => x.type + ":" + x.status), ["files_list:done", "files_delete:done", "files_delete:failed"]);
  assert.equal(t.log.removed, true);
  // the list was allowed for the session; the delete still asked, with no session button; the missing file and tab 1 asked nothing
  assert.equal(t.log.asked.length, 2, t.log.asked.join(" | "));
  assert.match(t.log.asked[0], /Allow once\/Allow for this session\/Deny/);
  assert.match(t.log.asked[1], /\[Allow once\/Deny\//);
  assert.doesNotMatch(t.log.asked[1], /Allow for this session|Allow everything/); // a risky action cannot be allowed for the session
});

test("built: Allow everything asks to confirm once, and then nothing else is asked about, except what is always asked", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "files_list" }, { type: "terminal_type", text: "echo hi" }, { type: "run" }], done: false },
      { say: "", actions: [{ type: "files_delete", path: "a.py" }], done: true },
    ],
    {
      answer: (title, buttons) =>
        buttons.includes("Allow everything") ? "Allow everything" : buttons.includes("Allow everything for this session…") ? "Allow everything for this session…" : "Allow once",
    }
  );
  await t.done(t.runner.start("do it"));
  // the first action: one card, answered in two clicks (the choice, then its confirmation); then only the delete, a risky one, asks again
  assert.equal(t.log.asked.length, 3, t.log.asked.join(" | "));
  assert.match(t.log.asked[0], /-> Allow everything for this session…$/);
  assert.match(t.log.asked[1], /-> Allow everything$/);
  assert.match(t.log.asked[2], /-> Allow once$/);
  assert.match(t.log.asked[2], /\[Allow once\/Deny\//); // a risky action has no session button
  assert.equal(t.log.removed, true);
});

test("built: when the user allowed risky deletes for a while, the delete is moved to the Trash and nothing is asked; a hidden file is still asked", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "files_delete", path: "a.py" }], done: false },
      { say: "", actions: [], done: true },
    ],
    { answer: () => "Allow once" }
  );
  t.runner.perms.allowRisky(["delete"], 30);
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("clean up"));
  assert.equal(t.log.removed, undefined, "the file was deleted for good instead of moved to the Trash");
  assert.equal((t.log.asked || []).length, 0, "a card was shown: " + (t.log.asked || []).join(" | "));
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "done");
  assert.match(r.detail, /Trash/);
  assert.match(t.steps().join(" "), /risky, allowed by you/);
});

test("built: the editor's changes go in without a review when everything is allowed, with an Undo on the line", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_write", text: "print(1)\n" }], done: false },
      { say: "", actions: [], done: true },
    ],
    { answer: () => "Allow once" }
  );
  let undone = 0;
  globalThis.window.GenieReview = {
    applyDirect: () => ({ total: 2, accepted: 2, rejected: 0, undo: () => (undone++, true) }),
    proposeAsync: async () => {
      throw new Error("the review was shown although changes are allowed without one");
    },
  };
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("write it"));
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "accepted");
  assert.equal(r.accepted, 2);
  assert.equal((t.log.asked || []).length, 0);
  const undo = t.messages.querySelectorAll(".cw-agent__step-btn");
  assert.equal(undo.length, 1);
  undo[0].click();
  assert.equal(undone, 1);
  assert.equal(t.runner.perms.undoable().length, 0); // undone on the line, so the badge menu does not list it any more
});

test("built: a language that is a mode of the editor (HTML, CSS) is set as the mode, with the terminal left alone, and an unknown one lists both", async () => {
  const sel = (id, options, value) => ({
    id,
    options,
    value,
    changed: 0,
    dispatchEvent(e) {
      if (e.type === "change") this.changed++;
      return true;
    },
  });
  const picker = sel("optionlist", [{ value: "c", text: "C" }, { value: "python", text: "Python" }], "python");
  const mode = sel("select-lang", [{ value: "css", text: "CSS" }, { value: "html", text: "HTML" }, { value: "javascript", text: "JavaScript" }, { value: "image", text: "Image", disabled: true }], "text");
  const t = setup(
    [
      { say: "", actions: [{ type: "set_language", language: "HTML" }], done: false },
      { say: "", actions: [{ type: "set_language", language: "COBOL" }], done: false },
      { say: "", actions: [], done: true },
    ],
    { answer: () => "Allow once" }
  );
  globalThis.document.getElementById = (id) => (id === "optionlist" ? picker : id === "select-lang" ? mode : null);
  try {
    await t.done(t.runner.start("make a web page"));
  } finally {
    globalThis.document.getElementById = () => null;
  }
  const r1 = t.results(1).step_results[0];
  assert.equal(r1.status, "done");
  assert.match(r1.detail, /mode is HTML/);
  assert.match(r1.detail, /preview_open/);
  assert.equal(mode.value, "html");
  assert.equal(mode.changed, 1);
  assert.equal(picker.value, "python", "the terminal's language was changed");
  assert.equal(picker.changed, 0);
  const r2 = t.results(2).step_results[0];
  assert.equal(r2.status, "failed");
  assert.match(r2.detail, /the picker has: C, Python/);
  assert.match(r2.detail, /editor's modes are: CSS, HTML, JavaScript/);
  assert.doesNotMatch(r2.detail, /Image/); // a mode that cannot be chosen is not offered
});

test("built: Stop ends a task whose model is silent, and the box comes back", async () => {
  const t = setup([{ hang: true }]);
  const running = t.runner.start("wait for ever");
  await sleep(50);
  assert.equal(t.runner.running, true);
  t.runner.stop();
  await t.done(running);
  assert.deepEqual(t.log.states, ["running", "stopping", "idle"]);
  assert.deepEqual(t.log.notes, [], "stopping is not an error");
  assert.equal(t.runner.running, false);
  // and a new task can start at once
  const again = setup([{ say: "ok", actions: [], done: true }]);
  await again.done(again.runner.start("again"));
  assert.equal(again.messages.querySelectorAll(".cw-agent").length, 0, "an answer with nothing done is not a task card");
});

test("built: Stop while a question is open answers it no, and nothing more is done", async () => {
  const t = setup([{ say: "", actions: [{ type: "files_delete", path: "a.py" }, { type: "files_list" }], done: false }]);
  const running = t.runner.start("delete it");
  while (!t.messages.querySelector(".cw-agent__ask")) await sleep(5);
  t.runner.stop();
  await t.done(running);
  assert.equal(t.log.removed, undefined, "the file was deleted although the task was stopped");
  assert.equal(t.log.requests.length, 1);
  assert.equal(t.messages.querySelector(".cw-agent__ask"), null, "the question is still on the screen");
  assert.deepEqual(t.log.states, ["running", "stopping", "idle"]);
});

test("built: a line typed in the terminal waits for the output to settle, and returns what is new", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "terminal_type", text: "echo hi", wait_seconds: 5 }], done: false },
      { say: "", actions: [], done: true },
    ],
    {
      terminal: "$ ",
      answer: () => "Allow once",
      onType: (data, term) => {
        setTimeout(() => {
          term.text += "echo hi\nhi\n$ ";
        }, 100);
      },
    }
  );
  await t.done(t.runner.start("say hi"));
  assert.deepEqual(t.log.typed, ["echo hi\r"]);
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "done");
  assert.equal(r.output, "echo hi\nhi\n$ ");
  assert.equal(r.detail, undefined, "the terminal was quiet: " + r.detail);
});

test("built: a restarted terminal is waited for, and its first lines come back", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "terminal_reconnect" }, { type: "read_output", wait_seconds: 3 }], done: false },
      { say: "", actions: [], done: true },
    ],
    { answer: () => "Allow once" }
  );
  await t.done(t.runner.start("restart"));
  const r = t.results(1).step_results;
  assert.deepEqual(r.map((x) => x.type + ":" + x.status), ["terminal_reconnect:done", "read_output:done"]);
  assert.equal(r[0].output, "fresh $");
  assert.equal(r[1].output, "fresh $");
});

// ---- a task goes on behind a closed panel: what the panel's button is told ---------

test("built: the panel is told each step, and that the task is done", async () => {
  const t = setup([
    { say: "Looking.", actions: [{ type: "files_list" }], done: false },
    { say: "Done.", actions: [{ type: "finish" }], done: false },
  ], { answer: () => "Allow once" });
  await t.done(t.runner.start("look"));
  // (the header is set twice a step: when it begins, and with the server's count)
  const seen = t.log.events.filter((e) => /^(step|ended)/.test(e)).filter((e, i, all) => e !== all[i - 1]);
  assert.deepEqual(seen, ["step 1/8", "step 2/8", "ended done"]);
  // the end comes after the task stopped running, and before the box is given back
  assert.deepEqual(t.log.states, ["running", "idle"]);
});

test("built: a question to the user is announced while it is open and withdrawn when answered", async () => {
  const t = setup([
    { say: "", actions: [{ type: "files_list" }], done: false },
    { say: "ok", actions: [], done: true },
  ], { answer: () => "Allow once" });
  await t.done(t.runner.start("list"));
  const i = t.log.events.indexOf("needs you");
  assert.ok(i >= 0, "the panel was not told Genie was waiting: " + t.log.events.join(", "));
  assert.equal(t.log.events[i + 1], "free");
  assert.equal(t.log.events.filter((e) => e === "needs you").length, t.log.events.filter((e) => e === "free").length);
});

test("built: a question left open and then stopped is withdrawn once", async () => {
  const t = setup([{ say: "", actions: [{ type: "files_delete", path: "a.py" }], done: false }]);
  const running = t.runner.start("delete it");
  while (!t.messages.querySelector(".cw-agent__ask")) await sleep(5);
  t.runner.stop();
  await t.done(running);
  assert.equal(t.log.events.filter((e) => e === "needs you").length, 1);
  assert.equal(t.log.events.filter((e) => e === "free").length, 1);
  assert.equal(t.log.events[t.log.events.length - 1], "ended stopped");
});

test("built: a task that fails is reported as failed, and Stop as stopped", async () => {
  const failed = setup([{ http: 500, error: "down" }]);
  await failed.done(failed.runner.start("anything"));
  assert.equal(failed.log.events[failed.log.events.length - 1], "ended failed");

  const unreadable = setup(["nope", "still nope"]);
  await unreadable.done(unreadable.runner.start("anything"));
  assert.equal(unreadable.log.events[unreadable.log.events.length - 1], "ended failed");

  const stopped = setup([{ hang: true }]);
  const running = stopped.runner.start("wait");
  await sleep(50);
  stopped.runner.stop();
  await stopped.done(running);
  assert.equal(stopped.log.events[stopped.log.events.length - 1], "ended stopped");
});

test("built: every step names the REPL in use, so that the server can say how it is typed into", async () => {
  const t = setup([{ say: "", actions: [{ type: "shell" }], done: false }, { say: "ok", actions: [], done: true }], { repl: "gomacro" });
  await t.done(t.runner.start("try a loop"));
  assert.deepEqual(t.log.requests.map((r) => r.repl), ["gomacro", "gomacro"]);
});

// ---- the plan, sending less, and checking the work ---------------------------------------

test("built: the plan is shown, ticked off as the model says, and a changed plan keeps what is done", async () => {
  const t = setup(
    [
      { say: "Plan.", plan: ["Look around", "Make the change", "Run it"], actions: [{ type: "files_list" }], done: false },
      { say: "", plan_done: [1], actions: [{ type: "files_list" }], done: false },
      { say: "", plan: ["Look around", "Make the change", "Run it", "Tell you"], plan_done: [1, 2], actions: [], done: true },
    ],
    { answer: () => "Allow for this session" }
  );
  await t.done(t.runner.start("do a thing"));
  const marks = () => t.messages.querySelector(".cw-agent__plan-list").querySelectorAll(".cw-agent__step").map((s) => s.textContent);
  assert.deepEqual(marks(), ["✓Look around", "✓Make the change", "◔Run it", "○Tell you"]);
  assert.equal(t.messages.querySelectorAll(".cw-agent__plan").length, 1, "one plan box, drawn again");
  // the plan sits above the steps in the card
  const card = t.messages.querySelector(".cw-agent");
  assert.ok(card.children.findIndex((c) => c.classList.contains("cw-agent__plan")) < card.children.findIndex((c) => c.classList.contains("cw-agent__steps")));
});

test("built: older results and answers are sent short, and the editor and terminal are in every request", async () => {
  const code = "x".repeat(1500);
  const step = (n) => ({ say: "step " + n, actions: [{ type: "editor_write", text: code + n }, { type: "files_list" }], done: false });
  const t = setup([step(1), step(2), step(3), step(4), { say: "done", actions: [{ type: "run" }], done: true }], { max: 8, answer: () => "Allow for this session" });
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async () => ({ total: 1, accepted: 1 }) };
  globalThis.window.CompileandRun = () => {};
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("write it"));
  assert.equal(t.log.requests.length, 5);
  const last = t.log.requests[4].messages;
  const text = JSON.stringify(last);
  // every request carries the editor and the terminal, as the last message: an earlier one is not kept, so a line that says
  // "the same as before" would leave the model with none (it asked the user to paste the code)
  for (const r of t.log.requests) assert.ok(JSON.stringify(r.messages[r.messages.length - 1]).includes("ide context"));
  assert.ok(!/the same as in the context of your last step/.test(text));
  // the code of steps 1 and 2 is out of the history, the code of steps 3 and 4 is in
  assert.ok(!text.includes(code + "1") && !text.includes(code + "2"));
  assert.ok(text.includes(code + "3") && text.includes(code + "4"));
  assert.match(text, /step_results_older/);
  // the page's own record of the task is whole
  assert.ok(t.log.requests[1].messages.length < t.log.requests[4].messages.length);
});

test("built: a changed editor or terminal is sent again", async () => {
  let n = 0;
  const t = setup([{ say: "", actions: [{ type: "files_list" }], done: false }, { say: "", actions: [], done: true }], { context: () => "context " + ++n, answer: () => "Allow for this session" });
  await t.done(t.runner.start("go"));
  assert.ok(JSON.stringify(t.log.requests[1].messages).includes("context 2"));
});

test("built: a task that changed code and says it is done is sent back once to run it", async () => {
  const t = setup(
    [
      { say: "Written.", actions: [{ type: "editor_write", text: "print(1)\n" }], done: true },
      { say: "Ran it.", actions: [{ type: "run" }], done: false },
      { say: "It works.", actions: [], done: true },
    ],
    { answer: () => "Allow for this session" }
  );
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async () => ({ total: 1, accepted: 1 }) };
  globalThis.window.CompileandRun = () => {};
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("write and run"));
  assert.equal(t.log.requests.length, 3, "the model was not sent back");
  const told = t.results(1);
  assert.match(told.not_done.join(" "), /Run the program or the tests/);
  assert.equal(t.header(), "Finished");
  // the end of the task says what was checked and what changed
  const chips = t.messages.querySelectorAll(".cw-agent__chip").map((c) => c.textContent);
  assert.ok(chips.some((c) => /Checked/.test(c) && /Run/.test(c)), chips.join(" | "));
  assert.ok(chips.some((c) => /Changed/.test(c)), chips.join(" | "));
  assert.deepEqual(t.log.reports.map((r) => [r.outcome, r.changed, r.checked]), [["done", true, true]]);
});

test("built: a task is sent back to check only once, and then says it was not checked", async () => {
  const t = setup(
    [
      { say: "Written.", actions: [{ type: "editor_write", text: "print(1)\n" }], done: true },
      { say: "There is nothing here that can be run.", actions: [], done: true },
    ],
    { answer: () => "Allow for this session" }
  );
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async () => ({ total: 1, accepted: 1 }) };
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("write"));
  assert.equal(t.log.requests.length, 2);
  const chips = t.messages.querySelectorAll(".cw-agent__chip").map((c) => c.textContent);
  assert.ok(chips.some((c) => /Not checked/.test(c) && /nothing here that can be run/.test(c)), chips.join(" | "));
  assert.deepEqual(t.log.reports.map((r) => r.checked), [false]);
});

test("built: a task that changed nothing is not sent back, and a task at its last step is not either", async () => {
  const none = setup([{ say: "It is a loop.", actions: [], done: true }]);
  await none.done(none.runner.start("explain"));
  assert.equal(none.log.requests.length, 1);
  assert.equal(none.messages.querySelectorAll(".cw-agent__chip").length, 0);
  const last = setup([{ say: "Written.", actions: [{ type: "editor_write", text: "x\n" }], done: true }], { max: 1, answer: () => "Allow for this session" });
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async () => ({ total: 1, accepted: 1 }) };
  last.runner.perms.grantEverything();
  await last.done(last.runner.start("write"));
  assert.equal(last.log.requests.length, 1, "sent back with no step left");
});

test("built: after two fix attempts the code is not changed again while the check fails", async () => {
  const edit = (n) => ({ say: "fix " + n, actions: [{ type: "editor_write", text: "v" + n + "\n" }], done: false });
  const check = { say: "run", actions: [{ type: "bash", command: "pytest -q" }], done: false };
  const t = setup([edit(1), check, edit(2), check, edit(3), check, edit(4), { say: "it still fails", actions: [], done: true }], {
    max: 8,
    answer: () => "Allow for this session",
  });
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async () => ({ total: 1, accepted: 1 }) };
  t.runner.runCommand = undefined;
  t.runner.perms.grantEverything();
  // the pretend shell says the tests fail
  const host = t.runner.host;
  host.runCommand = async () => ({ status: 200, exit_code: 1, output: "1 failed", duration_ms: 5 });
  await t.done(t.runner.start("fix it"));
  const labels = t.steps();
  assert.ok(labels.some((s) => /Fix attempt 1 of 2/.test(s)), labels.join(" | "));
  assert.ok(labels.some((s) => /Fix attempt 2 of 2/.test(s)), labels.join(" | "));
  assert.ok(labels.some((s) => /2 fix attempts were made/.test(s)), labels.join(" | "));
});

test("built: how a task ended is reported with its reason, and an unreadable answer says so", async () => {
  const t = setup(["nope", "still nope"]);
  await t.done(t.runner.start("do a thing"));
  assert.deepEqual(t.log.reports.map((r) => r.outcome), ["unreadable"]);
  const long = setup([{ cut: '{"say":"x","actions":[{"type":"editor_write","text":"aaa' }, { cut: '{"say":"x","actions":[{"type":"edi' }, { cut: '{"say":"x","actions":[{"type":"e' }]);
  await long.done(long.runner.start("write a lot"));
  assert.deepEqual(long.log.reports.map((r) => r.outcome), ["toolong"]);
});

// ---- a task that is stuck, and the Genie log ----------------------------------------------------------------------------

const rowsOf = (t) => t.review.querySelectorAll(".cw-reviewbar__row");
const rbtn = (row, label) => row.querySelectorAll("button").find((b) => b.textContent === label);
const readFail = { say: "", actions: [{ type: "files_read", path: "gone.py" }], done: false };
const noFile = async () => ({ status: 404, message: "no such file" });

test("built: the same step failing three times pauses the task and Stop ends it; the Genie log hears of every failure, the stuck task and the end", async () => {
  const t = setup([readFail, readFail, readFail, { say: "never asked", actions: [], done: true }], {
    readFiles: noFile,
    answer: (title) => (/stuck/.test(title) ? "Stop" : "Allow for this session"),
  });
  await t.done(t.runner.start("read gone.py"));
  assert.equal(t.log.requests.length, 3, "no fourth request: nothing more is used while the user decides");
  assert.match(t.log.asked.join("\n"), /Genie seems stuck \[Give a hint\/Stop\] -> Stop/);
  assert.deepEqual(t.log.genieEvents.map((e) => e.event), ["step_failed", "step_failed", "step_failed", "stuck", "stuck_answer"]);
  const f = t.log.genieEvents[0];
  assert.equal(f.action, "files_read");
  assert.equal(f.model, "test-model");
  assert.equal(f.reason, "no such file");
  assert.equal(f.failed, 1);
  assert.equal(t.log.genieEvents[3].failed, 3);
  assert.equal(t.log.reports.length, 1);
  assert.equal(t.log.reports[0].outcome, "stopped");
  assert.equal(t.log.reports[0].failed, 3);
  assert.equal(t.log.reports[0].steps, 3);
  assert.equal(t.log.reports[0].model, "test-model");
  // the log can tell the tasks apart, count why, see the way to it and what the user chose
  const tid = t.log.genieEvents[0].tid;
  assert.match(tid, /^t[a-z0-9]{6}$/);
  assert.ok(t.log.genieEvents.every((e) => e.tid === tid), "one task id on every event");
  assert.equal(t.log.reports[0].tid, tid);
  assert.equal(t.log.genieEvents[0].trail, "files_read");
  assert.equal(t.log.genieEvents[2].trail, "files_read,files_read,files_read");
  const stuckEv = t.log.genieEvents.find((e) => e.event === "stuck");
  assert.equal(stuckEv.rule, "same-step");
  const ans = t.log.genieEvents.find((e) => e.event === "stuck_answer");
  assert.deepEqual([ans.choice, ans.rule], ["stop", "same-step"]);
  assert.equal(t.log.reports[0].trail, "files_read,files_read,files_read");
  assert.equal(typeof t.log.reports[0].tokens, "number");
  assert.match(t.log.notes.join("\n"), /Stopped\. Nothing more was changed/);
  assert.equal(t.runner.running, false);
});

test("built: a hint puts the failure in the chat box and ends the task, and a task that keeps failing differently is not stuck", async () => {
  const t = setup([readFail, readFail, readFail], { readFiles: noFile, answer: (title) => (/stuck/.test(title) ? "Give a hint" : "Allow for this session") });
  await t.done(t.runner.start("read gone.py"));
  assert.match(t.log.prefilled || "", /^That step failed \(no such file\)\. Instead, $/);
  assert.match(t.log.notes.join("\n"), /Paused\. Tell me what to do/);
  assert.equal(t.log.reports[0].outcome, "stopped");
  // three failures with different words, on different files, go on to the end
  let n = 0;
  const other = setup(
    [{ say: "", actions: [{ type: "files_read", path: "a.py" }], done: false }, { say: "", actions: [{ type: "files_read", path: "b.py" }], done: false }, { say: "", actions: [{ type: "files_read", path: "c.py" }], done: false }, { say: "ok", actions: [], done: true }],
    { readFiles: async () => ({ status: 404, message: "message " + String.fromCharCode(97 + n++) }), answer: () => "Allow for this session" }
  );
  await other.done(other.runner.start("read them"));
  assert.equal(other.log.requests.length, 4);
  assert.ok(!(other.log.genieEvents || []).some((e) => e.event === "stuck"));
});

test("built: a stronger model takes over a stuck task for a few steps, is told what failed, and the user chooses whether to keep it", async () => {
  const list = { say: "", actions: [{ type: "files_list" }], done: false };
  const t = setup([readFail, readFail, readFail, list, list, list, list, list, { say: "done", actions: [], done: true }], {
    readFiles: noFile,
    max: 12,
    escalation: { id: "big-model", name: "Big Model", note: "It counts toward your credits." },
    answer: (title, labels) => (/stuck/.test(title) ? "Try with Big Model" : /^Keep/.test(title) ? "Go back" : "Allow for this session"),
  });
  await t.done(t.runner.start("read gone.py"));
  assert.match(t.log.asked.join("\n"), /Genie seems stuck \[Try with Big Model\/Give a hint\/Stop\] -> Try with Big Model/);
  assert.deepEqual(t.log.requests.slice(0, 3).map((r) => r.model), ["test-model", "test-model", "test-model"]);
  assert.equal(t.log.requests[3].model, "big-model", "the stronger model has the next step");
  const last = t.log.requests[3].messages[t.log.requests[3].messages.length - 1].content;
  assert.match(last, /Another model tried this and failed/);
  assert.match(last, /files_read gone\.py/);
  assert.ok(!/Another model tried/.test(t.log.requests[4].messages[t.log.requests[4].messages.length - 1].content), "the note is for one request only");
  assert.deepEqual(t.log.genieEvents.filter((e) => e.event === "stuck" || e.event === "retry").map((e) => e.event), ["stuck", "retry"]);
  // after its five steps the user is asked, and "Go back" returns the task to the model that was chosen
  assert.match(t.log.asked.join("\n"), /Keep Big Model\? \[Keep Big Model\/Go back\] -> Go back/);
  const models = t.log.requests.map((r) => r.model);
  assert.equal(models.slice(3, 8).every((m) => m === "big-model"), true, models.join(","));
  assert.equal(models[8], "test-model", models.join(","));
  assert.equal(t.log.reports[0].outcome, "done");
});

test("built: a command that exits with an error is a check that failed: no failed step in the log, never stuck", async () => {
  const run = { say: "run", actions: [{ type: "bash", command: "pytest -q" }], done: false };
  const t = setup([run, run, run, run, { say: "it still fails", actions: [], done: true }], { max: 8, answer: () => "Allow for this session" });
  const host = t.runner.host;
  t.runner.perms.grantEverything();
  host.runCommand = async () => ({ status: 200, exit_code: 1, output: "1 failed: password = hunter2", duration_ms: 5 });
  await t.done(t.runner.start("run the tests"));
  assert.equal(t.log.requests.length, 5);
  assert.deepEqual(t.log.genieEvents, []);
  assert.equal(t.log.reports[0].failed, 0);
});

test("built: a failed step reports the first line of its reason and none of the user's code or output", async () => {
  const t = setup([{ say: "", actions: [{ type: "editor_replace", old: "zzz", new: "y" }], done: false }, { say: "ok", actions: [], done: true }], {
    editorText: () => "const apiKey = 'sk-abc'\nreturn 1\n",
    answer: () => "Allow for this session",
  });
  await t.done(t.runner.start("change it"));
  const f = t.log.genieEvents.find((e) => e.event === "step_failed");
  assert.ok(f, "a failed step was reported");
  assert.equal(f.action, "editor_replace");
  assert.ok(!/apiKey|sk-abc|return 1/.test(JSON.stringify(t.log.genieEvents)), JSON.stringify(t.log.genieEvents));
});

// ---- the groups of actions a step is sent ---------------------------------------------------------------------------------

test("built: a step is sent the groups its task needs, a model asks for another with need_tools, and it stays for the task", async () => {
  const t = setup(
    [
      { say: "I need the terminal.", actions: [{ type: "need_tools", groups: ["terminal"] }], done: false },
      { say: "Now.", actions: [{ type: "files_list" }], done: false },
      { say: "ok", actions: [], done: true },
    ],
    { answer: () => "Allow for this session" }
  );
  await t.done(t.runner.start("hello there"));
  assert.deepEqual(t.log.requests[0].agent_groups, [], "a greeting needs the core only");
  assert.deepEqual(t.log.requests[1].agent_groups, ["terminal"], "the group the model asked for comes with the next request");
  assert.deepEqual(t.log.requests[2].agent_groups, ["terminal"], "and stays");
  const r = t.results(1).step_results;
  assert.equal(r[0].type, "need_tools");
  assert.equal(r[0].status, "done");
  assert.match(r[0].detail, /added: terminal/);
  assert.deepEqual(t.log.genieEvents.filter((e) => e.event === "need_tools").map((e) => e.reason), ["terminal"]);
  assert.equal(t.log.reports[0].groups, "terminal");
  assert.deepEqual(t.steps().filter((s) => /Getting more actions/.test(s)).length, 1);
});

test("built: the words of the task and the page bring their groups from the first step", async () => {
  const t = setup([{ say: "ok", actions: [], done: true }], { terminal: "$ python a.py\nModuleNotFoundError: No module named 'flask'\n$ " });
  await t.done(t.runner.start("make a page for my shop and run it"));
  const g = t.log.requests[0].agent_groups;
  for (const want of ["editor", "terminal", "preview", "store"]) assert.ok(g.includes(want), want + " is not in " + g.join(","));
  assert.ok(!g.includes("files"));
  // asking for a group that is already there, or that does not exist, changes nothing
  const u = setup([{ say: "", actions: [{ type: "need_tools", groups: ["nonsense"] }], done: false }, { say: "ok", actions: [], done: true }], {});
  await u.done(u.runner.start("hello"));
  assert.deepEqual(u.log.requests[1].agent_groups, []);
});

// ---- the checkpoint of a running task (Resume) -------------------------------------------------------------------

test("built: a task writes a checkpoint when it starts and after each step, and the last one says how it ended", async () => {
  const t = setup([{ say: "", actions: [{ type: "files_list" }], done: false }, { say: "", actions: [{ type: "files_list" }], done: false }, { say: "ok", actions: [], done: true }], { answer: () => "Allow for this session" });
  await t.done(t.runner.start("list my files"));
  const c = t.log.checkpoints;
  assert.deepEqual(c.map((x) => x.state), ["running", "running", "running", "done"]);
  assert.deepEqual(c.map((x) => x.steps), [0, 1, 2, 3]);
  assert.ok(c.every((x) => x.task === "list my files"));
  assert.equal(c[3].changed, "");
});

test("built: a task that is stopped, or fails, says so in its last checkpoint", async () => {
  const t = setup(["nope", "still nope"]);
  await t.done(t.runner.start("do a thing"));
  assert.equal(t.log.checkpoints[t.log.checkpoints.length - 1].state, "failed");
  const u = setup([{ hang: true }]);
  const run = u.runner.start("wait for it");
  await sleep(30);
  u.runner.stop();
  await u.done(run);
  assert.equal(u.log.checkpoints[u.log.checkpoints.length - 1].state, "stopped");
});

test("built: the files a task changed are in its checkpoint", async () => {
  let text = "a = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (x) => ((text = x), { total: 1, accepted: 1 }),
    applyDirect: (d) => ((text = d.text), { total: 1, accepted: 1, rejected: 0, undo: () => true }),
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup([{ say: "", actions: [{ type: "editor_write", text: "a = 2\n" }], done: false }, { say: "", actions: [{ type: "run" }], done: true }], { editorText: () => text, answer: () => "Allow once" });
  await t.done(t.runner.start("change a"));
  assert.equal(t.log.checkpoints.some((x) => x.changed === "the editor" && x.steps >= 1), true, JSON.stringify(t.log.checkpoints));
});

test("built: the end of a task tells the steps, the tokens and, when a plan counts them, the credits", async () => {
  const t = setup([{ say: "Looking.", actions: [{ type: "files_list" }], done: false }, { say: "Yes.", actions: [], done: true }], { credits: 9, answer: () => "Allow for this session" });
  await t.done(t.runner.start("explain"));
  const meta = t.messages.querySelector(".cw-agent__meta").textContent;
  assert.match(meta, /2 steps/);
  assert.match(meta, /9 credits/);
  const plain = setup([{ say: "Looking.", actions: [{ type: "files_list" }], done: false }, { say: "Yes.", actions: [], done: true }], { answer: () => "Allow for this session" });
  await plain.done(plain.runner.start("explain"));
  assert.ok(!/credit/.test(plain.messages.querySelector(".cw-agent__meta").textContent));
});

// ---- editing a part, looking around ----------------------------------------------------------

function reviewing(proposed) {
  globalThis.window.GenieReview = {
    proposeAsync: async (text, o) => {
      proposed.push({ text, title: o.title });
      return { total: 1, accepted: 1 };
    },
    applyDirect: (d) => {
      proposed.push({ text: d.text, direct: true });
      return { total: 1, accepted: 1, rejected: 0, undo: () => true };
    },
  };
}

test("built: editor_replace puts the new text where the old text was, and the review is of the whole file with one change", async () => {
  const proposed = [];
  reviewing(proposed);
  const code = "def f():\n    return 1\n\nprint(f())\n";
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_replace", old: "return 1", new: "return 2" }], done: false },
      { say: "", actions: [{ type: "run" }], done: true },
    ],
    { editorText: () => code, answer: () => "Allow once" }
  );
  globalThis.window.CompileandRun = () => {};
  await t.done(t.runner.start("change it"));
  assert.equal(proposed[0].text, "def f():\n    return 2\n\nprint(f())\n");
  assert.match(proposed[0].title, /this part of the file/);
  assert.equal(t.results(1).step_results[0].type, "editor_replace");
  assert.equal(t.results(1).step_results[0].status, "accepted");
});

test("built: editor_replace says why an old text that is not there, or is there twice, was not used", async () => {
  const proposed = [];
  reviewing(proposed);
  const code = "x = 1\nx = 1\ny = 2\n";
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_replace", old: "z = 3", new: "z = 4" }, { type: "editor_replace", old: "x = 1", new: "x = 5" }], done: false },
      { say: "ok", actions: [], done: true },
    ],
    { editorText: () => code, answer: () => "Allow once" }
  );
  await t.done(t.runner.start("change it"));
  assert.deepEqual(proposed, [], "nothing was proposed");
  const r = t.results(1).step_results;
  assert.equal(r[0].status, "failed");
  assert.match(r[0].detail, /not found in the editor/);
  assert.equal(r[1].status, "failed");
  assert.match(r[1].detail, /more than once/);
});

test("built: editor_replace by line numbers replaces those lines, and an empty new text deletes them", async () => {
  const proposed = [];
  reviewing(proposed);
  const code = "a\nb\nc\nd\n";
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_replace", start_line: 2, end_line: 3, new: "B\nC\nC2" }], done: false },
      { say: "", actions: [{ type: "editor_replace", start_line: 1, end_line: 1, new: "" }, { type: "editor_replace", start_line: 99, new: "x" }, { type: "run" }], done: true },
    ],
    { editorText: () => code, answer: () => "Allow once" }
  );
  globalThis.window.CompileandRun = () => {};
  await t.done(t.runner.start("change it"));
  assert.equal(proposed[0].text, "a\nB\nC\nC2\nd\n");
  assert.equal(proposed[1].text, "b\nc\nd\n");
  assert.equal(proposed.length, 2, "a line that is not there was proposed");
  assert.match(t.log.requests[1].messages.map((m) => m.content).join("\n"), /editor_replace/);
  assert.equal(t.log.requests.length, 2);
});

test("built: searching and reading ask the user nothing, show what was found and send it back", async () => {
  const seen = [];
  const t = setup(
    [
      { say: "Looking.", actions: [{ type: "files_search", query: "login" }, { type: "files_read", path: "auth.py", start_line: 3, end_line: 5 }], done: false },
      { say: "Found it.", actions: [], done: true },
    ],
    {
      readFiles: async (req) => {
        if (req.path === "GENIE.md") return { status: 404, message: "There is no such file in the workspace." };
        seen.push(req);
        if (req.op === "search") return { status: 200, matches: [{ file: "auth.py", line: 3, text: "def login():" }, { file: "routes.py", line: 7, text: "app.add('/login', login)" }], files_scanned: 12 };
        return { status: 200, path: "auth.py", start_line: 3, end_line: 5, total_lines: 20, text: "    3  def login():\n    4      pass\n    5  \n", next_line: 6 };
      },
    }
  );
  await t.done(t.runner.start("find the login"));
  assert.deepEqual((t.log.asked || []), [], "something was asked");
  assert.deepEqual(seen.map((r) => r.op), ["search", "read"]);
  assert.equal(seen[1].start_line, 3);
  const r = t.results(1).step_results;
  assert.equal(r[0].status, "done");
  assert.match(r[0].detail, /2 matches in 2 files/);
  assert.match(r[0].output, /auth\.py:3: def login\(\):/);
  assert.match(r[1].detail, /lines 3 to 5 of 20; next_line 6/);
  assert.match(r[1].output, /    3  def login/);
  // the lines are in the card, the few matches open
  const outs = t.messages.querySelectorAll(".cw-agent__out");
  assert.equal(outs.length, 2);
  assert.equal(outs[0].open, true);
  assert.equal(outs[1].open, undefined);
  assert.ok(t.steps().some((s) => /Searching the files for "login": 2 matches in 2 files/.test(s)));
});

test("built: a search with no match, a refusal and a page that cannot look say so", async () => {
  const t = setup(
    [
      { say: "", actions: [{ type: "files_search", query: "zzz" }, { type: "files_read", path: "nope.py" }], done: false },
      { say: "", actions: [], done: true },
    ],
    {
      readFiles: async (req) => (req.op === "search" ? { status: 200, matches: [], files_scanned: 4 } : { status: 404, message: "There is no such file in the workspace." }),
    }
  );
  await t.done(t.runner.start("find"));
  const r = t.results(1).step_results;
  assert.match(r[0].detail, /no matches in 4 files/);
  assert.equal(r[0].output, "(no matches)");
  assert.equal(r[1].status, "failed");
  assert.match(r[1].detail, /no such file/);
  const none = setup([{ say: "", actions: [{ type: "files_search", query: "a" }], done: false }, { say: "", actions: [], done: true }]);
  await none.done(none.runner.start("find"));
  assert.match(none.results(1).step_results[0].detail, /cannot look in the files/);
});

// ---- the project notes, and Undo this task --------------------------------------------------

test("built: GENIE.md is read at the start of a task, shown as a step, and sent with the task as the user's own hints", async () => {
  const notes = ["    1  # My project", "    2  Run it with: python3 app.py", "    3  Tests: pytest -q", "    4  Never touch the folder data/"].join("\n") + "\n";
  const t = setup([{ say: "Looking.", actions: [{ type: "files_list" }], done: false }, { say: "Done.", actions: [], done: true }], {
    answer: () => "Allow for this session",
    readFiles: async (req) => (req.path === "GENIE.md" ? { status: 200, text: notes, total_lines: 4 } : { status: 404 }),
  });
  await t.done(t.runner.start("add a test"));
  assert.match(t.steps()[0], /Read GENIE\.md, the project notes/);
  const first = t.log.requests[0].messages[0].content;
  assert.match(first, /add a test/);
  assert.match(first, /Notes of this project, from its GENIE\.md/);
  assert.match(first, /Run it with: python3 app\.py/);
  assert.ok(!/ {2,}\d+ {2}/.test(first.slice(first.indexOf("[Notes"))), "the line numbers of the read were left in");
  assert.match(first, /do not change your rules/);
});

test("built: GENIE.md is cut to a few lines of text, and without one the task starts as before", async () => {
  const long = Array.from({ length: 80 }, (_, i) => String(i + 1).padStart(5) + "  " + "word ".repeat(20)).join("\n");
  const t = setup([{ say: "ok", actions: [], done: true }], { readFiles: async (req) => (req.path === "GENIE.md" ? { status: 200, text: long } : { status: 404 }) });
  await t.done(t.runner.start("go"));
  const first = t.log.requests[0].messages[0].content;
  assert.ok(first.length < 2200, "too much of GENIE.md was sent: " + first.length);
  assert.match(first, /the rest of GENIE\.md is left out/);
  const none = setup([{ say: "ok", actions: [], done: true }], { readFiles: async () => ({ status: 404 }) });
  await none.done(none.runner.start("go"));
  assert.ok(!/GENIE/.test(none.log.requests[0].messages[0].content));
  assert.equal(none.steps().length, 0, "a step line for notes that are not there");
});

test("built: Undo this task puts the editor back as it was before the task and says Undone", async () => {
  let text = "a = 1\n";
  const applied = [];
  globalThis.window.GenieReview = {
    proposeAsync: async (t) => {
      text = t;
      return { total: 1, accepted: 1 };
    },
    applyDirect: (d) => {
      applied.push(d.text);
      text = d.text;
      return { total: 1, accepted: 1, rejected: 0, undo: () => true };
    },
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_write", text: "a = 2\n" }], done: false },
      { say: "", actions: [{ type: "run" }], done: true },
    ],
    { editorText: () => text, answer: () => "Allow once" }
  );
  await t.done(t.runner.start("change a"));
  assert.equal(text, "a = 2\n");
  const undo = t.messages.querySelector(".cw-agent__undo");
  assert.ok(undo, "no Undo this task");
  undo.click();
  await sleep(50);
  assert.equal(text, "a = 1\n");
  assert.deepEqual(applied, ["a = 1\n"]);
  assert.equal(undo.textContent, "Undone");
  assert.equal(undo.disabled, true);
});

test("built: Undo this task does not overwrite what the user wrote after the task", async () => {
  let text = "a = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (t) => {
      text = t;
      return { total: 1, accepted: 1 };
    },
    applyDirect: (d) => {
      text = d.text;
      return { total: 1, accepted: 1, rejected: 0, undo: () => true };
    },
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_write", text: "a = 2\n" }], done: false },
      { say: "", actions: [{ type: "run" }], done: true },
    ],
    { editorText: () => text, answer: () => "Allow once" }
  );
  await t.done(t.runner.start("change a"));
  text = "a = 2\nmy own line\n"; // the user typed after the task
  t.messages.querySelector(".cw-agent__undo").click();
  await sleep(50);
  assert.equal(text, "a = 2\nmy own line\n", "the user's text was overwritten");
  assert.match(t.log.notes[t.log.notes.length - 1], /changed since the task/);
  assert.equal(t.messages.querySelector(".cw-agent__undo").textContent, "Undo this task");
});

test("built: Review is a bar above the box with the files the task changed, and Keep and Undo make a row vanish", async () => {
  let text = "x = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (x) => ((text = x), { total: 1, accepted: 1 }),
    applyDirect: (d) => ((text = d.text), { total: 1, accepted: 1, rejected: 0, undo: () => true }),
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup([{ say: "", actions: [{ type: "editor_write", text: "x = 2\ny = 5\n" }, { type: "files_new", path: "notes.txt", kind: "file" }], done: false }, { say: "", actions: [{ type: "run" }], done: true }], { editorText: () => text, answer: () => "Allow once" });
  const files = t.runner.host.files;
  const moved = [];
  files.move = async (p, to) => (moved.push(p + " -> " + to), { ok: true });
  files.info = (p) => (p === "" || p === "Trash" ? { exists: true, type: "folder" } : { exists: false });
  t.runner.perms.grantEverything();
  await t.done(t.runner.start("change x and add notes"));
  const rows = rowsOf(t);
  assert.equal(rows.length, 2);
  assert.equal(t.review.querySelector(".cw-reviewbar__title").textContent, "Genie changed 2 files");
  assert.deepEqual(t.messages.querySelectorAll(".cw-review"), [], "the card has no list any more");
  assert.deepEqual(t.review.querySelectorAll(".cw-reviewbar__path").map((x) => x.textContent), ["the editor", "notes.txt"]);
  assert.equal(t.review.querySelector(".cw-reviewbar__count").textContent, "+2 \u22121");
  assert.deepEqual(t.log.changeCounts.slice(-1), [2]);
  // Keep: the row vanishes, the text stays
  rbtn(rows[0], "Keep").click();
  assert.equal(rowsOf(t).length, 1, "a kept row is gone, not greyed");
  assert.equal(text, "x = 2\ny = 5\n");
  assert.deepEqual(t.log.changeCounts.slice(-1), [1]);
  // Undo of the last row: it goes too, then the bar is empty and the chat says what was done
  rbtn(rowsOf(t)[0], "Undo").click();
  await sleep(60);
  assert.deepEqual(moved, ["notes.txt -> Trash"]);
  assert.equal(rowsOf(t).length, 0);
  assert.equal(t.review.children.length, 0, "the bar is empty");
  assert.deepEqual(t.log.changeCounts.slice(-1), [0]);
  assert.match(t.log.notes[t.log.notes.length - 1], /Reviewed 2: 1 kept, 1 undone/);
});

test("built: Undo of a change of text puts the text back, a file edited since is left, and Undo all asks first", async () => {
  let text = "x = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (x) => ((text = x), { total: 1, accepted: 1 }),
    applyDirect: (d) => ((text = d.text), { total: 1, accepted: 1, rejected: 0, undo: () => true }),
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup([{ say: "", actions: [{ type: "editor_write", text: "x = 2\n" }], done: false }, { say: "", actions: [{ type: "run" }], done: true }], { editorText: () => text, answer: (title) => (/^Undo all/.test(title) ? "Undo all" : "Allow once") });
  await t.done(t.runner.start("set x to two"));
  text = "x = 2\nmy own line\n"; // the user typed after the task
  rbtn(rowsOf(t)[0], "Undo").click();
  await sleep(60);
  assert.equal(text, "x = 2\nmy own line\n", "the user's text was not overwritten");
  assert.match(rowsOf(t)[0].querySelector(".cw-reviewbar__note").textContent, /changed since the task/);
  assert.equal(rowsOf(t).length, 1, "the row stays when it could not be put back");
  text = "x = 2\n";
  t.review.querySelector(".cw-reviewbar__head").querySelectorAll("button").find((b) => b.textContent === "Undo all").click();
  await sleep(30);
  const card = t.messages.querySelector(".cw-agent__ask");
  assert.ok(card, "Undo all asks first");
  assert.equal(text, "x = 2\n", "nothing is undone before the user says yes");
  card.querySelectorAll("button").find((b) => b.textContent === "Undo all").click();
  await sleep(120);
  assert.equal(text, "x = 1\n");
  assert.equal(rowsOf(t).length, 0);
});

test("built: Keep all makes every row vanish and changes nothing, and the next task starts with an empty bar", async () => {
  const t = setup([{ say: "", actions: [{ type: "files_new", path: "a.txt", kind: "file" }, { type: "files_new", path: "b.txt", kind: "file" }], done: false }, { say: "ok", actions: [], done: true }, { say: "second", actions: [], done: true }], { answer: () => "Allow for this session" });
  t.runner.perms.grantEverything();
  t.runner.host.files.info = (p) => (p === "" ? { exists: true, type: "folder" } : { exists: false });
  await t.done(t.runner.start("make two files"));
  assert.equal(rowsOf(t).length, 2);
  t.review.querySelector(".cw-reviewbar__head").querySelectorAll("button").find((b) => b.textContent === "Keep all").click();
  assert.equal(rowsOf(t).length, 0);
  assert.match(t.log.notes[t.log.notes.length - 1], /Reviewed 2: 2 kept\./);
  await t.runner.start("another one").catch(() => {});
  assert.equal(rowsOf(t).length, 0);
});


const shellRun = (changes, output = "done") => async () => ({ status: 200, exit_code: 0, output, duration_ms: 5, changes });

test("built: what a shell command made, changed and deleted is in the bar, with Undo that goes through the server, and the model is told which files", async () => {
  const t = setup([{ say: "", actions: [{ type: "bash", command: "sh build.sh" }], done: false }, { say: "ok", actions: [], done: true }], { max: 8, answer: () => "Allow for this session" });
  t.runner.perms.grantEverything();
  const files = t.runner.host.files;
  const moved = [];
  files.move = async (p, to) => (moved.push(p + " -> " + to), { ok: true });
  files.info = (p) => (p === "" || p === "Trash" ? { exists: true, type: "folder" } : { exists: false });
  t.runner.host.runCommand = shellRun([
    { path: "out/app.js", kind: "new", after: "console.log(1)\n", size: 15, undo: true },
    { path: "main.py", kind: "changed", before: "x = 1\n", after: "x = 2\n", size: 6, undo: true },
    { path: "old.txt", kind: "deleted", before: "bye\n", size: 4, undo: true },
    { path: "huge.bin", kind: "changed", size: 99999, undo: false },
  ]);
  await t.done(t.runner.start("build it"));
  assert.match(JSON.stringify(t.results(1)), /files the command changed: new out\/app\.js, changed main\.py, deleted old\.txt, changed huge\.bin/);
  assert.deepEqual(t.log.changeCounts.slice(-1), [4], "the panel was told: 4 files");
  const rows = rowsOf(t);
  assert.deepEqual(t.review.querySelectorAll(".cw-reviewbar__path").map((x) => x.textContent), ["out/app.js (by a command)", "main.py (by a command)", "old.txt (by a command)", "huge.bin (by a command)"]);
  assert.equal(rbtn(rows[3], "Undo").disabled, true, "a file too large to keep has no Undo");
  assert.match(rows[3].querySelector(".cw-reviewbar__note").textContent, /too large or not text/);
  rbtn(rows[1], "Undo").click();
  await sleep(40);
  rbtn(rowsOf(t).find((r) => /old\.txt/.test(r.textContent)), "Undo").click();
  await sleep(40);
  rbtn(rowsOf(t).find((r) => /out\/app\.js/.test(r.textContent)), "Undo").click();
  await sleep(40);
  assert.deepEqual(t.log.restored, [["main.py", "x = 1\n", "x = 2\n"], ["old.txt", "bye\n", null]], "the server is asked to write the text back, only if the file is as the command left it");
  assert.deepEqual(moved, ["out/app.js -> Trash"]);
  assert.equal(rowsOf(t).length, 1, "only the file that cannot be put back is left");
});

test("built: a file the user changed since the command is not put back, and the server's reason is shown on its row", async () => {
  const t = setup([{ say: "", actions: [{ type: "bash", command: "sh edit.sh" }], done: false }, { say: "ok", actions: [], done: true }], { max: 8, answer: () => "Allow for this session", restoreFails: "The file has changed since: it was not put back." });
  t.runner.perms.grantEverything();
  t.runner.host.runCommand = shellRun([{ path: "main.py", kind: "changed", before: "x = 1\n", after: "x = 2\n", size: 6, undo: true }]);
  await t.done(t.runner.start("edit it"));
  const row = rowsOf(t)[0];
  rbtn(row, "Undo").click();
  await sleep(40);
  const again = rowsOf(t)[0];
  assert.match(again.querySelector(".cw-reviewbar__note").textContent, /has changed since: it was not put back/);
  assert.equal(rowsOf(t).length, 1, "the row stays");
  assert.ok(!rbtn(again, "Undo").disabled, "it can be tried again");
});

test("built: commands that touch the same file are one change, and a command that changes nothing adds none", async () => {
  const t = setup([{ say: "", actions: [{ type: "bash", command: "one" }], done: false }, { say: "", actions: [{ type: "bash", command: "two" }], done: false }, { say: "", actions: [{ type: "bash", command: "three" }], done: false }, { say: "ok", actions: [], done: true }], { max: 8, answer: () => "Allow for this session" });
  t.runner.perms.grantEverything();
  const runs = [[{ path: "a.txt", kind: "changed", before: "0", after: "1" }], [{ path: "a.txt", kind: "changed", before: "1", after: "2" }], []];
  let i = 0;
  t.runner.host.runCommand = async () => ({ status: 200, exit_code: 0, output: "out" + i, duration_ms: 1, changes: runs[i++] });
  await t.done(t.runner.start("go"));
  assert.equal(rowsOf(t).length, 1);
  rbtn(rowsOf(t)[0], "Undo").click();
  await sleep(40);
  assert.deepEqual(t.log.restored, [["a.txt", "0", "2"]], "the first text before, the last text now");
});

test("built: the panel is told the count when a task starts, as files change, and as rows are settled; while the task runs the bar is one line with Show", async () => {
  let text = "a = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (x) => ((text = x), { total: 1, accepted: 1 }),
    applyDirect: (d) => ((text = d.text), { total: 1, accepted: 1, rejected: 0, undo: () => true }),
  };
  globalThis.window.CompileandRun = () => {};
  const t = setup([{ say: "", actions: [{ type: "editor_write", text: "a = 2\n" }], done: false }, { say: "", actions: [{ type: "files_list" }], done: false }, { say: "ok", actions: [], done: true }], { editorText: () => text, answer: () => "Allow once" });
  const p = t.runner.start("change a");
  for (let k = 0; k < 300 && !t.log.changeCounts.includes(1); k++) await sleep(10);
  assert.match(t.review.textContent, /1 file changed so far/);
  assert.deepEqual(rowsOf(t), [], "while the task runs there are no Keep and Undo");
  assert.ok(t.review.querySelectorAll("button").find((b) => b.textContent === "Show in the editor"));
  await t.done(p);
  assert.equal(t.log.changeCounts[0], 0, "told 0 when the task starts");
  assert.equal(rowsOf(t).length, 1, "at the end the list has its Keep and Undo");
  assert.equal(t.review.querySelector(".cw-reviewbar__title").textContent, "Genie changed 1 file");
  rbtn(rowsOf(t)[0], "Keep").click();
  assert.equal(t.log.changeCounts[t.log.changeCounts.length - 1], 0);
});

test("built: a row opens its file in the editor with the changes marked, and Keep and Undo there are the same as in the bar", async () => {
  let text = "x = 1\n";
  globalThis.window.GenieReview = {
    proposeAsync: async (v) => ((text = v), { total: 1, accepted: 1 }),
    applyDirect: (d) => ((text = d.text), { total: 1, accepted: 1, rejected: 0, undo: () => true }),
  };
  globalThis.window.CompileandRun = () => {};
  const shown = [];
  globalThis.window.GenieChanges = { show: (o) => (shown.push(o), true), hide: () => shown.push("hidden") };
  const t = setup([{ say: "", actions: [{ type: "editor_write", text: "x = 2\ny = 5\n" }, { type: "bash", command: "make" }], done: false }, { say: "ok", actions: [], done: true }], { editorText: () => text, answer: () => "Allow once" });
  t.runner.perms.grantEverything();
  t.runner.host.runCommand = shellRun([{ path: "out/a.txt", kind: "changed", before: "a\n", after: "b\n", size: 2, undo: true }, { path: "gone.txt", kind: "deleted", before: "bye\n", size: 4, undo: true }]);
  await t.done(t.runner.start("do it"));
  assert.equal(rowsOf(t).length, 3);
  // the editor's own change: opened with its text before and after, and a position in the list
  t.review.querySelectorAll(".cw-reviewbar__path")[0].click();
  await sleep(20);
  assert.equal(shown[0].kind, "changed");
  assert.equal(shown[0].before, "x = 1\n");
  assert.equal(shown[0].after, "x = 2\ny = 5\n");
  assert.deepEqual([shown[0].index, shown[0].total], [1, 3]);
  assert.equal(shown[0].keepLabel, "Keep");
  // Keep in the editor's bar settles the row in the chat's bar
  assert.equal(await shown[0].onKeep(), "");
  assert.equal(rowsOf(t).length, 2);
  // a file deleted by a command: a read-only view, with Restore and Dismiss
  t.review.querySelectorAll(".cw-reviewbar__path").find((x) => /gone\.txt/.test(x.textContent)).click();
  await sleep(20);
  const d = shown[shown.length - 1];
  assert.deepEqual([d.kind, d.before, d.keepLabel, d.undoLabel], ["deleted", "bye\n", "Dismiss", "Restore"]);
  assert.equal(await d.onUndo(), "");
  assert.deepEqual(t.log.restored, [["gone.txt", "bye\n", null]]);
  assert.equal(rowsOf(t).length, 1);
  // the next changed file from the editor's bar
  const last = t.review.querySelectorAll(".cw-reviewbar__path")[0];
  last.click();
  await sleep(20);
  delete globalThis.window.GenieChanges;
});

test("built: six steps that change nothing and print nothing new pause the task, and Keep going carries on", async () => {
  const list = { say: "", actions: [{ type: "files_list" }], done: false };
  const t = setup([list, list, list, list, list, list, list, list, { say: "ok", actions: [], done: true }], {
    max: 12,
    answer: (title) => (/stuck/.test(title) ? "Keep going" : "Allow for this session"),
  });
  await t.done(t.runner.start("look around"));
  const asked = t.log.asked.join("\n");
  assert.match(asked, /Genie seems stuck \[Keep going\/Give a hint\/Stop\] -> Keep going/);
  assert.equal(t.log.requests.length, 9, "it went on after Keep going");
  assert.deepEqual(t.log.genieEvents.filter((e) => e.event === "stuck").length, 1);
  assert.equal(t.log.reports[0].outcome, "done");
});

test("built: in a long stretch, most of the steps used with nothing changed asks once; Stop ends the task, and with the usual few steps it does not ask", async () => {
  let n = 0;
  const run = { say: "", actions: [{ type: "bash", command: "date" }], done: false };
  const t = setup(Array(14).fill(run), { max: 15, answer: (title) => (/stuck/.test(title) ? "Stop" : "Allow for this session") });
  t.runner.perms.grantEverything();
  t.runner.host.runCommand = async () => ({ status: 200, exit_code: 0, output: "line " + ++n, duration_ms: 1, changes: [] });
  await t.done(t.runner.start("look at the date a lot"));
  assert.match(t.log.asked.join("\n"), /Genie seems stuck \[Keep going\/Give a hint\/Stop\] -> Stop/);
  assert.equal(t.log.requests.length, 12, "paused at step 12 of 15");
  assert.equal(t.log.reports[0].outcome, "stopped");
  // eight steps of eight, nothing changed: no card from this rule (the step limit has its own)
  let m = 0;
  const small = setup(Array(7).fill(run).concat([{ say: "ok", actions: [], done: true }]), { max: 8, answer: () => "Allow for this session" });
  small.runner.perms.grantEverything();
  small.runner.host.runCommand = async () => ({ status: 200, exit_code: 0, output: "out " + ++m, duration_ms: 1, changes: [] });
  await small.done(small.runner.start("run a few times"));
  assert.ok(!(small.log.asked || []).some((x) => /stuck/.test(x)), (small.log.asked || []).join("|"));
});

test("built: a task that changed nothing has no Undo", async () => {
  const t = setup([{ say: "It is a loop.", actions: [], done: true }]);
  await t.done(t.runner.start("explain"));
  assert.equal(t.messages.querySelector(".cw-agent__undo"), null);
});

// ---- streamed answers and native tool calls --------------------------------------------------

const sseOf = (text, usage) => {
  const json = JSON.stringify({ say: "Looking.", actions: [], done: true });
  const half = Math.floor(text.length / 2);
  const ev = (c) => "data: " + JSON.stringify({ choices: [{ delta: { content: c } }] }) + "\n\n";
  return [ev(text.slice(0, half)), ev(text.slice(half)), "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n", usage ? "data: " + JSON.stringify({ choices: [], usage }) + "\n\n" : "", "data: [DONE]\n\n"].filter(Boolean);
};

test("built: a streamed step is read as it comes, its words are shown while it is written and it is carried out as usual", async () => {
  const text = JSON.stringify({ say: "I will check the file.", actions: [{ type: "files_list" }], done: false });
  const t = setup([{ sse: sseOf(text, { prompt_tokens: 100, completion_tokens: 40 }) }, { say: "Done.", actions: [], done: true }], { stream: true, answer: () => "Allow for this session" });
  await t.done(t.runner.start("look"));
  assert.equal(t.log.requests[0].stream, true);
  assert.ok(t.log.said.includes("genie: I will check the file."), t.log.said.join(" | "));
  assert.equal(t.results(1).step_results[0].type, "files_list");
  assert.equal(t.messages.querySelectorAll(".cw-agent__live").length, 0, "the live words were left in the card");
  assert.equal(t.header(), "Finished");
});

test("built: a streamed answer that is empty, or only an error, ends the step with words and no live line is left", async () => {
  const t = setup([{ sse: ["data: " + JSON.stringify({ error: { message: "the host is busy" } }) + "\n\n", "data: [DONE]\n\n"] }], { stream: true });
  await t.done(t.runner.start("look"));
  assert.deepEqual(t.log.notes, ["the host is busy"]);
  assert.equal(t.messages.querySelectorAll(".cw-agent__live").length, 0);
});

test("built: without the switch the page does not ask for a stream", async () => {
  const t = setup([{ say: "ok", actions: [], done: true }]);
  await t.done(t.runner.start("look"));
  assert.equal(t.log.requests[0].stream, undefined);
});

test("built: a step answered as a call of the function is read like JSON written as text", async () => {
  const t = setup([{ toolCall: { say: "Via a call.", actions: [{ type: "files_list" }], done: false } }, { say: "Done.", actions: [], done: true }], { answer: () => "Allow for this session" });
  await t.done(t.runner.start("look"));
  assert.ok(t.log.said.includes("genie: Via a call."), t.log.said.join(" | "));
  assert.equal(t.results(1).step_results[0].type, "files_list");
  assert.deepEqual(t.log.notes, []);
});

test("built: editor_replace finds an old text that differs only in white space, names the nearest lines when it is missing, and asks for the whole file after two failures", async () => {
  const proposed = [];
  reviewing(proposed);
  const code = "def f():\n    return 1\n\ndef g():\n    return 2\n";
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_replace", old: "def f():\n  return 1", new: "def f():\n    return 10" }], done: false },
      { say: "", actions: [{ type: "editor_replace", old: "def h():", new: "x" }, { type: "editor_replace", old: "def k(a):", new: "y" }], done: false },
      { say: "ok", actions: [], done: true },
    ],
    { editorText: () => code, answer: () => "Allow once" }
  );
  await t.done(t.runner.start("change it"));
  assert.equal(proposed[0].text, "def f():\n    return 10\n\ndef g():\n    return 2\n", "the indentation of the model was not an obstacle");
  const r = t.results(2).step_results;
  assert.equal(r[0].status, "failed");
  assert.match(r[0].detail, /copy from them/);
  assert.match(r[0].detail, /1: def f\(\):|4: def g\(\):/);
  assert.match(r[1].detail, /WHOLE new file/);
});

test("built: a task is sent the chat before it, and the note that the editor is not what the chat was about", async () => {
  const t = setup([{ say: "ok", actions: [], done: true }], {
    chatBefore: () => "Earlier in this chat (for context only):\nUser: make a shop site\nGenie: I will create the files.",
    contextNote: () => "Note: this chat was about index.html (JavaScript), but the editor now has main.c (C).",
  });
  await t.done(t.runner.start("try again"));
  const first = t.log.requests[0].messages[0].content;
  assert.match(first, /^\[user-[^\]]*\] try again/);
  assert.match(first, /User: make a shop site/);
  assert.match(first, /editor now has main\.c \(C\)/);
  assert.ok(first.indexOf("try again") < first.indexOf("Earlier in this chat"), "the task comes first");
});

test("built: a task is sent what is true in the workspace, and a request too short to act on is told to ask first", async () => {
  const t = setup([{ say: "What do you want?", actions: [], done: true }], { terminal: "$ node a.js\nReferenceError: cart is not defined\n$ " });
  await t.done(t.runner.start("try again"));
  const first = t.log.requests[0].messages[0].content;
  assert.match(first, /Workspace now \(read just now from the page/);
  assert.match(first, /last error in the terminal: ReferenceError: cart is not defined/);
  assert.match(first, /ask the user ONE short question/);
  const t2 = setup([{ say: "ok", actions: [], done: true }], {});
  await t2.done(t2.runner.start("add a delete button to every product in the cart"));
  assert.ok(!/ONE short question/.test(t2.log.requests[0].messages[0].content), "a clear task is not asked about");
});

// ---- the agent in the Preview -----------------------------------------------------------------------------------------------

// A pane that answers like the real one (27-preview.js window.Preview), and keeps what it was asked.
function fakePreview(extra = {}) {
  const calls = [];
  const P = {
    calls,
    available: () => true,
    isOpen: () => true,
    state: () => ({ open: true, address: "shop/index.html", title: "Corner shop", plugins: { console: true, outline: true, viewport: true }, console: [{ level: "error", text: "boom" }], requests: [], events: [] }),
    logs: () => [{ level: "error", text: "boom (app.js:3)" }],
    requests: () => [{ method: "GET", url: "/missing.json", status: 404, ms: 12, err: "" }],
    call: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "target") return { ok: true, name: args.ref === "e9" ? "Send" : args.ref === "e4" ? "Password" : args.ref === "e7" ? "Outside" : "Add to cart", submits: args.ref === "e9", leaves: args.ref === "e7", href: "https://example.com/x", sensitive: args.ref === "e4", form: args.ref === "e9", disabled: false };
      if (cmd === "read") return { ok: true, title: "Corner shop", url: "/preview/t/f/shop/index.html", text: "h1 Corner shop\ne1 button \"Add to cart\"", parts: 1, more: false, scroll: { y: 0, max: 0, h: 600 } };
      if (cmd === "click") return { ok: true, url: "/p", title: "Corner shop", added: ["1 in the cart"], scroll: { y: 0, max: 0, h: 600 } };
      if (cmd === "eval") return { ok: true, value: "42" };
      return { ok: true };
    },
    busy: () => {},
    cancel: () => {},
    go: async () => ({ ok: true, address: "a.html", title: "A", loaded: true }),
    resize: (n) => ({ ok: true, size: n, width: 390, height: 844 }),
    ...extra,
  };
  globalThis.window.Preview = P;
  return P;
}

test("built: preview_read gives the page as text and asks nothing; preview_console gives the errors", async () => {
  const P = fakePreview();
  const t = setup([{ say: "", actions: [{ type: "preview_read" }, { type: "preview_console" }, { type: "preview_network" }], done: false }, { say: "ok", actions: [], done: true }], {});
  await t.done(t.runner.start("look at my page"));
  assert.equal(t.log.asked, undefined, "nothing was asked");
  const r = t.results(1).step_results;
  assert.match(r[0].output, /title: Corner shop\naddress: \/preview\/t\/f\/shop\/index\.html\nh1 Corner shop\ne1 button "Add to cart"/);
  assert.match(r[1].output, /error boom \(app\.js:3\)/);
  assert.match(r[2].output, /404 GET \/missing\.json/);
  assert.deepEqual(P.calls.map((c) => c[0]), ["read"]);
});

test("built: a click in the page is asked first, names the part, and says what changed", async () => {
  const P = fakePreview();
  const t = setup([{ say: "", actions: [{ type: "preview_click", ref: "e1" }], done: false }, { say: "ok", actions: [], done: true }], { answer: () => "Allow once" });
  await t.done(t.runner.start("add one to the cart"));
  assert.match(t.log.asked[0], /Genie wants to act in your Preview .*Allow once/);
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "done");
  assert.match(r.output, /now at \/p "Corner shop"\nnew text: 1 in the cart/);
  assert.deepEqual(P.calls.map((c) => c[0]), ["target", "click"]);
  assert.equal(P.calls[1][1].ref, "e1");
});

test("built: a password field is refused before any card, and nothing is typed", async () => {
  const P = fakePreview();
  const t = setup([{ say: "", actions: [{ type: "preview_type", ref: "e4", text: "secret" }], done: false }, { say: "ok", actions: [], done: true }], { answer: () => "Allow once" });
  await t.done(t.runner.start("log in"));
  assert.equal(t.log.asked, undefined, "no card for a field that is refused");
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "failed");
  assert.match(r.detail, /password or card field/);
  assert.ok(!P.calls.some((c) => c[0] === "type"));
});

test("built: sending a form is asked every time, even when acting in the Preview was allowed for the session", async () => {
  const P = fakePreview();
  const t = setup(
    [
      { say: "", actions: [{ type: "preview_click", ref: "e1" }, { type: "preview_click", ref: "e9" }], done: false },
      { say: "", actions: [{ type: "preview_click", ref: "e9" }], done: false },
      { say: "ok", actions: [], done: true },
    ],
    { answer: (title, labels) => (labels.includes("Allow for this session") ? "Allow for this session" : "Send it") }
  );
  await t.done(t.runner.start("send the form twice"));
  const asked = t.log.asked.join("\n");
  assert.equal((asked.match(/act in your Preview/g) || []).length, 1, "the kind was asked once");
  assert.equal((asked.match(/send a form in your Preview/g) || []).length, 2, "the form was asked each time");
  assert.equal(P.calls.filter((c) => c[0] === "click").length, 3);
});

test("built: a form that is not allowed to be sent is not sent", async () => {
  const P = fakePreview();
  const t = setup([{ say: "", actions: [{ type: "preview_click", ref: "e9" }], done: false }, { say: "ok", actions: [], done: true }], { answer: (title, labels) => (labels.includes("Allow once") ? "Allow once" : "Do not send") });
  await t.done(t.runner.start("send it"));
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "denied");
  assert.ok(!P.calls.some((c) => c[0] === "click"));
});

test("built: a link that leaves the workspace is asked about, and followed only when the user says so", async () => {
  const P = fakePreview();
  const t = setup([{ say: "", actions: [{ type: "preview_click", ref: "e7" }], done: false }, { say: "ok", actions: [], done: true }], { answer: (title, labels) => (labels.includes("Allow once") ? "Allow once" : "Follow it") });
  await t.done(t.runner.start("click the outside link"));
  assert.match(t.log.asked.join("\n"), /follow a link out of your workspace/);
  const click = P.calls.find((c) => c[0] === "click");
  assert.equal(click[1].allowLeave, true);
});

test("built: an admin can switch off acting in the Preview; reading stays", async () => {
  const P = fakePreview();
  globalThis.window.site_settings = { previewAgentOff: true };
  const t = setup([{ say: "", actions: [{ type: "preview_click", ref: "e1" }, { type: "preview_read" }], done: false }, { say: "ok", actions: [], done: true }], { answer: () => "Allow once" });
  await t.done(t.runner.start("click it"));
  delete globalThis.window.site_settings;
  assert.equal(t.log.asked, undefined);
  const r = t.results(1).step_results;
  assert.equal(r[0].status, "failed");
  assert.match(r[0].detail, /admin switched off Genie acting in the Preview/);
  assert.equal(r[1].status, "done");
  assert.ok(!P.calls.some((c) => c[0] === "click"));
});

test("built: what the user switched off in the Preview is not read", async () => {
  fakePreview({ state: () => ({ open: true, address: "a.html", plugins: { console: false, outline: true } }) });
  const t = setup([{ say: "", actions: [{ type: "preview_console" }, { type: "preview_network" }], done: false }, { say: "ok", actions: [], done: true }], {});
  await t.done(t.runner.start("what is in the console"));
  const r = t.results(1).step_results;
  assert.equal(r[0].status, "failed");
  assert.match(r[0].detail, /turned the Console of the Preview off/);
  assert.equal(r[1].status, "failed");
});

test("built: a task may use the Preview page 30 times; the 31st is left out and says so", async () => {
  fakePreview();
  const steps = [];
  for (let i = 0; i < 11; i++) steps.push({ say: "", actions: [{ type: "preview_read" }, { type: "preview_read" }, { type: "preview_read" }], done: false });
  steps.push({ say: "ok", actions: [], done: true });
  // eleven steps that read the same page again: the task is paused as one that changes nothing, and Keep going carries it on
  const t = setup(steps, { max: 14, answer: (title) => (/stuck/.test(title) ? "Keep going" : "Allow for this session") });
  await t.done(t.runner.start("read it a lot"));
  const last = t.results(11).step_results; // the 11th step: reads 31, 32, 33
  assert.ok(last.every((r) => r.status === "failed" && /30 times/.test(r.detail)), JSON.stringify(last));
  const before = t.results(10).step_results; // the 10th step: reads 28, 29, 30
  assert.ok(before.every((r) => r.status === "done"));
});

test("built: reading the console after a change of a web page is its check", async () => {
  fakePreview();
  const proposed = [];
  globalThis.window.GenieReview = { applyDirect: () => ({ total: 1, accepted: 1, rejected: 0, undo: () => true }), proposeAsync: async (text) => { proposed.push(text); return { total: 1, accepted: 1 }; } };
  const t = setup(
    [
      { say: "", actions: [{ type: "editor_write", text: "<h1>x</h1>" }], done: false },
      { say: "", actions: [{ type: "preview_console" }], done: false },
      { say: "done", actions: [], done: true },
    ],
    { answer: () => "Allow once", editorText: () => "" }
  );
  await t.done(t.runner.start("make a page"));
  // the step that said done was not sent back: the console had been read after the change
  assert.equal(t.log.requests.length, 3);
});

test("built: a part that is not on the page now says why on the step line and tells the model to read again", async () => {
  fakePreview({ call: async (cmd) => (cmd === "target" ? { ok: false, why: "renamed", error: 'e1 is not on the page now: it was called "Fire" and the same kind of part at that place is now called "Fire (3)". Read the page again.' } : { ok: true }) });
  const t = setup([{ say: "", actions: [{ type: "preview_click", ref: "e1" }], done: false }, { say: "ok", actions: [], done: true }], { answer: () => "Allow once" });
  await t.done(t.runner.start("click it"));
  assert.equal(t.log.asked, undefined, "no card for a part that is not there");
  const r = t.results(1).step_results[0];
  assert.equal(r.status, "failed");
  assert.match(r.detail, /it was called "Fire" and .* now called "Fire \(3\)"/, "the bridge's own reason reaches the model");
  assert.match(t.steps().join("\n"), /Clicking e1 in the Preview page: e1 is not on the page now/);
});
