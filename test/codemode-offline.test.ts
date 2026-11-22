import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { __test__ as api } from "../pi-extension/subagents/index.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// No prompts or provider calls. Use the installed CLI, not locked development libraries.
it("keeps bundled worker codemode tools-only and isolated on the installed Pi", { timeout: 30_000 }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "subagent-codemode-")));
  const previousCwd = process.cwd();
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "ambient.ts"), 'throw new Error("ambient extension loaded");');
  mkdirSync(join(root, ".pi", "extensions"), { recursive: true });
  writeFileSync(join(root, ".pi", "extensions", "ambient.ts"), 'throw new Error("project extension loaded");');
  writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { forbidden: { command: "must-not-run" } } }));
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
  for (const name of ["PI_SUBAGENT_ALLOWED", "PI_SUBAGENT_AGENT", "PI_SUBAGENT_LIFECYCLE_DISABLED"]) delete env[name];
  try {
    process.chdir(root);
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const worker = api.loadAgentDefaults("worker");
    assert.equal(worker?.source, "package");
    const selection = api.buildSubagentToolAllowlist(api.resolveInitialTools("worker", worker, true), { grantSpawning: true });
    const backing = api.resolveToolBackingExtensions(selection, agentDir)!;
    const snapshot = join(root, "snapshot.json");
    const inspector = join(root, "inspect.ts");
    writeFileSync(inspector, `
      import { writeFileSync } from "node:fs";
      import { __test__ as api } from ${JSON.stringify(join(REPO, "pi-extension/subagents/index.ts"))};
      export default function (pi) {
        pi.on("session_start", () => {
          const worker = api.loadAgentDefaults("worker");
          writeFileSync(${JSON.stringify(snapshot)}, JSON.stringify({
            active: pi.getActiveTools().sort(),
            names: pi.getAllTools().map(t => t.name),
            selected: api.resolveInitialTools("worker", worker),
            source: worker.source,
          }));
        });
      }
    `);
    const cli = spawnSync("pi", ["--mode", "rpc", "--offline", "--no-session", "--no-extensions", "--tools", selection!, ...backing.flatMap(path => ["-e", path]), "-e", inspector], {
      cwd: root, env, input: "", encoding: "utf8", timeout: 10_000,
    });
    assert.equal(cli.status, 0, cli.stderr);
    assert.doesNotMatch(cli.stderr, /ambient extension loaded|project extension loaded|must-not-run/);
    const seen = JSON.parse(readFileSync(snapshot, "utf8"));
    assert.equal(seen.source, "package");
    assert.equal(seen.selected, worker!.tools);
    assert.deepEqual(seen.active, selection!.split(",").sort());
    assert.equal(seen.names.some((name: string) => name.startsWith("mcp__") || name === "chart"), false);

    let host = dirname(realpathSync(execFileSync("which", ["pi"], { encoding: "utf8" }).trim()));
    while (!existsSync(join(host, "package.json"))) {
      const parent = dirname(host);
      assert.notEqual(parent, host, "cannot locate installed Pi package");
      host = parent;
    }
    const sdkScript = join(root, "smoke.mjs");
    writeFileSync(join(root, "proof.txt"), "restricted proof");
    writeFileSync(sdkScript, `
      import assert from "node:assert/strict";
      import { createAgentSession, DefaultResourceLoader, SettingsManager, SessionManager } from ${JSON.stringify(pathToFileURL(join(host, "dist/index.js")).href)};
      const settingsManager = SettingsManager.inMemory({});
      const resourceLoader = new DefaultResourceLoader({ cwd: ${JSON.stringify(root)}, agentDir: ${JSON.stringify(agentDir)}, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, additionalExtensionPaths: [${JSON.stringify(join(REPO, "pi-extension/subagents/tools/codemode.ts"))}] });
      await resourceLoader.reload();
      assert.deepEqual(resourceLoader.getExtensions().errors, []);
      const { session } = await createAgentSession({ cwd: ${JSON.stringify(root)}, agentDir: ${JSON.stringify(agentDir)}, settingsManager, resourceLoader, sessionManager: SessionManager.inMemory(), tools: ["read", "codemode"] });
      try {
        await session.bindExtensions({});
        assert.deepEqual(session.getCallableToolNames(), ["read"]);
        // Synthetic context allows nested tool execution without a model request.
        session.agent.state.messages.push({ role: "assistant", content: [], stopReason: "toolUse", timestamp: Date.now() });
        const tool = session.agent.state.tools.find(t => t.name === "codemode");
        const result = await tool.execute("smoke", { code: 'return { content: await tools.read({path: "proof.txt"}), names: ALL_TOOLS.map(t => t.name), models: typeof models, bash: "bash" in tools };' }, new AbortController().signal);
        const output = result.content.filter(b => b.type === "text").map(b => b.text).join("\\n");
        assert.match(output, /Script completed/);
        assert.match(output, /restricted proof/);
        assert.match(output, /"names":\\["read"\\]/);
        assert.match(output, /"models":"undefined"/);
        assert.match(output, /"bash":false/);
      } finally { session.dispose(); }
    `);
    const sdk = spawnSync(process.execPath, [sdkScript], { cwd: root, env, encoding: "utf8", timeout: 10_000 });
    assert.equal(sdk.status, 0, sdk.stderr);

    // The locked 0.84.3 host must retain the worker's original tools and spawning.
    const legacySelection = api.buildSubagentToolAllowlist(api.resolveInitialTools("worker", worker, false), { grantSpawning: true })!;
    const legacyBacking = api.resolveToolBackingExtensions(legacySelection, agentDir)!;
    const legacy = spawnSync(process.execPath, [join(REPO, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"), "--mode", "rpc", "--offline", "--no-session", "--no-extensions", "--tools", legacySelection, ...legacyBacking.flatMap(path => ["-e", path]), "-e", inspector], {
      cwd: root, env, input: "", encoding: "utf8", timeout: 10_000,
    });
    assert.equal(legacy.status, 0, legacy.stderr);
    const legacySeen = JSON.parse(readFileSync(snapshot, "utf8"));
    assert.equal(legacySeen.selected, api.resolveInitialTools("worker", worker, false));
    assert.deepEqual(legacySeen.active, legacySelection.split(",").sort());
    assert.equal(legacySeen.active.includes("codemode"), false);
  } finally {
    process.chdir(previousCwd);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { recursive: true, force: true });
  }
});
