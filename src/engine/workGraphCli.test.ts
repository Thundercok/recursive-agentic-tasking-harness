import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterCliCommands,
  parseWorkGraphSlashCommand,
  WORK_GRAPH_CLI_COMMANDS,
} from './workGraphCli';

test('parseWorkGraphSlashCommand resolves canonical names, aliases, and arguments', () => {
  assert.equal(parseWorkGraphSlashCommand('plain prompt without slash'), null);

  const retry = parseWorkGraphSlashCommand('/r');
  assert.equal(retry?.command, 'retry');
  assert.equal(retry?.def?.name, 'retry');

  const effort = parseWorkGraphSlashCommand('/effort xhigh');
  assert.equal(effort?.command, 'effort');
  assert.deepEqual(effort?.args, ['xhigh']);
  assert.equal(effort?.rawArg, 'xhigh');

  const race = parseWorkGraphSlashCommand('/race claude agy-gemini fix auth bug');
  assert.equal(race?.command, 'race');
  assert.deepEqual(race?.args.slice(0, 2), ['claude', 'agy-gemini']);
  assert.equal(race?.rawArg, 'claude agy-gemini fix auth bug');

  const doctor = parseWorkGraphSlashCommand('/doctor');
  assert.equal(doctor?.command, 'health');
});

test('filterCliCommands ranks exact prefix matches and supports full CLI catalog', () => {
  assert.ok(WORK_GRAPH_CLI_COMMANDS.length >= 35, 'should expose broad RAT CLI parity');

  const all = filterCliCommands('/');
  assert.equal(all.length, 10);

  const diet = filterCliCommands('/die');
  assert.equal(diet[0]?.name, 'diet');

  const quota = filterCliCommands('/q');
  assert.ok(quota.some((c) => c.name === 'quota'));
  assert.ok(quota.some((c) => c.name === 'queue'));

  // Exact command with trailing argument keeps command hint visible
  const withArg = filterCliCommands('/agent claude');
  assert.equal(withArg.length, 1);
  assert.equal(withArg[0].name, 'agent');
});
