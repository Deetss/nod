import type { DiffFile } from '../shared/types';

/** On first paint, at most this many open files render their lines. */
export const EAGER_FILES = 3;
/** And they stop at about this many lines, though the first open file always renders. */
export const EAGER_LINES = 600;

export function lineCount(f: DiffFile): number {
  return f.hunks.reduce((n, h) => n + h.lines.length + 1, 0);
}

/**
 * The paths of the open files that render their lines at once. Every other open file mounts its
 * lines when it scrolls near the view or when a jump lands on it (r2-spec 3.2, speed fix 6).
 */
export function eagerPaths(files: readonly DiffFile[], isOpen: (path: string) => boolean): Set<string> {
  const out = new Set<string>();
  let lines = 0;
  for (const f of files) {
    if (!isOpen(f.path)) continue;
    if (out.size >= EAGER_FILES || (out.size > 0 && lines >= EAGER_LINES)) break;
    out.add(f.path);
    lines += lineCount(f);
  }
  return out;
}
