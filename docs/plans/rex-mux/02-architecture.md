# Architecture: Rex support

The existing mux adapter seam keeps Rex commands out of the subagent lifecycle. The lifecycle still owns launch, exit markers and files, detach, reload, and kill. It holds only a surface ID, which identifies the child's terminal.

```mermaid
flowchart LR
    Pi -->|calls| Mux
    Mux -->|selects| Rex
    Rex -->|targets| Block
```

For new surfaces, an explicit backend must be available. With no override, selection keeps Herdr first and tmux second, then checks Rex. For existing surfaces, the owner map wins. A full Rex block ID also identifies its adapter after reload, even if selection changes.

Use the existing seam rather than adding Rex branches to spawn, steer, and watch. Without the adapter, these callers would each need Rex targeting and error rules. The interface needs no new lifecycle operation. Production does not call the directional split operation, and Rex rejects it without changing layout.
