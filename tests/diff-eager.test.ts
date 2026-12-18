import { describe, expect, it } from 'vitest';
import { eagerPaths } from '../web/diff-eager';
import type { DiffFile } from '../shared/types';

function file(path: string, lines: number): DiffFile {
  return {
    path,
    hunks: [{ header: '@@', lines: Array.from({ length: lines }, () => ({ kind: 'ctx', text: '' })) }],
  } as unknown as DiffFile;
}

describe('eagerPaths', () => {
  it('renders the first 3 open files and skips viewed ones', () => {
    const files = [file('a', 10), file('b', 10), file('c', 10), file('d', 10), file('e', 10)];
    const open = (p: string) => p !== 'b';
    expect([...eagerPaths(files, open)]).toEqual(['a', 'c', 'd']);
  });

  it('stops at about 600 lines, but always renders the first open file', () => {
    expect([...eagerPaths([file('big', 5000), file('next', 5)], () => true)]).toEqual(['big']);
    expect([...eagerPaths([file('a', 400), file('b', 400), file('c', 5)], () => true)]).toEqual(['a', 'b']);
  });
});
