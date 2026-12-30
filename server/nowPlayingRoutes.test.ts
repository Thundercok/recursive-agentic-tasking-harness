import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNowPlayingCliOutput, parseYouTubeTabTitle } from './nowPlayingRoutes';

test('parseNowPlayingCliOutput parses playing, paused, and empty states cleanly', () => {
  const playing = parseNowPlayingCliOutput('Nujabes - Luv(sic) pt3\nNujabes\n1\n');
  assert.equal(playing.playing, true);
  assert.equal(playing.paused, false);
  assert.equal(playing.title, 'Nujabes - Luv(sic) pt3');
  assert.equal(playing.artist, 'Nujabes');

  const paused = parseNowPlayingCliOutput('Weightless\nMarconi Union\n0\n');
  assert.equal(paused.playing, true);
  assert.equal(paused.paused, true);

  const empty = parseNowPlayingCliOutput('null\nnull\nnull\n');
  assert.equal(empty.playing, false);
});

test('parseYouTubeTabTitle extracts clean title and artist from Chrome/Arc/Safari YouTube tabs', () => {
  const track = parseYouTubeTabTitle('(3) Tycho - Awake - YouTube');
  assert.equal(track.playing, true);
  assert.equal(track.artist, 'Tycho');
  assert.equal(track.title, 'Awake');
  assert.equal(track.source, 'youtube');

  const plain = parseYouTubeTabTitle('Deep Focus Lo-Fi Beats - YouTube Music');
  assert.equal(plain.playing, true);
  assert.equal(plain.title, 'Deep Focus Lo-Fi Beats');

  const home = parseYouTubeTabTitle('YouTube');
  assert.equal(home.playing, false);

  const other = parseYouTubeTabTitle('GitHub - Pull Requests');
  assert.equal(other.playing, false);
});
