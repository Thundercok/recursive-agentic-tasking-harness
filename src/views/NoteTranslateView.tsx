import { ArrowRightLeft, BookmarkPlus, Check, Copy, Plus } from 'lucide-react';
import { useState } from 'react';
import type { ModuleRenderProps } from '../types/moduleContract';
import type { NoteOrTranslateData } from '../types/viewSpec';

export function NoteTranslateView({ spec, host, emitAction }: ModuleRenderProps<NoteOrTranslateData>) {
  const { mode, draftNote, translation } = spec.data;
  const [title, setTitle] = useState(draftNote?.title ?? '');
  const [body, setBody] = useState(draftNote?.body ?? '');
  const [savedNotice, setSavedNotice] = useState(false);
  const [copied, setCopied] = useState(false);

  if (mode === 'translate' && translation) {
    const handleCopy = () => {
      navigator.clipboard?.writeText(translation.translatedText).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#222A38] text-xs">
          <span className="font-mono text-slate-600 dark:text-[#9BA7B8]">
            {translation.direction === 'en-vi' ? 'English -> Vietnamese' : 'Vietnamese -> English'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => {
                setSavedNotice(true);
                emitAction({
                  type: 'save_note',
                  label: 'Save translation to notes',
                  note: {
                    title: `Translation (${translation.direction.toUpperCase()})`,
                    body: `Source:\n${translation.sourceText}\n\nTranslation:\n${translation.translatedText}`,
                    tags: ['translation', translation.direction],
                  },
                });
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-[#2A3446] text-slate-700 dark:text-[#C9D3DF] hover:bg-slate-100 dark:hover:bg-[#1B2332] transition-colors whitespace-nowrap shrink-0"
            >
              {savedNotice ? <Check className="h-3 w-3 text-emerald-500" /> : <BookmarkPlus className="h-3 w-3" />}
              {savedNotice ? 'Saved' : 'Save note'}
            </button>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="p-3 rounded-md border border-slate-200 dark:border-[#1F2736] bg-slate-50 dark:bg-[#0D1118] space-y-1">
            <div className="text-xs font-mono text-slate-500 dark:text-[#7F8C9F]">Source</div>
            <p className="text-sm leading-relaxed text-slate-700 dark:text-[#C9D3DF] whitespace-pre-wrap">
              {translation.sourceText}
            </p>
          </div>

          <div className="p-3 rounded-md border border-slate-200 dark:border-[#1F2736] bg-white dark:bg-[#141A24] space-y-1">
            <div className="text-xs font-mono text-blue-600 dark:text-blue-400">Translation</div>
            <p className="text-sm leading-relaxed text-slate-900 dark:text-[#E6EDF3] whitespace-pre-wrap">
              {translation.translatedText}
            </p>
          </div>
        </div>

        {translation.glossary.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-[#222A38]">
            <div className="text-xs font-medium text-slate-500 dark:text-[#7F8C9F]">
              Extracted bilingual glossary
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#222A38] text-slate-500 dark:text-[#7F8C9F]">
                  <th className="py-1.5 pr-3 font-medium">Source term</th>
                  <th className="py-1.5 pr-3 font-medium">Target term</th>
                  <th className="py-1.5 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-[#1D2433]">
                {translation.glossary.map((g, i) => (
                  <tr key={i}>
                    <td className="py-1.5 pr-3 font-mono text-slate-900 dark:text-[#E6EDF3]">{g.source}</td>
                    <td className="py-1.5 pr-3 text-slate-800 dark:text-[#C9D3DF]">{g.target}</td>
                    <td className="py-1.5 text-slate-500 dark:text-[#7F8C9F]">{g.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <button
          type="button"
          onClick={() =>
            emitAction({
              type: 'send_chat',
              label: 'Flip translation direction',
              chatMessage: `translate: ${translation.translatedText}`,
            })
          }
          className="inline-flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
        >
          <ArrowRightLeft className="h-3.5 w-3.5" />
          Reverse-check translation
        </button>
      </div>
    );
  }

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && !body.trim()) return;
    emitAction({
      type: 'save_note',
      label: 'Save workspace note',
      note: {
        title: title.trim() || 'Untitled note',
        body: body.trim(),
        sourceDocId: draftNote?.sourceDocId,
        sourceDocName: draftNote?.sourceDocName,
        sourcePage: draftNote?.sourcePage,
        tags: draftNote?.tags ?? ['workspace'],
      },
    });
    setTitle('');
    setBody('');
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className="space-y-2.5 pb-4 border-b border-slate-200 dark:border-[#222A38]">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Note title..."
          aria-label="Note title"
          className="w-full px-3 py-1.5 text-sm rounded-md border border-slate-200 dark:border-[#2A3446] bg-white dark:bg-[#0D1118] text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 dark:placeholder:text-[#5E6B7E] focus:outline-none focus:border-blue-500"
        />
        <textarea
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Capture a grounded note or decision..."
          aria-label="Note body"
          className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 dark:border-[#2A3446] bg-white dark:bg-[#0D1118] text-slate-900 dark:text-[#E6EDF3] placeholder:text-slate-400 dark:placeholder:text-[#5E6B7E] focus:outline-none focus:border-blue-500 resize-y"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
            {host.notes.length} note(s) stored locally
          </span>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            {savedNotice ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {savedNotice ? 'Saved' : 'Add note'}
          </button>
        </div>
      </form>

      <div className="divide-y divide-slate-200 dark:divide-[#222A38]">
        {host.notes.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-[#7F8C9F] py-2">
            No notes yet. Add one above or save directly from any citation or harness card.
          </p>
        ) : (
          host.notes.map((n) => (
            <div key={n.id} className="py-3 space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h5 className="text-sm font-medium text-slate-900 dark:text-[#E6EDF3]">{n.title}</h5>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#7F8C9F]">
                  {n.createdAt}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-[#9BA7B8] whitespace-pre-wrap">
                {n.body}
              </p>
              {n.sourceDocName && (
                <button
                  type="button"
                  onClick={() =>
                    n.sourceDocId &&
                    emitAction({
                      type: 'open_document',
                      label: `Open ${n.sourceDocName}`,
                      docId: n.sourceDocId,
                      pageNumber: n.sourcePage ?? 1,
                    })
                  }
                  className="text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Source: {n.sourceDocName}
                  {n.sourcePage ? ` · p.${n.sourcePage}` : ''}
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
