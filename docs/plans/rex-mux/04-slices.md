# Slice plan: Rex support

- [x] Open, steer, observe, and close a Rex child without changing the caller's focus or size. Independent review and final checks passed.

The slice includes backend selection, background creation, child routing after reload, input, capture, and close. It also includes setup help and a small fix for launch-script comments. It does not add Rex splits, watcher changes, or dependencies.

Use a fake Rex to test selection, exact command arguments, failure handling, reload routing, and the capture tail. Use a disposable Rex session to test focus, layout, quoted launch, controlled input, and cleanup. Run the existing unit and related hermetic tests.
