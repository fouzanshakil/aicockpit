import { promises as fs } from 'fs';
import * as path from 'path';

export type NewKind = 'skill' | 'agent' | 'command' | 'cursor-rule';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export function validName(n: string): boolean { return NAME_RE.test(n); }

/** Path and contents for a new item. Never overwrites: createItem fails if the file exists. */
export function templateFor(kind: NewKind, root: string, name: string): { file: string; content: string } {
  switch (kind) {
    case 'skill':
      return { file: path.join(root, '.claude', 'skills', name, 'SKILL.md'),
        content: `---\nname: ${name}\ndescription: Describe when Claude should use this skill.\n---\n\n# ${name}\n\nInstructions go here.\n` };
    case 'agent':
      return { file: path.join(root, '.claude', 'agents', `${name}.md`),
        content: `---\nname: ${name}\ndescription: Describe when to delegate to this agent.\ntools: Read, Grep, Glob\n---\n\nYou are ${name}. Describe your role here.\n` };
    case 'command':
      return { file: path.join(root, '.claude', 'commands', `${name}.md`),
        content: `---\ndescription: What /${name} does\n---\n\nPrompt for /${name}. Use $ARGUMENTS for input.\n` };
    case 'cursor-rule':
      return { file: path.join(root, '.cursor', 'rules', `${name}.mdc`),
        content: `---\ndescription: When this rule applies\nglobs: []\nalwaysApply: false\n---\n\nRule text goes here.\n` };
  }
}

export async function createItem(kind: NewKind, root: string, name: string): Promise<string> {
  if (!validName(name)) throw new Error('Name must be lowercase letters, digits and hyphens.');
  const { file, content } = templateFor(kind, root, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
  return file;
}
