import { it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as mux from "../pi-extension/subagents/mux.ts";

const caller = "block:00000000-0000-0000-0000-000000000001";
const child = "block:00000000-0000-0000-0000-000000000002";
const flags = ["--autostart=false", "--timeout=2s"];
const block = ["-s", child, "-b", child];
const missing = `Error: block target "${child}" not found`;
const scopedMissing = `${missing}: session scope: no open block has ID "${child}"`;

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "mux-rex-'fake-"));
  const log = join(dir, "rex.log");
  writeFileSync(log, "");
  writeFileSync(join(dir, "rex"), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const op = args[2];
const env = process.env;
const stdin = op === 'send' ? fs.readFileSync(0, 'utf8') : undefined;
fs.appendFileSync(env.FAKE_LOG, JSON.stringify({args, stdin}) + '\\n');
if (env.FAKE_FAIL === op) {
  process.stderr.write(env.FAKE_STDERR + '\\n');
  process.exit(Number(env.FAKE_STATUS));
}
if (op === 'whoami') process.stdout.write(env.FAKE_WHOAMI);
if (op === 'window') process.stdout.write(env.FAKE_CREATE);
if (op === 'capture') {
  if (env.FAKE_TIMEOUT) {
    fs.writeFileSync(env.FAKE_TIMEOUT + '.pid', String(process.pid));
    const stop = setInterval(() => {
      if (fs.existsSync(env.FAKE_TIMEOUT + '.stop')) process.exit(0);
    }, 50);
    setTimeout(() => clearInterval(stop), 20_000).unref();
    return;
  }
  if (env.FAKE_LARGE) for (let i = 0; i < 65; i++) fs.writeSync(1, 'x'.repeat(1023).concat('\\n').repeat(1024));
  process.stdout.write('older\\nfirst\\n__SUBAGENT_DONE_7__\\n\\n  \\n');
}
`, { mode: 0o755 });
  for (const name of ["herdr", "tmux"]) {
    writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const previous = process.env;
  process.env = {
    PATH: `${dir}:/usr/bin:/bin`,
    REX_BLOCK: caller,
    FAKE_LOG: log,
    FAKE_WHOAMI: JSON.stringify({ block_id: caller }),
    FAKE_CREATE: JSON.stringify({ block_ids: [child], window_id: "window:test", revision: 1 }),
  };
  t.after(() => {
    process.env = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)),
  };
}

it("selects live Rex last, or exclusively when forced", (t) => {
  const { calls } = setup(t);
  Object.assign(process.env, { HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w7", HERDR_PANE_ID: "w7:p1", TMUX: "yes" });
  assert.equal(mux.getMuxBackend(), "herdr");
  delete process.env.HERDR_ENV;
  assert.equal(mux.getMuxBackend(), "tmux");
  assert.deepEqual(calls(), []);
  delete process.env.TMUX;
  assert.equal(mux.getMuxBackend(), "rex");
  process.env.FAKE_WHOAMI = JSON.stringify({});
  assert.equal(mux.getMuxBackend(), null);
  process.env.PI_SUBAGENT_MUX = "rex";
  process.env.TMUX = "yes";
  assert.equal(mux.getMuxBackend(), null);
  assert.match(mux.muxSetupHint(), /inside .*Rex/);
  process.env.FAKE_WHOAMI = JSON.stringify({ block_id: child });
  assert.equal(mux.getMuxBackend(), null);
  process.env.FAKE_WHOAMI = JSON.stringify({ block_id: caller });
  assert.equal(mux.getMuxBackend(), "rex");
  assert.deepEqual(calls().map(({ args }) => args), Array(5).fill([...flags, "whoami", "--json"]));
  for (const marker of [undefined, "000001", `${caller}\n`]) {
    if (marker === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = marker;
    assert.equal(mux.getMuxBackend(), null);
  }
  assert.equal(calls().length, 5);
});

it("opens a background tab and routes exact child IDs after selection changes and reload", async (t) => {
  const { calls } = setup(t);
  assert.equal(mux.createSurface("--fake '$HOME"), child);
  assert.deepEqual(calls().at(-1)?.args, [
    ...flags, "window", "new", "-s", caller, "--focus=false", "-c", process.cwd(), "--json", "subagent --fake '$HOME",
  ]);
  const previous = calls().length;
  delete process.env.REX_BLOCK;
  process.env.TMUX = "yes";
  assert.equal(mux.getMuxBackend(), "tmux");
  const text = "exact 'quotes'\nline " + "x".repeat(8192);
  mux.sendCommand(child, text);
  const reloadUrl = new URL("../pi-extension/subagents/mux.ts?rex-reloaded", import.meta.url);
  const reloaded = await import(reloadUrl.href) as typeof mux;
  assert.throws(() => reloaded.createSurfaceSplit("unused", "right", child), /Rex.*split/i);
  assert.equal(reloaded.readScreen(child, 2), "first\n__SUBAGENT_DONE_7__");
  reloaded.closeSurface(child);
  assert.deepEqual(calls().slice(previous), [
    { args: [...flags, "send", ...block], stdin: text },
    { args: [...flags, "send-key", ...block, "enter"] },
    { args: [...flags, "capture", ...block, "--trim", "--unwrap"] },
    { args: [...flags, "block", "close", "-s", child, child] },
  ]);
  process.env.FAKE_FAIL = "send";
  process.env.FAKE_STATUS = "4";
  assert.throws(() => reloaded.sendCommand(child, "do not press enter"));
  assert.equal(calls().length, previous + 5);
  assert.equal(calls().at(-1)?.args[2], "send");
});

it("rejects invalid output and unsupported operations without guessing or retrying", (t) => {
  const { calls } = setup(t);
  assert.throws(() => mux.createSurfaceSplit("unused", "right"), /Rex.*split/i);
  process.env.PI_SUBAGENT_MUX = "rex";
  assert.throws(() => mux.createSurfaceSplit("unused", "right"), /Rex.*split/i);
  assert.deepEqual(calls(), []);
  assert.throws(() => mux.closeSurface("short-id"), /full Rex block ID/i);
  assert.equal(calls().filter(({ args }) => args[2] !== "whoami").length, 0);
  for (const output of ["not JSON", "{}", '{"block_ids":[]}', JSON.stringify({ block_ids: [child, caller] }),
    JSON.stringify({ block_ids: [caller] }), JSON.stringify({ block_ids: [`${child}\n`] })]) {
    process.env.FAKE_CREATE = output;
    assert.throws(() => mux.createSurface("test"), /Unexpected Rex.*output/);
  }
  process.env.FAKE_FAIL = "window";
  process.env.FAKE_STATUS = "4";
  assert.throws(() => mux.createSurface("test"));
  assert.deepEqual(calls().filter(({ args }) => args[2] !== "whoami").map(({ args }) => args[2]), Array(7).fill("window"));
});

it("classifies only an exact same-block exit 3 in sync and async paths", async (t) => {
  const { dir } = setup(t);
  const startup = join(dir, "bash-env");
  writeFileSync(startup, "exit 91\n");
  process.env.BASH_ENV = startup;
  const cases = [
    [3, missing, true], [3, scopedMissing, true], [4, scopedMissing, false],
    [3, scopedMissing.replace(/has ID .*/, `has ID "${caller}"`), false],
    [3, scopedMissing.replaceAll(child, caller), false], [3, `${missing}\nextra`, false],
    [3, `${missing} `, false],
    [3, "Error: no Rex server", false],
  ] as const;
  process.env.FAKE_FAIL = "capture";
  delete process.env.REX_BLOCK;
  for (const [status, stderr, expected] of cases) {
    Object.assign(process.env, { FAKE_STATUS: String(status), FAKE_STDERR: stderr });
    const classify = (error: Error) => {
      assert.equal(mux.isMissingSurfaceError(error), expected);
      const exit = (expected ? error.cause : error) as { status?: number; code?: number; stderr: string };
      assert.equal(exit.status ?? exit.code, status);
      assert.equal(exit.stderr, `${stderr}\n`);
      return true;
    };
    assert.throws(() => mux.readScreen(child), classify);
    await assert.rejects(mux.readScreenAsync(child), classify);
  }
  process.env.FAKE_FAIL = "block";
  Object.assign(process.env, { FAKE_STATUS: "3", FAKE_STDERR: scopedMissing });
  mux.closeSurface(child);
  process.env.FAKE_STATUS = "4";
  assert.throws(() => mux.closeSurface(child), (error) => !mux.isMissingSurfaceError(error));
  delete process.env.FAKE_FAIL;
  unlinkSync(join(dir, "rex"));
  assert.throws(() => mux.readScreen(child), (error) => !mux.isMissingSurfaceError(error));
  await assert.rejects(mux.readScreenAsync(child), (error) => !mux.isMissingSurfaceError(error));
});

for (const mode of ["sync", "async"] as const) {
  it(`stops the fake Rex process on a ${mode} capture timeout`, async (t) => {
    const { dir } = setup(t);
    const fixture = join(dir, mode);
    process.env.FAKE_TIMEOUT = fixture;
    const assertGone = () => {
      const pid = Number(readFileSync(`${fixture}.pid`, "utf8"));
      assert.ok(Number.isSafeInteger(pid) && pid > 1);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `Fake Rex ${pid} is still alive`);
    };
    try {
      const start = Date.now();
      if (mode === "sync") {
        assert.throws(() => mux.readScreen(child), (error: NodeJS.ErrnoException) =>
          error.code === "ETIMEDOUT" && !mux.isMissingSurfaceError(error));
      } else {
        await assert.rejects(mux.readScreenAsync(child), (error: NodeJS.ErrnoException & { signal?: string }) =>
          error.signal === "SIGTERM" && !mux.isMissingSurfaceError(error));
      }
      assert.ok(Date.now() - start < 7_000, "Capture must stop near its five-second deadline");
      assertGone();
    } finally {
      // Only this fixture sees the stop file. Never signal an arbitrary PID during cleanup.
      writeFileSync(`${fixture}.stop`, "");
      for (let i = 0; existsSync(`${fixture}.pid`); i++) {
        try {
          assertGone();
          break;
        } catch (error) {
          if (i === 20) throw error;
          await delay(50);
        }
      }
    }
  });
}

it("keeps capture bounded and still sees the exit marker", async (t) => {
  setup(t);
  process.env.FAKE_LARGE = "1";
  assert.equal(mux.readScreen(child, 2), "first\n__SUBAGENT_DONE_7__");
  const manyLines = await mux.readScreenAsync(child, 100_000);
  assert.ok(Buffer.byteLength(manyLines) <= 256 * 1024);
  assert.ok(manyLines.endsWith("\nfirst\n__SUBAGENT_DONE_7__"));
  assert.deepEqual(await mux.pollForExit(child, new AbortController().signal, { interval: 10 }), {
    reason: "sentinel", exitCode: 7,
  });
});

it("keeps launch metadata inert and does not paste control characters in a script path", (t) => {
  const { calls, dir } = setup(t);
  const scriptPath = join(dir, "launch 'quoted'.sh");
  mux.sendLongCommand(child, "printf 'fixture'", {
    scriptPath,
    scriptComments: ["Name: label\nprintf 'unexpected'\rprintf 'unexpected'"],
  });
  assert.equal(execFileSync("bash", [scriptPath], { encoding: "utf8" }), "fixture");
  assert.equal(calls()[0]?.stdin, `bash ${mux.shellEscape(scriptPath)}`);
  assert.throws(() => mux.sendLongCommand(child, ":", { scriptPath: `${scriptPath}\r` }), /control character/i);
  assert.equal(calls().length, 2);
});
