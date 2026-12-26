export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

export interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

interface SpeechWindowLike {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

export function getSpeechRecognitionCtor(
  win: SpeechWindowLike | undefined = typeof window !== 'undefined'
    ? (window as unknown as SpeechWindowLike)
    : undefined
): SpeechRecognitionCtor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isVoiceDictationSupported(
  win: SpeechWindowLike | undefined = typeof window !== 'undefined'
    ? (window as unknown as SpeechWindowLike)
    : undefined
): boolean {
  return getSpeechRecognitionCtor(win) !== null;
}

/**
 * Cleanly appends dictated speech to an existing draft with a single space separator
 * (or newline if the draft already ends with a newline).
 */
export function appendDictatedText(current: string, spoken: string): string {
  const cleanSpoken = spoken.replace(/\s+/g, ' ').trim();
  if (!cleanSpoken) return current;
  if (!current) return cleanSpoken;
  if (/[\s\n]$/.test(current)) {
    return `${current}${cleanSpoken}`;
  }
  return `${current} ${cleanSpoken}`;
}

export function extractSpeechTranscripts(ev: SpeechRecognitionEventLike): {
  finalText: string;
  interimText: string;
} {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  const start = Math.max(0, ev.resultIndex ?? 0);
  for (let i = start; i < ev.results.length; i += 1) {
    const res = ev.results[i];
    const first = res?.[0]?.transcript?.trim();
    if (!first) continue;
    if (res.isFinal) {
      finalParts.push(first);
    } else {
      interimParts.push(first);
    }
  }
  return {
    finalText: finalParts.join(' '),
    interimText: interimParts.join(' '),
  };
}

export function describeSpeechError(code: string): string | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'no-speech':
      return 'No speech detected. Tap Dictate and try again.';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied.';
    case 'audio-capture':
      return 'No microphone was found on this device.';
    case 'network':
      return 'Speech service could not be reached.';
    default:
      return 'Voice dictation stopped unexpectedly.';
  }
}
