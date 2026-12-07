import { AiSuggestion } from './suggestionParser';

export interface AlignedSuggestion {
  /** Null when the suggestion ended up in General. */
  file: string | null;
  startLine: number | null;
  endLine: number | null;
  title: string;
  comment: string;
  codeSnippet: string | null;
  /** The line numbers reported by the AI were wrong and have been corrected. */
  corrected: boolean;
}

export interface LineRange {
  startLine: number;
  endLine: number;
  corrected: boolean;
}

/** Resolves the path reported by the AI to a changed file; tolerates prefixes such as `b/` or absolute paths. */
export function matchFile(file: string, paths: readonly string[]): string | undefined {
  const wanted = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (paths.includes(wanted)) {
    return wanted;
  }
  const candidates = paths.filter((p) => wanted.endsWith(`/${p}`) || p.endsWith(`/${wanted}`));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Finds the lines a suggestion refers to. The reported line numbers are trusted only when the code
 * snippet is found there; otherwise the whole file is searched and the match closest to the reported
 * line wins. Returns undefined when the suggestion cannot be anchored to this file.
 */
export function alignLines(suggestion: AiSuggestion, fileLines: readonly string[]): LineRange | undefined {
  const lines = fileLines.map(normalizeLine);
  const lineCount = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  const claimedStart = suggestion.startLine;
  const span = claimedStart !== null && suggestion.endLine !== null ? suggestion.endLine - claimedStart : 0;
  const claimed =
    claimedStart !== null && claimedStart + span <= lineCount
      ? { startLine: claimedStart, endLine: claimedStart + span, corrected: false }
      : undefined;

  const snippet = snippetLines(suggestion.codeSnippet);
  if (snippet.length === 0) {
    return claimed;
  }

  const matchers = [
    (at: number) => snippet.every((s, i) => lines[at + i] === s),
    (at: number) => lines[at] === snippet[0],
    (at: number) => snippet[0].length >= 8 && (lines[at].includes(snippet[0]) || (lines[at].length >= 8 && snippet[0].includes(lines[at]))),
  ];
  for (const [index, matches] of matchers.entries()) {
    const length = index === 0 ? snippet.length : 1;
    let best: number | undefined;
    for (let at = 0; at + length <= lineCount; at++) {
      if (matches(at) && (best === undefined || distance(at, claimedStart) < distance(best, claimedStart))) {
        best = at;
      }
    }
    if (best !== undefined) {
      const startLine = best + 1;
      const endLine = Math.min(startLine + Math.max(span, length - 1), lineCount);
      return { startLine, endLine, corrected: startLine !== claimedStart };
    }
  }
  return claimed;
}

/** Anchors each suggestion to a changed file and line range, or moves it to General. */
export async function alignSuggestions(
  suggestions: readonly AiSuggestion[],
  paths: readonly string[],
  readFile: (path: string) => Promise<string | undefined>,
): Promise<AlignedSuggestion[]> {
  const cache = new Map<string, Promise<string | undefined>>();
  const read = (path: string) => {
    if (!cache.has(path)) {
      cache.set(path, readFile(path));
    }
    return cache.get(path)!;
  };

  const aligned: AlignedSuggestion[] = [];
  for (const suggestion of suggestions) {
    const file = suggestion.file === null ? undefined : matchFile(suggestion.file, paths);
    const content = file === undefined ? undefined : await read(file);
    const range = content === undefined ? undefined : alignLines(suggestion, content.split('\n'));
    if (file === undefined || content === undefined || range === undefined) {
      aligned.push(toGeneral(suggestion));
      continue;
    }
    aligned.push({
      file,
      startLine: range.startLine,
      endLine: range.endLine,
      title: suggestion.title,
      comment: suggestion.comment,
      codeSnippet: content.split('\n').slice(range.startLine - 1, range.endLine).join('\n'),
      corrected: range.corrected,
    });
  }
  return aligned;
}

/** Keeps the original location in the text so nothing is lost when a suggestion cannot be anchored. */
function toGeneral(suggestion: AiSuggestion): AlignedSuggestion {
  let comment = suggestion.comment;
  if (suggestion.file !== null) {
    const location = suggestion.startLine === null ? suggestion.file : `${suggestion.file}:${suggestion.startLine}`;
    comment = `(\`${location}\`) ${comment}`.trim();
  }
  return {
    file: null,
    startLine: null,
    endLine: null,
    title: suggestion.title,
    comment,
    codeSnippet: suggestion.codeSnippet,
    corrected: false,
  };
}

function snippetLines(snippet: string | null): string[] {
  return (snippet ?? '')
    .split('\n')
    .map((l) => normalizeLine(l.replace(/^[+-](?![+-])/, '')))
    .filter((l) => l.length > 0);
}

function normalizeLine(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

function distance(index: number, claimedStart: number | null): number {
  return claimedStart === null ? index : Math.abs(index + 1 - claimedStart);
}
