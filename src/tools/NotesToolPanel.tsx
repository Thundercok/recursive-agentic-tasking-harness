import { ArrowUpRight } from 'lucide-react';
import type { SmartNote } from '../types';
import { NotesWorkspace } from '../components/NotesWorkspace';
import type { ToolHostBridge } from './registry';

interface NotesToolPanelProps {
  notes: SmartNote[];
  onCreateNote: (title: string, content: string, tags: string[]) => void;
  onUpdateNote: (id: string, title: string, content: string) => void;
  onDeleteNote: (id: string) => void;
  host: ToolHostBridge;
}

export function NotesToolPanel({
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  host,
}: NotesToolPanelProps) {
  const latestNote = notes[0] ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {latestNote && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-4 py-2 text-[12px] text-[var(--muted)]">
          <span className="truncate font-mono-tabular">
            {notes.length} note{notes.length === 1 ? '' : 's'} · latest: {latestNote.title}
          </span>
          <button
            type="button"
            onClick={() => {
              host.sendToThread(`Context from note "${latestNote.title}":\n\n${latestNote.content}`);
              host.closeTool();
            }}
            className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
          >
            <span>Send latest to thread</span>
            <ArrowUpRight className="h-3 w-3" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <NotesWorkspace
          notes={notes}
          onCreateNote={onCreateNote}
          onUpdateNote={onUpdateNote}
          onDeleteNote={onDeleteNote}
        />
      </div>
    </div>
  );
}
