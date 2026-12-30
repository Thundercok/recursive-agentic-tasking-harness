# One kind of thing: Projects and every project are chats too

Date: 2026-12-30. The user's concept. The rule under "What happens" is confirmed by them ("Đúng ý rồi"); the rest is a proposal until they approve this page.

**Why:** what makes RAT different is a chat in a chat in a chat. Today that starts only below a chat: "Projects" is an empty row (a click on it
lands on another project) and a project is a place with no conversation. The user often does one job over many repos (rename, reformat, clean up)
and does it outside RAT, in Claude Code in `~/Documents/Github`, because RAT has no chat there.

## What happens

1. **Projects is a chat**, in the folder that holds the projects. Each project is a chat inside it. Every other chat is inside its project's chat.
2. All of them can be opened, written to and entered, in the same way. None is a heading.
3. **The rule, at every level:** work that fits inside one part goes down to that part's chat; work that lies between the parts, the chat does
   itself. The results come back up as one answer.
   - "Reformat everything" in Projects: each project's chat does its own.
   - "Rename tool-lm" in Projects: Projects does it: the folder, the GitHub name, `projects.json`, links in other projects.
   - "Reformat" in a project: that project's chat does it itself.
4. When one command does the job everywhere, RAT runs that command in each project and starts no agent there.
5. In each project the work is on a branch of its own. A project with uncommitted work is skipped and named.
6. At the end there is one question: merge or not. A rename on GitHub, a push or a deletion is asked before it happens.

## The sidebar (built together with this, the user's wish)

- One tree of chats. Projects is the first row; every row is the same kind of row, and the tree goes as deep as the chats do.
- A click on the name opens that chat. The small arrow folds and unfolds what is inside; only a chat that holds others has one.
- Projects and all projects are unfolded at first; deeper chats are folded. Six chats per project, then "Show more".
- Chats that wait for the user come first, then the newest. Orange dot: waits for you. Spinner: running. No mark: done. A folded row shows the
  mark of what is inside it.
- Chats of Claude Code and Antigravity stand in the tree for 7 days, then go to "Archived". They count as running when their file was written in
  the last minute, which is a guess. A chat run in the projects' folder itself stands directly under Projects.
- "Waiting on you" stays as it is.

## Approaches

- **A home chat per folder (recommended).** Projects and each project get one chat of their own, in the store they already have. A chat without a
  parent belongs to its project's home chat, a home chat to the one of the folder above. No old chat is moved or rewritten. Inbox already is such
  a folder without a repo. Price: a link may now point to a chat in another folder, so `rat/children.py` must learn that.
- **One new store for all chats, as a tree.** The cleanest shape, but every chat is moved and `rat/store.py` rewritten, with the risk of losing some.
- **Only the look.** The rows look alike and nothing is behind them. That is the fault being fixed.

## Order of work, each step usable alone

All four steps are built (2026-12-30; steps 3 and 4 are `rat/across.py`: `open`, `run`, `merge`). "Uncommitted work" means changes to files git knows;
a project with only new, unknown files is worked on. The Projects screen is one solar system: Projects is the sun, each project a planet on its
orbit, with a piece of its ring for each chat (`src/engine/universeLayout.ts`).

1. Projects and each project have a home chat; writing there answers there. The sidebar shows the tree above, in the same step.
2. Chats started from the web desk can open smaller chats. Today only the terminal runs them.
3. Projects sends work down to projects and gets the results back, with branches, skipping and the one question.
4. The same command everywhere without agents.

## Calls made here, for the user to correct

- What is typed in a project today always starts a new chat. From step 1 it goes to the project's chat, which answers, or opens a smaller chat when
  it is a job of its own. "New chat" stays as a button.
- Home chats keep a short memory, like smaller chats do, so that none becomes the one giant chat.
- Projects and project do not count towards the 3 levels. Projects may open one chat per project instead of 6. The cap of 400,000 tokens per
  request stays, for all of them together.
- Projects are worked on side by side, three at a time (`AT_ONCE` in `rat/children.py`); in one folder still one after the other.

## Not in this

The look of the chat screen, the maps, the colours. Folders inside folders other than Projects.

## Done when

In a copy with three small repos, one of them with uncommitted work: "reformat everything" sent to Projects changes two on their own branches,
names the third as skipped, and gives one answer with one question. Tests cover the links across folders, the skipping and the token cap.
