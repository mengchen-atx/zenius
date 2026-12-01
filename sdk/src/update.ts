// `zenius update offer <x.y.z>` and `zenius update withdraw`: the installer's
// waiter, which installs a published release at the user's next quit of Zen,
// offers that release in zenius's update prompt while Zen runs, and takes the
// prompt back when it stops waiting. The runtime shows the prompt only for
// the release the waiter names in its home's update/pending.json. Left out of
// usage(), the Skill and the guide: agents have no use for it.
//
// Exit 0: done, with one line on stdout ("shown: prompt" or "shown: badge";
// "removed: true" or "removed: false"). Exit 1: an error, "<code>: <message>"
// on stderr. Exit 2: a usage error. Exit 3: the running zenius has no update
// prompt (older than 0.1.15), so the waiter waits for the user's quit.

import { ZeniusError } from "./errors.ts";
import { instanceName, socketPath } from "./instance.ts";
import { writeStderr, writeStdout } from "./output.ts";
import { RpcClient } from "./rpc.ts";

export const UPDATE_USAGE = `Usage: zenius update offer <x.y.z> [--instance <name>]
       zenius update withdraw [--instance <name>]

For the installer's waiter: offer the release it waits to install in zenius's
update prompt in Zen, or take the prompt back. Exit 0: done. Exit 1: an error.
Exit 2: a usage error. Exit 3: the running zenius has no update prompt.
`;

const CALL_TIMEOUT_MS = 30_000;

function usage(message: string): number {
  writeStderr(`zenius update: ${message}\n\n${UPDATE_USAGE}`);
  return 2;
}

const firstLine = (text: string) => text.split("\n")[0];

export async function updateCommand(rest: string[], instanceFlag: string | undefined): Promise<number> {
  if (rest.length === 1 && (rest[0] === "-h" || rest[0] === "--help")) {
    writeStdout(UPDATE_USAGE);
    return 0;
  }
  const [verb, ...args] = rest;
  if (verb === "offer") {
    if (args.length !== 1 || !/^\d+\.\d+\.\d+$/.test(args[0]!)) return usage("offer takes one version, x.y.z");
  } else if (verb === "withdraw") {
    if (args.length !== 0) return usage("withdraw takes no arguments");
  } else {
    return usage(verb === undefined ? "it needs offer or withdraw" : `unknown verb ${JSON.stringify(verb)}`);
  }
  const instance = instanceName(instanceFlag);
  const client = new RpcClient({ socketPath: socketPath(instance), instance });
  const options = { op: `zenius update ${verb}`, safetyTimeoutMs: CALL_TIMEOUT_MS, quiet: true };
  try {
    if (verb === "offer") {
      const result = await client.call<{ shown: string }>("update.offer", { version: args[0] }, options);
      writeStdout(`shown: ${result.shown}\n`);
    } else {
      const result = await client.call<{ removed: boolean }>("update.withdraw", {}, options);
      writeStdout(`removed: ${result.removed}\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof ZeniusError) {
      // An older runtime doesn't know the method: not an error to the waiter.
      if (error.code === "ZEN_UNSUPPORTED") {
        writeStderr(`zenius update ${verb}: the running zenius has no update prompt (ZEN_UNSUPPORTED)\n`);
        return 3;
      }
      writeStderr(`${error.code}: ${firstLine(error.message)}\n`);
      return 1;
    }
    throw error;
  } finally {
    client.close();
  }
}
