const DISALLOWED_TOOLS_FLAGS = ['--disallowedTools', '--disallowed-tools'];

// The tool rules every --disallowedTools in an entry's args denies. The flag is variadic, so it
// takes each value up to the next flag, and a rule such as "Bash(git push:*)" holds a space, so a
// value is never split.
export function parseClaudeDisallowedToolsFlag(claudeArgs: readonly string[]): readonly string[] {
  const rules: string[] = [];

  for (let index = 0; index < claudeArgs.length; index += 1) {
    const arg = claudeArgs[index] ?? '';
    const inline = DISALLOWED_TOOLS_FLAGS.find((flag) => arg.startsWith(`${flag}=`));

    if (inline !== undefined) {
      rules.push(arg.slice(inline.length + 1));
      continue;
    }

    if (!DISALLOWED_TOOLS_FLAGS.includes(arg)) {
      continue;
    }

    while (index + 1 < claudeArgs.length && !(claudeArgs[index + 1] ?? '').startsWith('-')) {
      index += 1;

      rules.push(claudeArgs[index] ?? '');
    }
  }

  return rules.filter((rule) => rule.trim() !== '');
}
