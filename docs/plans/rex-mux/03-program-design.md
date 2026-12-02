# Program design: Rex support

Rex is available only when `REX_BLOCK` is a full block ID and matches `whoami --json`. Create one tab with `--focus=false` and the process working directory. Accept a single valid child block ID, distinct from the caller. If creation fails or returns unusable data, do not retry or guess a target.

Scope each later command to the child block ID and target that same ID. This works after the caller closes or the child moves. Use `execFileSync` or `execFile` to pass arguments separately. Disable Rex autostart. Set a two-second Rex request timeout and a five-second process timeout in Node. Send text on stdin and press Enter only if the send succeeds.

Send a quoted script path for launch, not prompt text. Reject terminal control characters in the Rex script path. Keep metadata separate from executable text and flatten line breaks in its comments. Turn steering line breaks into spaces and reject any remaining terminal control characters.

Read plain capture through a fixed `bash` pipeline with `pipefail` and `tail -c 262144`. Bash skips startup files and passes Rex arguments as separate words. The CLI still transfers all scrollback. Node receives only the last 256 KiB, drops trailing blank lines, and returns the requested recent lines.

Bash runs the pipeline in its own process group, a set of processes that share a signal target. It waits for that one job and returns the pipeline status on normal exit. If Node sends `SIGTERM` at the deadline, Bash stops and reaps that group before signaling itself. This keeps timeouts transient and leaves no live capture processes. Exit code 3 marks a block missing only with the matching Rex diagnostic for that exact block. Close only the block, not the tab.
