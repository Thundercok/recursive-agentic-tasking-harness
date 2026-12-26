# Metro map of tasks: brief for Google AI Studio

Paste this file as the prompt and attach `prototype.html`. The prototype works: open it in a browser. All its data is made up.

## Build this

One React 19 + TypeScript component, `MetroMap.tsx`, that shows a coding project as a metro map.

- A **line** is an area of work. A **station** is one task. Left is old, right is new.
- The person opens it to see where the project stands, taps a station, reads one sentence, and goes into that chat.
- They stay in the chat to work. The map is a place to pass through, not a place to work in.

A task stays **one station** however many times the person changes agent or thinking level. Those changes are the task's `legs`.

## Props

```ts
type Leg = { agent: string; effort: string }

type Task = {
  id: string
  line: string            // id of a Line
  name: string            // up to about 20 characters
  date: string            // YYYY-MM-DD, sorts the stations
  turns: number           // sets the station's size
  status: 'open' | 'done' | 'stuck'
  stuck_on?: string       // same text on two tasks = the same problem
  settled: string         // one sentence: what was decided or finished
  next: string            // one sentence, or ''
  legs: Leg[]             // in order
}

type Line = { id: string; name: string; color: string }

type MetroMapProps = {
  lines: Line[]
  tasks: Task[]
  current: string | null  // the task the person was last in
  onOpenTask: (id: string) => void
}
```

The JSON inside `prototype.html` has this shape. The component only draws what it is given: it fetches nothing and stores nothing.

## Behavior

- Opens with `current` selected and scrolled into view.
- Tapping a station selects it. Below the map: name, `settled`, `next` if there is one, what it is stuck on, the legs as `claude low → agy high`, and one button, **Open chat**, which calls `onOpenTask(id)`.
- A stuck station has a red ring and the word "stuck" under it. Color never carries the meaning alone.
- Stations keep their place. A new task is added at the right end of its line; nothing else moves.
- Long lines scroll sideways inside the map. The page itself never scrolls sideways. Line names stay visible while scrolling.
- Works by keyboard (Tab, Enter, Space) and at 375 px wide.
- No tasks: one line of text, "No tasks yet."

## Look

- Flat and quiet. Text is 14 px or larger, except the small word under a station (13 px).
- Use the app's CSS variables, which already handle light and dark: `--bg`, `--ink`, `--muted`, `--border`, `--accent`, `--danger`.
- Station names go on at most two lines and never overlap each other.

## Do not add

- Drag and drop, zoom, a minimap, search, filters, tags, settings, or a legend.
- Anything the person has to file, link or tidy.
- Emoji, gradients, shadows, or animation.
- New packages. React and plain SVG are enough.
- A backend, a login, or calls to any model.

## Done when

1. `MetroMap.tsx` type-checks in strict mode and draws the prototype's JSON.
2. With 5 lines and 40 tasks, no names overlap and `current` is in view.
3. Light, dark, and 375 px wide all read well.
4. `onOpenTask` gets the right id by mouse and by keyboard.

## Not part of this

RAT does not sort chats into lines or join chats into one task yet, so nothing real fills this JSON.

What RAT does serve is the board of chats: `GET /api/rat/board?project=<folder name>` returns `{ available, project,
sessions, couplings }`, with `BoardSession` and `SessionCoupling` as the web app defines them in
`src/engine/workspaceBoard.ts`.
