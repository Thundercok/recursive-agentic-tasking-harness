import { useCallback, useEffect, useRef, useState } from 'react';
import {
  describeSpeechError,
  extractSpeechTranscripts,
  getSpeechRecognitionCtor,
  type SpeechRecognitionInstanceLike,
} from '../engine/voiceDictation';

export interface UseVoiceDictationOptions {
  onTranscript: (finalText: string) => void;
  lang?: string;
}

export interface UseVoiceDictationResult {
  supported: boolean;
  listening: boolean;
  interimText: string;
  error: string | null;
  start: () => void;
  stop: () => void;
  toggle: () => void;
  clearError: () => void;
}

export function useVoiceDictation({
  onTranscript,
  lang,
}: UseVoiceDictationOptions): UseVoiceDictationResult {
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const supported = getSpeechRecognitionCtor() !== null;

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // ignore stop errors when already inactive
      }
    }
    setListening(false);
    setInterimText('');
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Voice dictation is not supported in this browser.');
      return;
    }
    if (recognitionRef.current) {
      stop();
    }
    setError(null);
    setInterimText('');

    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang =
        lang || (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

      rec.onstart = () => {
        setListening(true);
      };

      rec.onresult = (ev) => {
        const { finalText, interimText: nextInterim } = extractSpeechTranscripts(ev);
        setInterimText(nextInterim);
        if (finalText) {
          onTranscriptRef.current(finalText);
          setInterimText('');
        }
      };

      rec.onerror = (ev) => {
        const msg = describeSpeechError(ev.error);
        if (msg) setError(msg);
        setListening(false);
        setInterimText('');
        recognitionRef.current = null;
      };

      rec.onend = () => {
        setListening(false);
        setInterimText('');
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setError('Could not start microphone dictation.');
    }
  }, [lang, stop]);

  const toggle = useCallback(() => {
    if (listening) {
      stop();
    } else {
      start();
    }
  }, [listening, start, stop]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  return {
    supported,
    listening,
    interimText,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}
