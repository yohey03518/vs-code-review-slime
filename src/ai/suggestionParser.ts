export interface AiSuggestion {
  file: string | null;
  startLine: number | null;
  endLine: number | null;
  title: string;
  comment: string;
  codeSnippet: string | null;
}

const ARRAY_KEYS = ['suggestions', 'findings', 'comments', 'items', 'issues'];

/**
 * Extracts the suggestion array from an AI answer. Accepts bare JSON, a fenced ```json block, or JSON
 * surrounded by prose. Throws when no JSON array can be found.
 */
export function parseSuggestions(text: string): AiSuggestion[] {
  const items = extractArray(text);
  if (!items) {
    throw new Error('The AI answer does not contain a JSON array of suggestions.');
  }
  return items.flatMap((item) => {
    const suggestion = normalize(item);
    return suggestion ? [suggestion] : [];
  });
}

/** Like parseSuggestions, but returns undefined instead of throwing. */
export function tryParseSuggestions(text: string): AiSuggestion[] | undefined {
  try {
    return parseSuggestions(text);
  } catch {
    return undefined;
  }
}

function extractArray(text: string): unknown[] | undefined {
  const candidates = [text.trim()];
  for (const match of text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)) {
    candidates.push(match[1].trim());
  }
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start !== -1 && end > start) {
    candidates.push(text.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    const array = asArray(tryJson(candidate));
    if (array) {
      return array;
    }
  }
  return undefined;
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asArray(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) {
    return value;
  }
  if (value && typeof value === 'object') {
    for (const key of ARRAY_KEYS) {
      const nested = (value as Record<string, unknown>)[key];
      if (Array.isArray(nested)) {
        return nested;
      }
    }
  }
  return undefined;
}

function normalize(item: unknown): AiSuggestion | undefined {
  if (!item || typeof item !== 'object') {
    return undefined;
  }
  const raw = item as Record<string, unknown>;
  const title = text(raw.title);
  const comment = text(raw.comment) || text(raw.body) || text(raw.description);
  if (!title && !comment) {
    return undefined;
  }
  let startLine = line(raw.startLine ?? raw.line);
  let endLine = line(raw.endLine) ?? startLine;
  if (startLine !== null && endLine !== null && endLine < startLine) {
    [startLine, endLine] = [endLine, startLine];
  }
  return {
    file: text(raw.file) || null,
    startLine,
    endLine,
    title,
    comment,
    codeSnippet: text(raw.codeSnippet) || null,
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function line(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null;
}
