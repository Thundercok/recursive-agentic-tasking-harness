# One kind of chat, step 1: home chats and the sidebar as a tree

Spec: `docs/superpowers/specs/2026-12-30-one-kind-of-chat-design.md`. Approved by the user 2026-12-30, carried out in one session, one commit per task.

**How:** a project's home chat is an ordinary chat in that project's folder with an id that starts with `home-`. The server sends it apart from the
other chats (`LineProject.home`), so maps, counts and lists stay as they are. Projects is one more project on the line, called `Github` as the web
app already calls it, in the folder that holds the projects.

1. **`rat/home_chat.py`, `rat/line.py`, `rat/board.py`, `rat/subchat.py`.** `home_id(name)`, `is_home(chat_id)`, `PROJECTS`. `line()` gives each project
   `home` (a job; `empty` before its first message) and never lists it in `jobs`; with `include_all_archived` Projects comes last.
   `find_project("Github")` is the folder that holds the projects. Home chats keep the short memory of a smaller chat.
   Tests: a repo that was renamed keeps its home chat; Projects appears once even after a turn ran in its folder; no Projects without a base.
2. **Chats of the other apps** (`rat/line.py`): written to in the last minute is `running`; one opened in the projects' folder belongs to Projects.
3. **`src/engine/workGraph.ts`:** `RepoWorkGraph.home`, with live state, question and answers like any node; it waits in "Waiting on you" too.
   Test: a conversation titled `[project] …` is not taken for the project's home chat.
4. **`src/engine/chatTree.ts` and `src/components/ChatTree.tsx`:** the rows, then the sidebar. Tests: depth, order, six then "Show more", the mark of a
   folded row, 7 days, a chat the user shelved stays out.
5. **`WorkGraphWorkspace.tsx`:** a click opens the home chat; the message box with nothing picked writes to it; "New chat" next to it and as `+` on the row.
   A home chat cannot be binned, shelved or deleted.
6. Whole check, then the real app on a copy of the data, stubs on.

**Most likely to bite:** two home chats after a rename; a home chat in the bin; the chat of a project without any turn; a project called like the
folder; the open chat closing itself when the list is read again.
