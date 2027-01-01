# Named agents

Date: 2027-01-01. How RAT’s chats become a small team of persistent, named agents.

## Why

A chat in RAT is already more than a throwaway session: it has a store, a rolling summary, a ledger, and it can open smaller chats that a background runner executes after the turn ends (`rat/children.py`, `rat/desk_children.py`). What it still looks like, from the Desk, is an anonymous conversation titled from the first prompt. The user asked for the opposite: long-lived named agents, durable memory, a coordinator that stays free while workers run, teammates that can message each other, and work that outlives the turn.

This design grows that from the pieces that already exist. It does not add a second chat store.

## The model

| Thing | What it is | Where it lives |
|---|---|---|
| **Agent** | A named, long-lived identity bound 1:1 to a chat. The chat *is* the ongoing conversation. | `sessions/<project>/_agents.json` |
| **Conversation** | The existing chat log. Old turns fold into the rolling summary; they are not discarded. | existing `sessions/` chat files |
| **Memory** | Facts, decisions and preferences saved outside the conversation and recalled when relevant. | `sessions/<project>/_agent_memory.json` |
| **Worker** | A smaller chat the coordinator opened (`rat.children`). In a git repo with a commit, workers run in worktrees, side by side. | existing `_subchats.json` links, plus the agent record |
| **Message** | Asynchronous mail from one named agent to another. Delivered as a turn when the recipient is free. | `sessions/<project>/_agent_mail.json` |
| **Task** | Tracked work with a status (`queued`, `running`, `done`, `failed`, `cancelled`). Opening a worker opens a task. | `sessions/<project>/_agent_tasks.json` |

Roles:

- **coordinator** — a chat the user talks to (including a project’s home chat). It stays responsive: user turns run in the project folder while workers run in worktrees.
- **worker** — a smaller chat opened for one job. It reports back through the existing wake-up (`[SMALLER CHATS ENDED …]`).
- **teammate** — any other named agent in the same project (or found by name). Coordinators and workers can message teammates.

The agent id is the chat id. Renaming a chat renames the agent. There is no second identity to keep in sync.

## How a turn uses this

1. The Desk or the shell starts a turn on a chat, as today.
2. RAT ensures that chat has an agent record (migrating old chats on first sight).
3. The prompt gets a short identity block, recalled memory that matches the request, and how to remember, message a teammate, list/stop/redirect workers, and open smaller chats.
4. After the turn, ledger facts and decisions are copied into durable memory so they survive rotation and later chats of the same agent.
5. If the agent opened smaller chats, `desk_children` (web) or `ExecutionManager.run_children` (terminal) runs them. In a git repo they run in worktrees, up to three at a time; outside a repo they still run one after the other in the folder, because two editors of the same files would collide.
6. When a worktree worker ends, RAT applies its diff to the folder when it lands cleanly. A conflict stays on the worktree and is named in the result card.
7. Mail waiting for an idle agent is delivered as a turn, the same way a finished `rat job` wakes its chat.

The coordinator can take a user turn while its workers run: worktree turns do not hold the folder lock (`rat/folder_lock.py` already ignores `use_worktree` turns).

## Mapping onto existing code

| Existing piece | Role in the new model |
|---|---|
| Chat files, titles, rolling summary, ledger | The agent’s conversation and compact context |
| Home chats (`rat/home_chat.py`) | The project’s default coordinator |
| Smaller chats (`rat/children.py`, `rat/subchat.py`) | Workers |
| `rat/desk_children.py` | Background runner that outlives the web turn; also delivers mail |
| `rat/jobs.py` | Commands that outlive a turn (unchanged) |
| Line data + `openedBy` + `src/engine/familyProgress.ts` | Worker progress in the Desk |
| Repo lessons (`rat/repo_memory.py`) | Project-wide lessons; agent memory is per agent and holds facts the user or agent asked to keep |

## Migration of existing sessions

On first list or first turn, each existing chat gets an agent record:

- id and `chat_id` = the chat id
- name = the chat title (home chats use the project name)
- role = `worker` when the chat has a parent in `_subchats.json`, otherwise `coordinator`
- the conversation, summary and ledger stay where they are

No chat file is rewritten. A chat created later is registered the same way. Deleting or archiving a chat leaves the agent record until the next migrate pass drops records whose chat file is gone.

## How they appear

The primary label is the agent's name plus a short line of what it is doing now:

- `john: handling the UI`
- `mia: fixing the failing tests`
- `ada: idle`

Existing Desk labels keep their markup and tokens; only the text they already show becomes the `name: activity` line. `rat agents list` and the notes RAT writes when a worker starts use the same form. CLI lanes (`claude`, `ollama`) stay a separate field; they are not the teammate's name. The stored chat `title` is unchanged.

## Desk

The line (`GET /api/rat/line`) adds `agentName`, `agentRole`, `agentId` and `agentActivity` on each job. The tree, project chat list, chat header, search hits, waiting row, and related-chats list print `agentLine`. `GET /api/rat/agents` returns the team of a project (or of one agent). Stop still goes through the existing turn-stop path.

Not done, because they would add new chrome: a worker strip on the chat header, and inline Stop/Redirect controls. Those can follow if the owner wants them.

## CLI (also what an agent runs inside a turn)

```
python -m rat.agents list
python -m rat.agents remember --kind fact|decision|preference -- '<text>'
python -m rat.agents recall ['query']
python -m rat.agents send --to '<name or id>' -- '<text>'
python -m rat.agents workers
python -m rat.agents stop <worker id>
python -m rat.agents redirect <worker id> -- '<instruction>'
python -m rat.agents tasks
```

`rat agents …` is the same commands from the shell.

## What this version does not do

- Agents in different projects do not message each other (mail is per project folder).
- Workers outside a git repo still run one at a time in the folder.
- The terminal `^O` switcher still lists chats by title; the Desk is where named agents are shown first.
- `/tree` steps stay their own runner.
