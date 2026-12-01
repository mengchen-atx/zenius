// `zenius update`, the installer's waiter's command, against the mock runtime:
// what it asks, what it prints, its exits (3 when the runtime has no update
// prompt), and that agents' help and the Skill never mention it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

import { UPDATE_USAGE } from "../src/update.ts";
import { runCli } from "./helpers.ts";
import { MockError, MockRuntime } from "./mock-runtime.ts";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

let mock: MockRuntime;
before(async () => {
  mock = await new MockRuntime().start();
});
after(async () => {
  await mock.stop();
});

const update = (args: string[], socketPath = mock.socketPath) => runCli(["update", ...args], { socketPath, timeoutMs: 30_000 });
const asked = (method: string) => mock.requests.filter((request) => request.method === method);

describe("zenius update", () => {
  it("offer asks update.offer with the version and prints what shows", async () => {
    mock.handle("update.offer", async (params) => ({ shown: params.version === "9.9.9" ? "prompt" : "badge" }));
    const result = await update(["offer", "9.9.9"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "shown: prompt\n");
    assert.deepEqual(asked("update.offer").at(-1)!.params, { version: "9.9.9" });
    const badge = await update(["offer", "9.9.8"]);
    assert.equal(badge.stdout, "shown: badge\n");
  });

  it("withdraw asks update.withdraw and prints whether anything was up", async () => {
    mock.handle("update.withdraw", async () => ({ removed: true }));
    const result = await update(["withdraw"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "removed: true\n");
    assert.deepEqual(asked("update.withdraw").at(-1)!.params, {});
  });

  it("a refusal exits 1 with its code and first line; a runtime without the prompt exits 3", async () => {
    mock.handle("update.offer", async () => {
      throw new MockError("ZEN_INVALID_ARGUMENT", "the installer isn't waiting to install 9.9.9");
    });
    const refused = await update(["offer", "9.9.9"]);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^ZEN_INVALID_ARGUMENT: zenius update offer: the installer isn't waiting to install 9\.9\.9\n$/);
    const old = new MockRuntime();
    await old.start();
    try {
      const result = await update(["offer", "9.9.9"], old.socketPath);
      assert.equal(result.code, 3, result.stderr);
      assert.equal(result.stderr, "zenius update offer: the running zenius has no update prompt (ZEN_UNSUPPORTED)\n");
    } finally {
      await old.stop();
    }
  });

  it("usage errors exit 2, --help exits 0, and no Zen at all exits 1", async () => {
    for (const args of [[], ["offer"], ["offer", "1.2"], ["offer", "v1.2.3"], ["offer", "1.2.3", "4.5.6"], ["withdraw", "now"], ["install"]]) {
      const result = await update(args);
      assert.equal(result.code, 2, `${JSON.stringify(args)}: ${result.stderr}`);
      assert.match(result.stderr, /^zenius update: .+\n\nUsage: zenius update offer <x\.y\.z>/);
    }
    const help = await update(["--help"]);
    assert.equal(help.code, 0);
    assert.equal(help.stdout, UPDATE_USAGE);
    const unreachable = await update(["withdraw"], join(mock.dir, "nobody.sock"));
    assert.equal(unreachable.code, 1);
    assert.match(unreachable.stderr, /^ZEN_BROWSER_UNAVAILABLE: zenius update withdraw: /);
  });

  it("stays out of zenius --help, zenius help, the Skill and the agents' guide", async () => {
    const named = /zenius update|update\.(offer|withdraw)/;
    for (const args of [["--help"], ["help"], ["help", "errors"], ["skill"]]) {
      const result = await runCli(args);
      assert.equal(result.code, 0, result.stderr);
      assert.doesNotMatch(result.stdout, named, `zenius ${args.join(" ")}`);
    }
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
    for (const file of files(join(REPO, "skill"))) assert.doesNotMatch(readFileSync(file, "utf8"), named, file);
  });
});
