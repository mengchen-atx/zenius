/* Agent Sidebar: the agents it offers when the user has no config.json of
 * their own, so a fresh install offers an agent from the start.
 *
 * zenius's installer puts the two ACP adapters in ~/.zenius/agents, pinned
 * by runtime/agents/package-lock.json (npm ci --omit=dev --omit=optional
 * --ignore-scripts), with `node` there a link to the user's Node 22.3 or
 * later. The adapters run the user's own CLIs, so the user's sign-in and
 * version apply: claude-agent-acp through CLAUDE_CODE_EXECUTABLE, codex-acp
 * through CODEX_PATH (which also turns on its lean settings). The SDKs'
 * bundled CLIs are optional packages the installer leaves out, so an agent
 * whose CLI isn't found isn't offered.
 *
 * Gemini is the user's own Antigravity CLI, agy, which is its own ACP server:
 * offered wherever agy is found, with no adapter of zenius's, and never
 * among the agents the no-agent line asks the user to install.
 *
 * AgentService.loadConfig uses these only when the user's own config.json
 * doesn't exist and uc.agent-sidebar.config is unset ("builtin" asks for
 * them in tests): a config of the user's own always wins, one that can't be
 * read fails as before, and so does a missing path the pref names, so a
 * test's or a dev Zen's never runs the user's Claude Code. Nothing here
 * writes a file. A Zen started from the Dock has a
 * bare PATH, so every command is an absolute path, and the agent's PATH puts
 * Node's folder and the CLI's first.
 */

/** Test-only: the adapters' folder instead of ~/.zenius/agents. */
const PREF_ROOT = "uc.agent-sidebar.builtin-root";
/** Test-only: the folders to look in for the CLIs, ":"-separated, instead of the usual ones. */
const PREF_SEARCH = "uc.agent-sidebar.builtin-search";

const AGENTS = [
  {
    id: "claude",
    name: "Claude Code",
    cli: "claude",
    variable: "CLAUDE_CODE_EXECUTABLE",
    adapter: ["node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"],
  },
  {
    id: "codex",
    name: "Codex",
    cli: "codex",
    variable: "CODEX_PATH",
    adapter: ["node_modules", "@agentclientprotocol", "codex-acp", "dist", "index.js"],
  },
];

/** Gemini: agy's ACP server, with the arguments zenius gives it at each
 * start (workspace.sys.mjs, geminiArguments). */
const GEMINI = { id: "gemini", name: "Gemini", cli: "agy" };

/**
 * Each vendor's install command, the first its own docs give, for the line
 * that says no agent can run. Both installers put the CLI in ~/.local/bin,
 * searchFolders' first folder (Codex's in $CODEX_INSTALL_DIR if that's
 * set), and neither needs npm. Codex's is `| sh`, as its docs have it.
 */
export const INSTALL_COMMANDS = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
};

/**
 * Each built-in agent's command, which the user runs once in Terminal to
 * sign in: the panel shows it as code where the line names it (panel.js,
 * fillNoAgent).
 */
export const CLI_NAMES = AGENTS.map(spec => spec.cli);

/** Each built-in agent's name by its id: "Claude Code", "Codex", "Gemini". */
export const AGENT_NAMES = Object.fromEntries([...AGENTS, GEMINI].map(spec => [spec.id, spec.name]));

/** Where the system's own commands are, after the agent's folders. */
const SYSTEM_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

function home() {
  return Services.dirsvc.get("Home", Ci.nsIFile).path;
}

/** The adapters' folder: ~/.zenius/agents. */
export function agentsFolder() {
  return Services.prefs.getStringPref(PREF_ROOT, "") || PathUtils.join(home(), ".zenius", "agents");
}

/** `~/…` for a path in the home folder, as the user would type it. */
function tilde(path) {
  const h = home();
  return path === h || path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}

