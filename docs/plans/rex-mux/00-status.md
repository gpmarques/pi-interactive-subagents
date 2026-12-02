# Status: Rex support

The user waived further gate approvals and requested one complete slice. The product decisions are recorded in the draft. No individual gate approval is claimed.

- Gate 1 (Product): drafted
- Gate 2 (Architecture): drafted
- Gate 3 (Program Design): drafted
- Gate 4 (Slice plan): drafted

## Slices

- [x] Rex support from selection to cleanup. Independent review and final checks passed.

## Notes for a fresh session

- The starting version supports two choices for hosting subagents: Herdr and tmux.
- When Pi runs directly in Rex, Pi selects Rex automatically. When Pi runs in Herdr or tmux inside Rex, Pi keeps the existing choice.
- Users can force Rex with the same selection method they already use to choose Herdr or tmux.
- Each subagent opens in its own background Rex tab. This does not move focus or resize the Pi terminal.
- Keep all existing subagent operations and Herdr and tmux behavior. Add no screens or controls.
- The user answered the questions about selection and tab behavior. These answers are decisions for the draft, not approval of Gate 1.

## Implementation evidence

- `npm ci` installed the locked dependencies. npm reported eight audit findings. No dependency or lockfile changed.
- `npm test`: 207 passed before the change and 207 passed after it. The tmux classifier tests now force tmux so a live Rex context cannot affect their mocked errors.
- `node --test test/mux-rex-hermetic.test.ts`: all six failed before implementation and all six passed after it.
- `node --test test/mux-rex-hermetic.test.ts test/mux-herdr-hermetic.test.ts test/lifecycle-kill-hermetic.test.ts test/lifecycle-registry-hermetic.test.ts test/reload-preserves-subagents-hermetic.test.ts`: 25 passed.
- `node --test test/*hermetic.test.ts`: 34 passed and two failed before implementation. After implementation, 40 passed and the same two failed. Both failures report unexpected `Warning: No models available` from the offline Pi capability probe. The tests are the unchanged researcher resume and the zero/partial/renamed researcher preflight.
- `PI_TEST_REX=1 npm run test:integration:surface`: one passed on Rex CLI and server `0.1.0-preview.25`, API revision 24. The smoke forced Rex with the exact disposable caller `REX_BLOCK`. It checked focus, terminal size, two distinct background tabs, quoted launch and cwd, exact fixture input, the exit marker, natural exit, and repeat close. The run removed the disposable session and its temporary files. Earlier smoke sessions and the ownership probe also cleaned up. All four existing sessions kept their layouts. No app selected the disposable session.
- The tmux surface suite passed all seven cases on a private socket. It skipped the Rex smoke. The exit trap removed the private server and its directory. See the command below.
- `git diff --check` passed. No provider tests or live Herdr tests ran. The Rex CLI still transfers the whole scrollback for each capture. The extension retains only the last 256 KiB.

## Review follow-up

- Both new timeout tests reproduced the leak before the fix. The fake Rex process was still alive after the sync and async timeouts. The fixture stopped both without sending a signal to an arbitrary PID.
- Both tests passed after the fix on macOS with `/bin/bash` 3.2 and no terminal on the child streams. Each read timed out at about five seconds and the fake Rex PID was gone. The fake CLI tests also checked the 256 KiB limit and exact exit status and stderr on normal failure.
- `PI_TEST_REX=1 npm run test:integration:surface` passed on Rex `0.1.0-preview.25`, API revision 24. The smoke moved the child tab to a second disposable session, then moved the child beside a sibling. After it closed the original caller and reloaded the mux, it sent input to the moved child and read its exit marker. Repeat close left the sibling and its tab open. Cleanup removed both disposable sessions. All four preexisting layouts were unchanged.
- `npm test` passed all 207 tests. The focused Rex, Herdr, and lifecycle hermetic set passed all 27 tests. The full offline hermetic run passed 42 tests and failed the same two researcher tests with `Warning: No models available`. No test requested a model or provider. `git diff --check` passed.

## Final verification

- The user reported that their hands-on Rex test passed.
- Independent review found no blocking issue after the fixes. A separate process probe confirmed that a timeout stops both Rex and `tail` and leaves an unrelated process running.
- `npm test` passed all 207 tests. The Rex and Herdr hermetic suites passed all 22 tests. The live Rex smoke passed and removed both test sessions. All four existing layouts stayed unchanged. `git diff --check` passed.
- No model, live Herdr, or app-focus tests ran. The two baseline offline model-discovery failures remain outside this change.

To repeat the tmux smoke in a private server, run this from the worktree:

```bash
set -eu
root=$(mktemp -d /tmp/pi-mux-tmux.XXXXXX)
socket="$root/socket"
cleanup() { tmux -S "$socket" kill-server 2>/dev/null || :; rm -rf -- "$root"; }
trap cleanup EXIT
tmux -S "$socket" -f /dev/null new-session -d -s pi-mux-smoke -x 120 -y 30
parent=$(tmux -S "$socket" display-message -p -t pi-mux-smoke '#{pane_id}')
pid=$(tmux -S "$socket" display-message -p -t pi-mux-smoke '#{pid}')
env -u PI_TEST_REX TMUX="$socket,$pid,0" TMUX_PANE="$parent" PI_SUBAGENT_MUX=tmux npm run test:integration:surface
```
