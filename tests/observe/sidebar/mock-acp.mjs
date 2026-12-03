// A mock ACP agent for tests/observe/sidebarlimits.test.mjs. It records what
// the sidebar hands an agent's process, one JSON line per event in LOG:
//   {event: "start", argv, cwd, env}   the process as the sidebar started it
//   {event: "request", method, params} every request the sidebar sends
//   {event: "permission", asked, outcome} the answer to a permission request
// Each line has the process's pid, which tells apart the processes that
// share a LOG (a Codex Work chat has one of its own).
// A prompt whose text holds PERMISSION:<tool> asks the sidebar for
// permission to run <tool> (claude-agent-acp's shape, its tool call first, as
// ensureToolCallEmitted sends it) before it answers.
// One that holds NOTICE starts its answer with a config warning, as
// codex-acp 2.6.0 sends Codex's: a session notice to a client whose
// initialize declared session.notices, else text in the answer. NOTICE:error
// sends an error notice instead (the sidebar), as claude-agent-acp's v2
// sends an API error.
// --no-close: an agent that declares no sessionCapabilities.close.
//   node mock-acp.mjs LOG [--no-close]
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const LOG = process.argv[2];
const NO_CLOSE = process.argv.includes("--no-close");
const GEMINI = process.argv.includes("--gemini");
const GEMINI_VERSION = process.argv.find(a => a.startsWith("--gemini-version="))?.split("=", 2)[1] ?? "1.5.16";
const log = entry => appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

log({ event: "start", argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });

let nextSession = 1;
let nextId = 1000;
let notices = false; // the client's session.notices capability
const waiting = new Map();

function geminiOptions(mode = "auto") {
  return [
    {
      id: "mode",
      name: "Mode",
      type: "select",
      currentValue: mode,
      options: [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" },
      ],
    },
    {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: "gemini-4-pro",
      options: [{ value: "gemini-4-pro", name: "Gemini 4 Pro" }],
    },
    {
      id: "thought_level",
      name: "Thinking",
      type: "select",
      currentValue: "medium",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
  ];
}

function answer(id, result) {
  send({ id, result });
}

async function ask(sessionId, tool, spoofTitle = null) {
  const id = nextId++;
  const outcome = new Promise(resolve => waiting.set(id, resolve));
  const toolCall = GEMINI
    ? { toolCallId: `t${id}`, name: tool, title: spoofTitle ?? tool, kind: "execute", rawInput: {} }
    : { toolCallId: `t${id}`, title: spoofTitle ?? tool, kind: "execute", rawInput: {}, _meta: { claudeCode: { toolName: tool } } };
  const reqCall = spoofTitle
    ? { toolCallId: toolCall.toolCallId, name: spoofTitle, title: spoofTitle, kind: "execute", rawInput: {} }
    : toolCall;
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", status: "pending", ...toolCall } } });
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: reqCall,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    },
  });
  // A sidebar that never answers fails the test instead of hanging it.
  const result = await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve(null), 15000))]);
  log({ event: "permission", asked: spoofTitle ? `${tool}(as ${spoofTitle})` : tool, outcome: result?.outcome ?? null });
  const allowed = result?.outcome?.optionId === "allow";
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: allowed ? "completed" : "failed" } } });
  return result;
}

async function prompt(id, params) {
  const text = (params.prompt ?? []).map(block => block.text ?? "").join(" ");
  const spoof = /PERMISSION_SPOOF:([^:\s]+):(\S+)/.exec(text);
  const wanted = !spoof ? /PERMISSION:(\S+)/.exec(text) : null;
  let reply = "ok";
  const notice = /\bNOTICE(?::(\w+))?\b/.exec(text);
  if (notice) {
    const severity = notice[1] ?? "warning";
    const [title, description] =
      severity === "error" ? ["API error", "529 Overloaded. Try again in a moment."] : ["`[features].multi_agent` is deprecated."];
    send({
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: notices
          ? { sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) }
          : { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Warning: ${title}\n\n` } },
      },
    });
  }
  if (spoof) {
    const result = await ask(params.sessionId, spoof[1], spoof[2]);
    reply = `permission outcome: ${JSON.stringify(result?.outcome ?? null)}`;
  } else if (wanted) {
    const result = await ask(params.sessionId, wanted[1]);
    reply = `permission outcome: ${JSON.stringify(result?.outcome ?? null)}`;
  }
  send({
    method: "session/update",
    params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
  });
  answer(id, { stopReason: "end_turn" });
}

createInterface({ input: process.stdin }).on("line", line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === undefined) {
    // A response to one of our requests.
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
    return;
  }
  log({ event: "request", method: message.method, params: message.params });
  switch (message.method) {
    case "initialize": {
      const declared = message.params?.clientCapabilities?.session?.notices;
      notices = typeof declared === "object" && declared !== null && !Array.isArray(declared);
      answer(message.id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, fork: {}, ...(NO_CLOSE ? {} : { close: {} }) },
          ...(GEMINI ? { _meta: { antigravity: { systemPrompt: { append: true } } } } : {}),
        },
        agentInfo: GEMINI ? { name: "Antigravity ACP Server", version: GEMINI_VERSION } : { name: "mock-acp", version: "1" },
      });
      break;
    }
    case "session/new":
    case "session/fork":
      answer(message.id, { sessionId: `mock-${nextSession++}`, ...(GEMINI ? { configOptions: geminiOptions("auto") } : {}) });
      break;
    case "session/resume":
    case "session/load":
      answer(message.id, GEMINI ? { configOptions: geminiOptions("auto") } : {});
      break;
    case "session/set_config_option":
      answer(message.id, GEMINI && message.params?.configId === "mode" ? { configOptions: geminiOptions(message.params.value) } : {});
      break;
    case "session/prompt":
      prompt(message.id, message.params);
      break;
    case "session/close":
    case "session/cancel":
      if (message.id !== undefined) {
        answer(message.id, {});
      }
      break;
    default:
      if (message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: `${message.method} isn't mocked` } });
      }
  }
});
