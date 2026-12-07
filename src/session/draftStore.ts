import { promises as fs } from 'fs';
import { dirname } from 'path';
import { ReviewDraft } from '../types';

export const DRAFT_VERSION = 1;

export function serializeDraft(draft: ReviewDraft): string {
  return JSON.stringify(draft, null, 2) + '\n';
}

export function parseDraft(text: string): ReviewDraft {
  const draft = JSON.parse(text) as ReviewDraft;
  if (draft.version !== DRAFT_VERSION) {
    throw new Error(`Unsupported review draft version: ${draft.version}`);
  }
  if ((draft.mode !== 'branch' && draft.mode !== 'commits') || typeof draft.headCommit !== 'string') {
    throw new Error('Review draft is missing required fields');
  }
  if (!Array.isArray(draft.commits) || !Array.isArray(draft.viewedFiles) || !Array.isArray(draft.comments)) {
    throw new Error('Review draft is missing required fields');
  }
  return draft;
}

/** Returns undefined when the draft file does not exist. */
export async function readDraftText(path: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}

export async function writeDraftText(path: string, text: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, text, 'utf8');
}

export async function removeDraft(path: string): Promise<void> {
  await fs.rm(path, { force: true });
}