/** Whether `path` is a file anyone may run, through a link too (a dangling one isn't). */
async function runnable(path) {
  try {
    const info = await IOUtils.stat(path);
    return info.type === "regular" && (info.permissions & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** The folders where the agents' installers put their command, in order. */
async function searchFolders() {
  const set = Services.prefs.getStringPref(PREF_SEARCH, "");
  if (set) {
    return set.split(":").filter(Boolean);
  }
  const h = home();
  // npm's global folder under each nvm Node, the newest first.
  let nvm = [];
  try {
    const versions = PathUtils.join(h, ".nvm", "versions", "node");
    nvm = (await IOUtils.getChildren(versions))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .map(dir => PathUtils.join(dir, "bin"));
  } catch {}
  const fromPath = (Services.env.get("PATH") || "").split(":").filter(dir => dir.startsWith("/"));
  return [
    ...new Set([
      // Claude Code's own installer, and its older local install.
      PathUtils.join(h, ".local", "bin"),
      PathUtils.join(h, ".claude", "local"),
      // Homebrew, and npm's global folder with Homebrew's or the system's Node.
      "/opt/homebrew/bin",
      "/usr/local/bin",
      PathUtils.join(h, ".npm-global", "bin"),
      PathUtils.join(h, ".volta", "bin"),
      PathUtils.join(h, ".bun", "bin"),
      ...nvm,
      ...fromPath,
    ]),
  ];
}

async function findCommand(name, folders) {
  for (const dir of folders) {
    const path = PathUtils.join(dir, name);
    if (await runnable(path)) {
      return path;
    }
  }
  return null;
}

/** The folder Node's link points into, for the agent's PATH (an npm-installed CLI runs `env node`). */
function realFolder(path) {
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    file.normalize();
    return file.parent?.path ?? null;
  } catch {
    return null;
  }
}

/**
 * The agents this machine can run without a config.json, as config.json
 * would name them, and what's missing.
 *
 * - config: `{default, agents}` (the shape AgentService reads), or null when
 *   none can run;
 * - found: per agent, its CLI and adapter (null where missing; Gemini has
 *   none);
 * - missing: one line saying what's missing when none can run, else null,
 *   for doctor and errors;
 * - lines: the same as the panel lays it out (panel.js, fillNoAgent), each
 *   install command on a line of its own: `{text}`, or `{name, command}`;
 * - folder: the adapters' folder.
 *
 * @returns {Promise<{config: object|null, found: Record<string, {cli: string|null, adapter: string|null}>, node: string|null, missing: string|null, lines: object[]|null, folder: string}>}
 */
export async function builtinAgents() {
  const folder = agentsFolder();
  const node = PathUtils.join(folder, "node");
  const hasNode = await runnable(node);
  const folders = await searchFolders();
  const agents = {};
  const found = {};
  for (const spec of AGENTS) {
    const cli = await findCommand(spec.cli, folders);
    const adapter = PathUtils.join(folder, ...spec.adapter);
    const hasAdapter = await IOUtils.exists(adapter).catch(() => false);
    found[spec.id] = { cli, adapter: hasAdapter ? adapter : null };
    if (cli && hasAdapter && hasNode) {
      const path = [folder, realFolder(node), PathUtils.parent(cli), ...SYSTEM_PATH].filter(Boolean);
      agents[spec.id] = {
        name: spec.name,
        command: node,
        args: [adapter],
        env: { [spec.variable]: cli, PATH: [...new Set(path)].join(":") },
      };
    }
  }
  // agy is its own ACP server: no adapter of zenius's (sidebarstatus reports none).
  const gemini = await findCommand(GEMINI.cli, folders);
  found[GEMINI.id] = { cli: gemini };
  if (gemini) {
    const path = [PathUtils.parent(gemini), ...SYSTEM_PATH];
    agents[GEMINI.id] = { name: GEMINI.name, command: gemini, args: ["acp"], env: { PATH: [...new Set(path)].join(":") } };
  }
  const ids = Object.keys(agents);
  if (ids.length) {
    return { config: { default: ids[0], agents }, found, node: hasNode ? node : null, missing: null, lines: null, folder };
  }
  // What the user can do about each missing piece: the CLI, then zenius's
  // own install.
  const withCli = AGENTS.filter(spec => found[spec.id].cli);
  let installer = null;
  if (!AGENTS.some(spec => found[spec.id].adapter)) {
    installer = `run zenius's installer again, for its agent adapters in ${tilde(folder)}`;
  } else if (!hasNode) {
    installer = `run zenius's installer again, since its link to Node (${tilde(node)}) is missing or broken`;
  } else if (withCli.length) {
    // A CLI, and adapters, but not that CLI's.
    installer = `run zenius's installer again, for the adapter of ${withCli.map(spec => spec.name).join(" and ")} in ${tilde(folder)}`;
  }
  const signIn = `run ${CLI_NAMES.join(" or ")} there to sign in`;
  // Only the CLI: the sidebar looks again (AgentService.refreshAgents), so
  // the user needn't restart Zen, which zenius never asks.
  const noRestart = !withCli.length && !installer ? " The sidebar finds it without a restart." : "";
  const capital = text => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  const parts = [!withCli.length && `install Claude Code (${INSTALL_COMMANDS.claude}) or Codex (${INSTALL_COMMANDS.codex}) in Terminal, then ${signIn}`, installer].filter(Boolean);
  const missing = `No agent found. ${capital(parts.join("; "))}.${noRestart}`;
  const lines = withCli.length
    ? [{ text: missing }]
    : [
        { text: "No agent found. Install one in Terminal:" },
        ...AGENTS.map(spec => ({ name: spec.name, command: INSTALL_COMMANDS[spec.id] })),
        { text: `Then ${signIn}.${noRestart}` },
        ...(installer ? [{ text: `${capital(installer)}.` }] : []),
      ];
  return { config: null, found, node: hasNode ? node : null, missing, lines, folder };
}
