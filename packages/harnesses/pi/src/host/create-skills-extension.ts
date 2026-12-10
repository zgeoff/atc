import { formatSkillsForPrompt, loadSkills } from '@earendil-works/pi-coding-agent';
import type { Extension } from '@earendil-works/pi-durable';
import { defineExtension, section } from '@earendil-works/pi-durable';

// One section that lists the turn's skills. It renders the same on every turn with the same
// skills, so the provider's prompt cache holds. Only the listed folders load, never the defaults
// of a pi install.
export function createSkillsExtension(folders: readonly string[], cwd: string): Extension {
  const loaded = loadSkills({
    cwd,
    agentDir: cwd,
    skillPaths: [...folders],
    includeDefaults: false,
  });

  const rendered = formatSkillsForPrompt(loaded.skills, 'read');

  return defineExtension({
    name: 'atc-skills',
    sections: [section('atc-skills', () => (rendered === '' ? undefined : rendered))],
  });
}
