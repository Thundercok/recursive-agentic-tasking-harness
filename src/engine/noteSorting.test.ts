import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SmartNote } from '../types.ts';
import { formatNoteDateLabel, sortNotes } from './noteSorting.ts';

describe('noteSorting', () => {
  const notes: SmartNote[] = [
    {
      id: 'note-1700000000000',
      title: 'Oldest Created, Recently Edited',
      content: 'Edited just now',
      tags: ['Sổ tay'],
      createdAt: '2026-11-01T08:00:00.000Z',
      updatedAt: '2026-12-03T10:30:00.000Z',
    },
    {
      id: 'note-1700000500000',
      title: 'Middle Note',
      content: 'Mid',
      tags: ['Sổ tay'],
      createdAt: '2026-11-15T09:00:00.000Z',
      updatedAt: '2026-11-20T09:00:00.000Z',
    },
    {
      id: 'note-1700001000000',
      title: 'Newest Created, Untouched',
      content: 'Created today',
      tags: ['Sổ tay'],
      createdAt: '2026-12-02T14:00:00.000Z',
      updatedAt: '2026-12-02T14:00:00.000Z',
    },
  ];

  it('orders notes by Last Updated descending without mutating input', () => {
    const sorted = sortNotes(notes, 'updatedAt');
    assert.deepEqual(
      sorted.map((n) => n.title),
      ['Oldest Created, Recently Edited', 'Newest Created, Untouched', 'Middle Note']
    );
    assert.equal(notes[0].title, 'Oldest Created, Recently Edited');
  });

  it('orders notes by Date Created descending even when older notes were updated later', () => {
    const sorted = sortNotes(notes, 'createdAt');
    assert.deepEqual(
      sorted.map((n) => n.title),
      ['Newest Created, Untouched', 'Middle Note', 'Oldest Created, Recently Edited']
    );
  });

  it('handles legacy notes missing createdAt using timestamp in id or updatedAt', () => {
    const legacy: SmartNote[] = [
      {
        id: 'note-1700000100000',
        title: 'First Legacy',
        content: 'A',
        tags: [],
        updatedAt: '2026-12-03',
      },
      {
        id: 'note-1700000900000',
        title: 'Second Legacy',
        content: 'B',
        tags: [],
        updatedAt: '2026-12-01',
      },
    ];
    const byCreated = sortNotes(legacy, 'createdAt');
    assert.deepEqual(
      byCreated.map((n) => n.title),
      ['Second Legacy', 'First Legacy']
    );

    const byUpdated = sortNotes(legacy, 'updatedAt');
    assert.deepEqual(
      byUpdated.map((n) => n.title),
      ['First Legacy', 'Second Legacy']
    );
  });

  it('formats ISO timestamps into clean YYYY-MM-DD labels', () => {
    assert.equal(formatNoteDateLabel('2026-12-03T10:30:00.000Z'), '2026-12-03');
    assert.equal(formatNoteDateLabel('2026-12-03'), '2026-12-03');
    assert.equal(formatNoteDateLabel(undefined), '');
  });
});
