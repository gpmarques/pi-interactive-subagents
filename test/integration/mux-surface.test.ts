/**
 * Integration tests for the backend-neutral mux surface layer.
 *
 * These tests exercise real mux operations: creating surfaces,
 * sending commands, reading screen output, and closing surfaces.
 * No LLM calls — fast and free.
 *
 * Run inside the selected multiplexer:
 *   PI_SUBAGENT_MUX=herdr npm run test:integration:surface
 *   PI_SUBAGENT_MUX=tmux npm run test:integration:surface
 *   PI_TEST_REX=1 npm run test:integration:surface  # creates disposable sessions
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { getMuxBackend, pollForExit } from "../../pi-extension/subagents/mux.ts";
import {
  getAvailableBackends,
  createTestEnv,
  cleanupTestEnv,
  createTrackedSurface,
  createTrackedSurfaceSplit,
  focusSurface,
  getFocusedSurface,
  waitForFocusedSurface,
  untrackSurface,
  sendCommand,
  sendLongCommand,
  readScreen,
  readScreenAsync,
  closeSurface,
  shellEscape,
  sleep,
  uniqueId,
  trackTempFile,
  waitForFile,
  waitForScreen,
  type TestEnv,
} from "./harness.ts";

const testRex = process.env.PI_TEST_REX === "1";
const backends = testRex ? [] : getAvailableBackends();
const FOCUS_TEST_SHELL_READY_DELAY_MS = Number(process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS ?? "2500");

if (!testRex && backends.length === 0) {
  console.log('No Herdr or tmux backend is selected. For Rex, run with PI_TEST_REX=1.');
}

for (const backend of backends) {
  describe(`mux-surface [${backend}]`, { timeout: 60_000 }, () => {
    let env: TestEnv;

    beforeEach(() => {
      env = createTestEnv();
    });

    afterEach(() => {
      cleanupTestEnv(env);
    });

    it("keeps focus on the active surface while creating and targeting child surfaces", async () => {
      const originalFocus = getFocusedSurface(backend);
      assert.ok(originalFocus, `Expected one focused ${backend} surface before the test`);

      let expectedFocus = originalFocus;
      try {
        if (backend === "tmux") {
          expectedFocus = createTrackedSurfaceSplit(env, "focus-anchor", "right");
          await sleep(1000);
          focusSurface(backend, expectedFocus);
          await waitForFocusedSurface(backend, expectedFocus, 10_000);
        }

        const childA = createTrackedSurface(env, "focus-child-a");
        await sleep(FOCUS_TEST_SHELL_READY_DELAY_MS);
        assert.equal(getFocusedSurface(backend), expectedFocus);

        const childB = createTrackedSurface(env, "focus-child-b");
        await sleep(FOCUS_TEST_SHELL_READY_DELAY_MS);
        assert.equal(getFocusedSurface(backend), expectedFocus);

        const markerA = uniqueId();
        const markerB = uniqueId();
        sendCommand(childA, `echo "FOCUS_A_${markerA}"`);
        sendCommand(childB, `echo "FOCUS_B_${markerB}"`);

        await Promise.all([
          waitForScreen(childA, new RegExp(`FOCUS_A_${markerA}`), 20_000, 50),
          waitForScreen(childB, new RegExp(`FOCUS_B_${markerB}`), 20_000, 50),
        ]);
        assert.equal(getFocusedSurface(backend), expectedFocus);
      } finally {
        if (backend === "tmux") {
          focusSurface(backend, originalFocus);
          await waitForFocusedSurface(backend, originalFocus, 10_000);
        }
      }
    });

    it("creates a surface, sends a command, reads output, and closes it", async () => {
      const surface = createTrackedSurface(env, "echo-test");
      await sleep(1000);

      const marker = uniqueId();
      sendCommand(surface, `echo "MARKER_${marker}"`);
      await waitForScreen(surface, new RegExp(`MARKER_${marker}`), 20_000, 50);

      const screen = readScreen(surface, 50);
      assert.ok(
        screen.includes(`MARKER_${marker}`),
        `Expected screen to contain MARKER_${marker}. Got:\n${screen}`,
      );

      closeSurface(surface);
      closeSurface(surface);
      untrackSurface(env, surface);
    });

    it("preserves shell special characters in command output", async () => {
      const surface = createTrackedSurface(env, "escape-test");
      await sleep(1000);

      const marker = uniqueId();
      sendCommand(surface, `echo 'SPEC_${marker}_$HOME_"quotes"_done'`);
      await waitForScreen(surface, new RegExp(`SPEC_${marker}`), 20_000, 50);

      const screen = readScreen(surface, 50);
      assert.ok(screen.includes(`SPEC_${marker}`), `Expected special-char output. Got:\n${screen}`);
      assert.ok(screen.includes("$HOME"), `Expected literal $HOME in output. Got:\n${screen}`);
    });

    it("sends a long command via script file without truncation", async () => {
      const surface = createTrackedSurface(env, "long-cmd-test");
      await sleep(1000);

      const marker = uniqueId();
      const longValue = "X".repeat(500);
      const command = `echo "LONG_${marker}_${longValue}_END"`;
      const scriptPath = `${env.dir}/mux-surface-long-command.sh`;

      sendLongCommand(surface, command, { scriptPath });
      await waitForScreen(surface, new RegExp(`LONG_${marker}`), 20_000, 100);

      const screen = readScreen(surface, 100);
      assert.ok(
        screen.includes(`LONG_${marker}`),
        `Expected long command output. Got:\n${screen.slice(0, 300)}...`,
      );
      assert.ok(
        screen.includes("_END"),
        `Expected full output (not truncated). Got:\n${screen.slice(-300)}`,
      );
    });

    it("reads screen asynchronously", async () => {
      const surface = createTrackedSurface(env, "async-read-test");
      await sleep(1000);

      const marker = uniqueId();
      sendCommand(surface, `echo "ASYNC_${marker}"`);
      await waitForScreen(surface, new RegExp(`ASYNC_${marker}`), 20_000, 50);

      const screen = await readScreenAsync(surface, 50);
      assert.ok(
        screen.includes(`ASYNC_${marker}`),
        `Async read should find marker. Got:\n${screen}`,
      );
    });

    it("manages multiple surfaces concurrently", async () => {
      const s1 = createTrackedSurface(env, "multi-1");
      const s2 = createTrackedSurface(env, "multi-2");
      await sleep(1500);

      const m1 = uniqueId();
      const m2 = uniqueId();
      sendCommand(s1, `echo "S1_${m1}"`);
      sendCommand(s2, `echo "S2_${m2}"`);

      await Promise.all([
        waitForScreen(s1, new RegExp(`S1_${m1}`), 20_000, 50),
        waitForScreen(s2, new RegExp(`S2_${m2}`), 20_000, 50),
      ]);
      const screen1 = readScreen(s1, 50);
      const screen2 = readScreen(s2, 50);

      assert.ok(screen1.includes(`S1_${m1}`), `Surface 1 missing marker. Got:\n${screen1}`);
      assert.ok(screen2.includes(`S2_${m2}`), `Surface 2 missing marker. Got:\n${screen2}`);
    });

    it("writes output to a file and verifies it via the surface", async () => {
      const surface = createTrackedSurface(env, "file-test");
      await sleep(1000);

      const marker = uniqueId();
      const filePath = `/tmp/pi-mux-surface-${marker}.txt`;
      trackTempFile(env, filePath);

      sendCommand(
        surface,
        `echo "FILE_${marker}" > ${shellEscape(filePath)} && echo "WRITTEN_${marker}"`,
      );

      await waitForScreen(surface, new RegExp(`WRITTEN_${marker}`), 20_000, 50);
      const content = await waitForFile(filePath, 10_000, new RegExp(`FILE_${marker}`));
      assert.ok(content.includes(`FILE_${marker}`), `File content wrong. Got: ${content}`);
    });

    if (backend === "herdr") {
      it("creates a targeted right split without stealing focus and cleans it up", async () => {
        const originalFocus = getFocusedSurface(backend);
        assert.ok(originalFocus, "Expected one focused Herdr pane before the split test");

        const target = createTrackedSurface(env, "split-target");
        await sleep(1000);
        assert.equal(getFocusedSurface(backend), originalFocus);

        const split = createTrackedSurfaceSplit(env, "split-right", "right", target);
        await sleep(1000);
        assert.equal(getFocusedSurface(backend), originalFocus);

        const marker = uniqueId();
        sendCommand(split, `echo "SPLIT_${marker}"`);
        await waitForScreen(split, new RegExp(`SPLIT_${marker}`), 20_000, 50);
        const screen = readScreen(split, 50);
        assert.ok(screen.includes(`SPLIT_${marker}`), `Split missing marker. Got:\n${screen}`);
        assert.equal(getFocusedSurface(backend), originalFocus);

        closeSurface(split);
        untrackSurface(env, split);
        closeSurface(target);
        untrackSurface(env, target);
        assert.equal(getFocusedSurface(backend), originalFocus);
      });
    }
  });
}

function rex(...args: string[]): string {
  return execFileSync("rex", ["--autostart=false", "--timeout=2s", ...args], {
    encoding: "utf8", timeout: 5_000, stdio: "pipe",
  });
}

function rexSessions(): Array<{ session_id: string; label: string }> {
  return JSON.parse(rex("ls", "--json")).sessions;
}

function rexLayout(id: string) {
  const session = JSON.parse(rex("session", "inspect", id, "--json")) as {
    active_window_id: string;
    windows: Array<{ window_id: string; focused_block_id: string; layers: Array<{ layout: unknown }> }>;
  };
  return {
    active: session.active_window_id,
    windows: session.windows.map((window) => ({
      id: window.window_id, focus: window.focused_block_id, layout: window.layers.map((layer) => layer.layout),
    })),
  };
}

it("routes and closes a moved Rex child in disposable background sessions", {
  skip: !testRex, timeout: 45_000,
}, async () => {
  const existing = new Map(rexSessions().map(({ session_id }) => [session_id, rexLayout(session_id)]));
  const label = `rex-mux-smoke-${uniqueId()}`;
  const labels = [label, `${label}-destination`];
  const ownedIds = new Set<string>();
  const env = createTestEnv();
  const cwd = process.cwd();
  const rexBlock = process.env.REX_BLOCK;
  const preference = process.env.PI_SUBAGENT_MUX;
  const inspectBlock = (session: string, block: string) =>
    JSON.parse(rex("block", "inspect", "-s", session, block, "--json")).block;
  const newSession = (name: string) => {
    const created = JSON.parse(rex("new", name, "--shell=none", "--json", "--", "/bin/sleep", "120")) as {
      session_id: string; initial_windows: Array<{ block_ids: string[] }>;
    };
    const id = created.session_id;
    assert.match(id, /^session:[0-9a-f-]{36}$/);
    assert.ok(!existing.has(id) && !ownedIds.has(id));
    ownedIds.add(id);
    const block = created.initial_windows[0].block_ids[0];
    // Rex apps can subscribe to a session without owning its blocks.
    assert.ok(!inspectBlock(id, block).owner, "The disposable anchor must not belong to an app client");
    return { id, block };
  };
  try {
    const { id, block: caller } = newSession(label);
    const original = rexLayout(id);
    const callerSize = () => JSON.parse(rex("block", "call", "-s", caller, "-b", caller, "size"));
    const originalSize = callerSize();
    assert.equal(original.windows.length, 1);
    assert.equal(original.windows[0].focus, caller);
    process.env.REX_BLOCK = caller;
    process.env.PI_SUBAGENT_MUX = "rex";
    assert.equal(getMuxBackend(), "rex");

    const project = join(env.dir, "cwd 'with quotes'");
    mkdirSync(project);
    process.chdir(project);
    const child = createTrackedSurface(env, "--fixture");
    const natural = createTrackedSurface(env, "natural-exit");
    const expanded = rexLayout(id);
    const childBlock = inspectBlock(id, child);
    assert.ok(!childBlock.owner && !inspectBlock(id, natural).owner);
    assert.equal(expanded.active, original.active);
    assert.deepEqual(callerSize(), originalSize);
    assert.equal(expanded.windows.length, 3);
    assert.deepEqual(expanded.windows.find((window) => window.id === original.active), original.windows[0]);
    assert.equal(new Set(expanded.windows.map((window) => window.id)).size, 3);
    assert.deepEqual(new Set(expanded.windows.map((window) => window.focus)), new Set([caller, child, natural]));
    await sleep(FOCUS_TEST_SHELL_READY_DELAY_MS);

    const cwdFile = join(project, "cwd.txt");
    const inputFile = join(project, "input.txt");
    sendLongCommand(child, [
      `pwd -P > ${shellEscape(cwdFile)}`,
      "stty -echo",
      "trap 'stty echo' EXIT",
      "printf '%s\\n' REX_FIXTURE_READY",
      "IFS= read -r line",
      `printf '%s' "$line" > ${shellEscape(inputFile)}`,
      "echo '__SUBAGENT_DONE_'$?'__'",
    ].join("\n"), { scriptPath: join(project, "fixture 'script'.sh") });
    await waitForScreen(child, /REX_FIXTURE_READY/, 10_000);
    assert.equal((await waitForFile(cwdFile, 5_000)).trim(), realpathSync(project));
    const { id: destination, block: sibling } = newSession(labels[1]);
    const siblingLayout = rexLayout(destination);
    const siblingWindow = inspectBlock(destination, sibling).window_id;
    assert.equal(siblingWindow, siblingLayout.active);
    // Rex can move windows between sessions, then move blocks between windows in one session.
    assert.ok(expanded.windows.some(({ id, focus }) => id === childBlock.window_id && focus === child));
    rex("window", "move", "-s", id, childBlock.window_id, "--to", destination, "--focus=false");
    assert.equal(inspectBlock(destination, child).window_id, childBlock.window_id);
    rex("move", "-s", destination, child, "right", sibling);
    assert.equal(inspectBlock(destination, child).window_id, siblingWindow);
    assert.equal(inspectBlock(destination, sibling).window_id, siblingWindow);
    assert.equal(rexLayout(destination).active, siblingWindow);

    sendCommand(natural, "exit");
    assert.deepEqual(await pollForExit(natural, AbortSignal.timeout(10_000), { interval: 50 }), {
      reason: "disappeared", exitCode: 1,
    });
    closeSurface(natural);
    untrackSurface(env, natural);
    assert.deepEqual(rexLayout(id), original);
    assert.deepEqual(callerSize(), originalSize);
    rex("block", "close", "-s", id, caller);
    assert.throws(() => inspectBlock(caller, caller), { status: 3 });

    // Leave REX_BLOCK set to the closed caller and drop the original mux's surface map.
    const reloadUrl = new URL("../../pi-extension/subagents/mux.ts?rex-moved-smoke", import.meta.url);
    const reloaded = await import(reloadUrl.href) as typeof import("../../pi-extension/subagents/mux.ts");
    assert.equal(reloaded.getMuxBackend(), null);
    assert.match(await reloaded.readScreenAsync(child, 50), /REX_FIXTURE_READY/);
    const input = `steer '$HOME' "quoted" ; not shell code`;
    reloaded.sendCommand(child, input); // The fixture reads stdin without executing it.
    assert.equal(await waitForFile(inputFile, 5_000), input);
    assert.deepEqual(await reloaded.pollForExit(child, AbortSignal.timeout(10_000), { interval: 50 }), {
      reason: "sentinel", exitCode: 0,
    });
    assert.match(reloaded.readScreen(child, 50), /__SUBAGENT_DONE_0__/);
    reloaded.closeSurface(child);
    reloaded.closeSurface(child);
    untrackSurface(env, child);
    assert.throws(() => inspectBlock(destination, child), { status: 3 });
    assert.equal(inspectBlock(destination, sibling).window_id, siblingWindow);
    assert.deepEqual(rexLayout(destination), siblingLayout);
  } finally {
    process.chdir(cwd);
    try {
      cleanupTestEnv(env);
    } finally {
      if (rexBlock === undefined) delete process.env.REX_BLOCK;
      else process.env.REX_BLOCK = rexBlock;
      if (preference === undefined) delete process.env.PI_SUBAGENT_MUX;
      else process.env.PI_SUBAGENT_MUX = preference;
      // The labels also recover creates that succeeded on the server but returned unusable JSON.
      const owned = rexSessions().filter(({ session_id, label }) =>
        !existing.has(session_id) && (ownedIds.has(session_id) || labels.includes(label)))
        .map(({ session_id }) => session_id);
      if (owned.length) rex("kill", ...owned);
      assert.deepEqual(new Set(rexSessions().map(({ session_id }) => session_id)), new Set(existing.keys()));
      for (const [id, before] of existing) assert.deepEqual(rexLayout(id), before);
      console.log(`Disposable Rex sessions removed; ${existing.size} existing layouts unchanged.`);
    }
  }
});
