export function formatConfigConflict(oldNames: readonly string[], newName: string): string {
  const list = formatNameList(oldNames);
  const noun = oldNames.length === 1 ? 'an old name' : 'old names';

  return `config.json sets ${newName} and also ${list}, ${noun} for settings that ${newName} now holds; copy any value you still need into ${newName}, then delete ${list}`;
}

function formatNameList(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
