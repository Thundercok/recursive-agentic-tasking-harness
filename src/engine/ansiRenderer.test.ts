import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isScrolledNearBottom,
  parseAnsiLine,
  parseAnsiText,
  resolveAnsi256Color,
} from './ansiRenderer';

test('parseAnsiLine converts standard 16-color, bold, underline, and reset SGR codes into styled spans', () => {
  const { spans, plain } = parseAnsiLine('\x1b[1;32mPASS\x1b[0m \x1b[4;36mtest_pty\x1b[0m ok', 'dark');
  assert.equal(plain, 'PASS test_pty ok');
  assert.equal(spans.length, 4);
  assert.equal(spans[0].text, 'PASS');
  assert.equal(spans[0].bold, true);
  assert.equal(spans[0].fg, '#8bd47e');
  assert.equal(spans[1].text, ' ');
  assert.equal(spans[1].fg, null);
  assert.equal(spans[2].text, 'test_pty');
  assert.equal(spans[2].underline, true);
  assert.equal(spans[2].fg, '#5fd7ff');
  assert.equal(spans[3].text, ' ok');
  assert.equal(spans[3].underline, false);
});

test('parseAnsiLine supports 256-color and 24-bit truecolor foreground and background sequences', () => {
  const { spans, plain } = parseAnsiLine(
    '\x1b[38;5;208morange\x1b[0m \x1b[38;2;180;80;220;48;2;20;30;40mrgb\x1b[0m',
    'dark'
  );
  assert.equal(plain, 'orange rgb');
  assert.equal(spans[0].text, 'orange');
  assert.equal(spans[0].fg, resolveAnsi256Color(208, 'dark'));
  assert.equal(spans[2].text, 'rgb');
  assert.equal(spans[2].fg, 'rgb(180, 80, 220)');
  assert.equal(spans[2].bg, 'rgb(20, 30, 40)');
});

test('parseAnsiLine safely strips OSC titles, non-SGR CSI cursor codes, and handles carriage-return overwrites', () => {
  const { spans, plain } = parseAnsiLine(
    '\x1b]0;agent-p-shell\x07\x1b[?25lprogress 40%\r\x1b[2K\x1b[32mprogress 100%\x1b[0m',
    'light'
  );
  assert.equal(plain, 'progress 100%');
  assert.equal(spans.length, 1);
  assert.equal(spans[0].fg, '#2a6b42');
});

test('parseAnsiText carries SGR color state across newlines cleanly', () => {
  const lines = parseAnsiText('\x1b[31merror line 1\nstill red line 2\x1b[0m\nnormal line 3', 'dark');
  assert.equal(lines.length, 3);
  assert.equal(lines[0].spans[0].fg, '#ff6b6b');
  assert.equal(lines[1].spans[0].fg, '#ff6b6b');
  assert.equal(lines[2].spans[0].fg, null);
  assert.equal(lines[2].plain, 'normal line 3');
});

test('parseAnsiLine swaps foreground and background when inverse video (SGR 7) is active', () => {
  const { spans } = parseAnsiLine('\x1b[7;32mINV\x1b[27mNORM', 'dark');
  assert.equal(spans[0].text, 'INV');
  assert.equal(spans[0].bg, '#8bd47e');
  assert.equal(spans[0].fg, '#090a0c');
  assert.equal(spans[1].text, 'NORM');
  assert.equal(spans[1].fg, '#8bd47e');
  assert.equal(spans[1].bg, null);
});

test('isScrolledNearBottom detects pinned vs manually scrolled-up viewports accurately', () => {
  assert.equal(isScrolledNearBottom(0, 300, 200), true);
  assert.equal(isScrolledNearBottom(680, 300, 1000, 28), true);
  assert.equal(isScrolledNearBottom(700, 300, 1000, 28), true);
  assert.equal(isScrolledNearBottom(500, 300, 1000, 28), false);
});
