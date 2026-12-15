export function toggleCase(text: string): string {
  let toggled = '';

  for (const character of text) {
    const upper = character.toUpperCase();

    toggled += character === upper ? character.toLowerCase() : upper;
  }

  return toggled;
}
