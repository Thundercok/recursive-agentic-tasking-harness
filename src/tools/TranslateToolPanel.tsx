import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { TranslationRecord } from '../types';
import { formatTranslationSourceLabel, requestTranslation } from '../engine/translateBridge';
import { TranslateWorkspace } from '../components/TranslateWorkspace';
import type { ToolHostBridge } from './registry';

interface TranslateToolPanelProps {
  initialText?: string;
  host: ToolHostBridge;
}

export function TranslateToolPanel({ initialText = '', host }: TranslateToolPanelProps) {
  const [sourceText, setSourceText] = useState(initialText);
  const [direction, setDirection] = useState<'en-vi' | 'vi-en'>('en-vi');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<TranslationRecord[]>([]);
  const [activeRecord, setActiveRecord] = useState<TranslationRecord | null>(null);

  useEffect(() => {
    if (initialText) {
      setSourceText(initialText);
    }
  }, [initialText]);

  async function handleTranslate(text: string, dir: 'en-vi' | 'vi-en') {
    setLoading(true);
    setError(null);
    try {
      const rec = await requestTranslation({ text, direction: dir });
      setActiveRecord(rec);
      setHistory((prev) => [rec, ...prev.slice(0, 14)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Translation request failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {activeRecord && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-4 py-2 text-[12px] text-[var(--muted)]">
          <span className="truncate font-mono-tabular">
            {activeRecord.direction === 'en-vi' ? 'EN → VI' : 'VI → EN'} ·{' '}
            {formatTranslationSourceLabel(activeRecord.source)}
            {activeRecord.engine ? ` (${activeRecord.engine})` : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              host.sendToThread(activeRecord.translatedText);
              host.closeTool();
            }}
            className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
          >
            <span>Send to thread</span>
            <ArrowUpRight className="h-3 w-3" />
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TranslateWorkspace
          sourceText={sourceText}
          direction={direction}
          onChangeSource={setSourceText}
          onChangeDirection={setDirection}
          onTranslate={handleTranslate}
          loading={loading}
          error={error}
          activeRecord={activeRecord}
          history={history}
          onSelectHistory={(rec) => {
            setActiveRecord(rec);
            setSourceText(rec.sourceText);
            setDirection(rec.direction);
          }}
          onSaveToNotes={(rec) => {
            host.saveQuickNote(
              `Translation (${rec.direction === 'en-vi' ? 'EN → VI' : 'VI → EN'})`,
              `${rec.translatedText}\n\n---\nSource:\n${rec.sourceText}`,
              ['Translation']
            );
            host.notify('Saved translation to Notes.');
          }}
        />
      </div>
    </div>
  );
}
