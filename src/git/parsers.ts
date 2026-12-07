import { ChangedFile, FileStatus } from '../types';

export interface LogEntry {
  hash: string;
  parents: string[];
  author: string;
  date: string;
  relativeDate: string;
  message: string;
}

export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%aI%x1f%ar%x1f%s%x1e';

export function parseLog(output: string): LogEntry[] {
  return output
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.length > 0)
    .map((record) => {
      const [hash, parents, author, date, relativeDate, message] = record.split('\x1f');
      return { hash, parents: parents ? parents.split(' ') : [], author, date, relativeDate, message };
    });
}

export function splitZ(output: string): string[] {
  return output.split('\0').filter((token) => token.length > 0);
}

/** Parses `git diff --name-status -z`. */
export function parseNameStatus(output: string): Omit<ChangedFile, 'fallback'>[] {
  const tokens = splitZ(output);
  const files: Omit<ChangedFile, 'fallback'>[] = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++][0] as FileStatus;
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[i++];
      files.push({ status, oldPath, path: tokens[i++] });
    } else {
      files.push({ status, path: tokens[i++] });
    }
  }
  return files;
}

/** Parses `git status --porcelain -z` into the affected paths. */
export function parseStatusPaths(output: string): string[] {
  const tokens = splitZ(output);
  const paths: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    paths.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') {
      i++;
    }
  }
  return paths;
}

/** Parses `git rev-list --parents` lines into hash → parents. */
export function parseParents(output: string): Map<string, string[]> {
  const parents = new Map<string, string[]>();
  for (const line of output.split('\n')) {
    const [hash, ...rest] = line.trim().split(' ');
    if (hash) {
      parents.set(hash, rest);
    }
  }
  return parents;
}
