import { promises as fs } from 'fs';
import { homedir } from 'os';
import { basename, extname, isAbsolute, join } from 'path';

export interface SkillInfo {
  name: string;
  description?: string;
  /** Absolute path of the skill's Markdown file. */
  path: string;
  /** The configured directory the skill was found in. */
  source: string;
}

/**
 * Finds skills in the configured directories (relative to the repository root, absolute, or `~/…`).
 * A skill is either a `<dir>/<name>/SKILL.md` folder or a Markdown file directly inside the directory.
 */
export async function scanSkills(root: string, skillPaths: readonly string[]): Promise<SkillInfo[]> {
  const skills: SkillInfo[] = [];
  for (const source of skillPaths) {
    const dir = resolveDir(root, source);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      let path: string | undefined;
      let fallbackName = entry.name;
      if (entry.isDirectory()) {
        path = join(dir, entry.name, 'SKILL.md');
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') {
        path = join(dir, entry.name);
        fallbackName = basename(entry.name, extname(entry.name));
      }
      const content = path && (await fs.readFile(path, 'utf8').catch(() => undefined));
      if (!path || content === undefined) {
        continue;
      }
      const meta = parseFrontmatter(content);
      skills.push({ name: meta.name || fallbackName, description: meta.description, path, source });
    }
  }
  return skills;
}

function resolveDir(root: string, source: string): string {
  if (source === '~' || source.startsWith('~/')) {
    return join(homedir(), source.slice(1));
  }
  return isAbsolute(source) ? source : join(root, source);
}

/** Reads `name` and `description` from a leading YAML frontmatter block. */
export function parseFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) {
    return {};
  }
  const field = (key: string) => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(match[1]);
    return line ? line[1].trim().replace(/^(['"])(.*)\1$/, '$2') : undefined;
  };
  return { name: field('name'), description: field('description') };
}
