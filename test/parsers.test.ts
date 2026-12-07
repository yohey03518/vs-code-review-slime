import { describe, expect, it } from 'vitest';
import { parseLog, parseNameStatus, parseParents, parseStatusPaths } from '../src/git/parsers';

describe('parseLog', () => {
  it('parses records separated by the record separator', () => {
    const out =
      'aaa\x1fbbb\x1fAlice\x1f2026-12-07T10:00:00+08:00\x1f2 hours ago\x1ffeat: add order check\x1e\n' +
      'bbb\x1f\x1fBob\x1f2026-12-06T10:00:00+08:00\x1f1 day ago\x1finit\x1e\n';

    expect(parseLog(out)).toEqual([
      {
        hash: 'aaa',
        parents: ['bbb'],
        author: 'Alice',
        date: '2026-12-07T10:00:00+08:00',
        relativeDate: '2 hours ago',
        message: 'feat: add order check',
      },
      { hash: 'bbb', parents: [], author: 'Bob', date: '2026-12-06T10:00:00+08:00', relativeDate: '1 day ago', message: 'init' },
    ]);
  });

  it('returns an empty list for empty output', () => {
    expect(parseLog('')).toEqual([]);
  });
});

describe('parseNameStatus', () => {
  it('parses plain entries and renames', () => {
    const out = 'M\0src/a.ts\0R087\0src/old name.ts\0src/new name.ts\0D\0gone.ts\0';

    expect(parseNameStatus(out)).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'R', oldPath: 'src/old name.ts', path: 'src/new name.ts' },
      { status: 'D', path: 'gone.ts' },
    ]);
  });
});

describe('parseStatusPaths', () => {
  it('returns the paths and skips rename origins', () => {
    expect(parseStatusPaths(' M a.ts\0R  new.ts\0old.ts\0?? .vscode/draft.json\0')).toEqual([
      'a.ts',
      'new.ts',
      '.vscode/draft.json',
    ]);
  });
});

describe('parseParents', () => {
  it('maps each hash to its parents', () => {
    expect(parseParents('c3 c2\nc1\n')).toEqual(
      new Map([
        ['c3', ['c2']],
        ['c1', []],
      ]),
    );
  });
});
