# Triage an issue

Let your own coding agent investigate a T3 Code problem—reading local logs/state, inspecting the source for your installed version, checking known issues, and helping draft a GitHub issue. The agent always asks before applying fixes or posting anything.

## In the app

Open the command palette (`Cmd/Ctrl+K`) and run **Triage an issue**. A no-project thread opens on the active machine with the triage playbook attached—pick any provider, describe the problem, and send.

## In a terminal

If the app won't start or in-app triage fails, install the fork's `t3` CLI ([Command line](./install.md#command-line)) and run:

```sh
t3 triage
# Or choose a specific CLI agent and model:
t3 triage --agent codex --model <model-id>
t3 triage --agent antigravity
```

The fork's embedded triage playbook inspects and files issues in [Wjq1024/t3code](https://github.com/Wjq1024/t3code). It is shipped with the app and CLI and is not fetched from the upstream repository's protected playbook file.

Supports Claude Code, Codex, and standalone Antigravity (`agy` on `PATH` with its own sign-in; T3's managed ACP runtime does not include the standalone terminal CLI).
