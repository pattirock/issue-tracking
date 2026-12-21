# model-agents

Four subagents that decide which model does which work, so the main session does not have to.

| Subagent      | Model  | Tools                             | For                                                          |
| ------------- | ------ | --------------------------------- | ------------------------------------------------------------ |
| `explorer`    | haiku  | Read, Grep, Glob                  | Finding and reading code, without changing anything          |
| `implementer` | sonnet | all                               | Scoped changes: a function, a script, tests, a bug fix       |
| `reviewer`    | sonnet | Read, Grep, Glob, Bash            | Reviewing a diff or PR; its instructions forbid writing      |
| `architect`   | opus   | Read, Grep, Glob, Bash, Write, Edit | Design decisions, ADRs, changes that cross packages        |

Installed from a plugin, their names carry the plugin's: `model-agents:architect`, and so on.
Claude delegates by each agent's `description`, which is not guaranteed; to be sure, ask for one
by name ("use the architect subagent to decide …").

`reviewer` has Bash to run `git diff` and the tests, so it is read-only by instruction, not by
permission. Remove Bash from its `tools` to make it impossible.
