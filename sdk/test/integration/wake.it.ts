// Issue #5: after a hand-off, a terminal agent waits for the user's Resume
// agent with `zenius wait`, as the guide's "User control" says for its host.
// Two stand-in hosts drive the real CLI against the suite's dev Zen:
// - one that hears a background command's exit, as Claude Code does: it
//   starts the wait, ends its turn, and the wait's exit starts its next one;
// - one that doesn't, as Codex and agy: it keeps its turn on the wait,
//   polling it with no input until it exits, within the guide's bound
//   (--timeout). Past the bound it ends its turn and asks the user for a
//   message after Resume agent; at that message it runs the wait again,
//   which ends at once.
// The bound here is a few seconds, not the guide's 900: the code path is the
// same, and skill.test.ts checks the guide's number against the guidance's.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runCli, type CliResult } from "../helpers.ts";
import { unique, useContext, zeniusJson } from "./context.ts";

const context = useContext();

/** The bound the polling host's waits get here, in seconds. */
const BOUND_S = 3;
/** How often the polling host looks at its wait, as Codex's write_stdin with no input does. */
const POLL_MS = 250;

type Ended = CliResult & { afterMs: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const chrome = (code: string, arg: unknown) => context.rpc.call("dev.evalChrome", { code, arg });

/** A task handed to the user, as an agent's script hands it: its id. */
async function handedOff(what: string): Promise<number> {
  return Number(
    await zeniusJson(
      context,
      `const task = await taskSpace(${JSON.stringify(unique(`it wake ${what}`))});
await task.page("p1").goto(${JSON.stringify(`${context.base}/`)});
await task.handOff({ message: "Sign in, then press Resume agent" });
console.log(task.spaceId);`,
    ),
  );
}

/** The user's Resume agent, as the UI's panel presses it (api.it.ts). */
const resumeAgent = (space: number) =>
  chrome(
    `const s = ctx.spaces.get(arg);
     await ctx.service.beforeHandBack(s);
     ctx.spaces.setOwnership(s, "agent", { source: "user" });
     return true;`,
    space,
  );

/** `zenius wait`, started as a host starts a background command: its end, and a look at it that never blocks. */
function startWait(space: number, timeoutS?: number): { result: Promise<Ended>; poll: () => Ended | undefined } {
  const args = ["wait", "--instance", context.instance, String(space), ...(timeoutS === undefined ? [] : ["--timeout", String(timeoutS)])];
  const started = Date.now();
  let ended: Ended | undefined;
  const result = runCli(args, { timeoutMs: 120_000 }).then((r) => (ended = { ...r, afterMs: Date.now() - started }));
  return { result, poll: () => ended };
}

/** The agent's next turn: it takes the task over, as the wait's line says, and finishes it. */
async function goesOn(space: number): Promise<void> {
  const ownership = await zeniusJson(
    context,
    `const task = await takeOverTaskSpace(${space});
const ownership = task.ownership;
await task.finish({ keep: [] });
console.log(JSON.stringify(ownership));`,
  );
  assert.equal(ownership, "agent");
}

const handedBack = (space: number) => `Task ${space} is yours again: the user handed it back. Take it over with takeOverTaskSpace(${space}) and go on.\n`;

describe("the wait for Resume agent, by host (issue #5)", () => {
  it("a host that hears a background command's exit: the wait outlasts a held turn's bound, and its exit at Resume agent starts the agent's next turn", async () => {
    const id = await handedOff("hears");
    const wait = startWait(id);
    // The agent's turn has ended, and the user takes longer than a held turn would wait.
    await sleep(BOUND_S * 1000 + 500);
    assert.equal(wait.poll(), undefined, "the wait still runs");
    await resumeAgent(id);
    const ended = await wait.result;
    assert.equal(ended.code, 0, ended.stderr);
    assert.equal(ended.stdout, handedBack(id));
    await goesOn(id);
  });

  it("a host that polls, within the bound: a poll after Resume agent finds the wait ended with 0, in the same turn", async () => {
    const id = await handedOff("polls");
    const wait = startWait(id, BOUND_S);
    let ended: Ended | undefined;
    // The held turn: look at the wait, with no input, until it ends.
    for (let polls = 0; !(ended = wait.poll()); polls++) {
      if (polls === 4) await resumeAgent(id);
      await sleep(POLL_MS);
    }
    assert.equal(ended.code, 0, ended.stderr);
    assert.equal(ended.stdout, handedBack(id));
    assert.ok(ended.afterMs < BOUND_S * 1000, `it ended after ${ended.afterMs} ms, within the bound`);
    await goesOn(id);
  });

  it("a host that polls, past the bound: the wait exits 4 and says to end the turn and ask for a message; after Resume agent, that message's turn runs the wait again, which ends at once", async () => {
    const id = await handedOff("bound");
    const wait = startWait(id, BOUND_S);
    let ended: Ended | undefined;
    while (!(ended = wait.poll())) await sleep(POLL_MS);
    assert.equal(ended.code, 4, ended.stderr);
    assert.ok(ended.afterMs >= BOUND_S * 1000, `it ended after ${ended.afterMs} ms`);
    assert.equal(
      ended.stderr,
      `zenius wait: task ${id} is still the user's after ${BOUND_S} s. End your turn, and ask the user to send you a message once they've given it back in Zen; then run zenius wait ${id} again, which ends at once if they have.\n`,
    );
    // The turn has ended. The user presses Resume agent, then sends the message.
    await resumeAgent(id);
    const next = await startWait(id, BOUND_S).result;
    assert.equal(next.code, 0, next.stderr);
    assert.equal(next.stdout, handedBack(id));
    assert.ok(next.afterMs < 2000, `it ended after ${next.afterMs} ms, at once`);
    await goesOn(id);
  });
});
