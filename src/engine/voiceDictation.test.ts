import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendDictatedText,
  describeSpeechError,
  extractSpeechTranscripts,
  getSpeechRecognitionCtor,
  isVoiceDictationSupported,
  type SpeechRecognitionCtor,
} from './voiceDictation';

test('getSpeechRecognitionCtor detects standard and webkit constructors safely', () => {
  const FakeCtor = (class {} as unknown) as SpeechRecognitionCtor;
  assert.equal(getSpeechRecognitionCtor(undefined), null);
  assert.equal(isVoiceDictationSupported({}), false);
  assert.equal(getSpeechRecognitionCtor({ SpeechRecognition: FakeCtor }), FakeCtor);
  assert.equal(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeCtor }), FakeCtor);
  assert.equal(isVoiceDictationSupported({ webkitSpeechRecognition: FakeCtor }), true);
});

test('appendDictatedText merges spoken text with clean spacing', () => {
  assert.equal(appendDictatedText('', 'run the auth tests'), 'run the auth tests');
  assert.equal(
    appendDictatedText('Fix the login bug', 'and add a test'),
    'Fix the login bug and add a test'
  );
  assert.equal(
    appendDictatedText('Keep scope small\n', 'only edit router.ts'),
    'Keep scope small\nonly edit router.ts'
  );
  assert.equal(appendDictatedText('Existing ', '  extra   spaces  '), 'Existing extra spaces');
  assert.equal(appendDictatedText('Keep me', '   '), 'Keep me');
});

test('extractSpeechTranscripts separates final and interim results', () => {
  const out = extractSpeechTranscripts({
    resultIndex: 0,
    results: {
      length: 2,
      0: { isFinal: true, length: 1, 0: { transcript: 'Use SIGTERM first' } },
      1: { isFinal: false, length: 1, 0: { transcript: 'with two second' } },
    },
  });
  assert.deepEqual(out, {
    finalText: 'Use SIGTERM first',
    interimText: 'with two second',
  });
});

test('describeSpeechError maps codes to plain user messages and ignores aborted', () => {
  assert.equal(describeSpeechError('aborted'), null);
  assert.match(describeSpeechError('not-allowed') ?? '', /Microphone permission/i);
  assert.match(describeSpeechError('no-speech') ?? '', /No speech/i);
  assert.match(describeSpeechError('audio-capture') ?? '', /No microphone/i);
  assert.match(describeSpeechError('network') ?? '', /Speech service/i);
  assert.match(describeSpeechError('unknown-err') ?? '', /dictation/i);
});
