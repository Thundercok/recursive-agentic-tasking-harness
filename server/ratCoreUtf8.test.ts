import test from 'node:test';
import assert from 'node:assert/strict';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

// Writes a long Vietnamese JSON line in odd-sized byte pieces so pipe chunks end mid-character.
const SPLIT_WRITER = [
  'import json, sys, time',
  'print("__RAT_EVENT__" + json.dumps({"phase": "Đang chạy"}, ensure_ascii=False), flush=True)',
  'line = json.dumps({"summary": "Tiếng Việt " * 5000}, ensure_ascii=False).encode("utf-8") + b"\\n"',
  'for i in range(0, len(line), 4097):',
  '    sys.stdout.buffer.write(line[i:i+4097]); sys.stdout.buffer.flush(); time.sleep(0.002)',
].join('\n');
const EXPECTED = 'Tiếng Việt '.repeat(5000);

const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'python3' }, true);

test('runRatCorePython keeps multi-byte characters split across stdout chunks intact', async () => {
  const res = await ex.runRatCorePython<{ summary: string }>(SPLIT_WRITER, {}, 20000);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.data.summary.includes('�'), false);
    assert.equal(res.data.summary, EXPECTED);
  }
});

test('runRatCorePythonStream keeps multi-byte characters split across stdout chunks intact', async () => {
  const events: Record<string, unknown>[] = [];
  const res = await ex.runRatCorePythonStream<{ summary: string }>(SPLIT_WRITER, {}, (e) => events.push(e), 20000);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.data.summary.includes('�'), false);
    assert.equal(res.data.summary, EXPECTED);
  }
  assert.deepEqual(events, [{ phase: 'Đang chạy' }]);
});
