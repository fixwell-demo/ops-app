/** The start of a message on one line, for a list. */
export function excerpt(text: string, max = 140): string {
  // By code point, so that the cut does not split a character.
  const characters = [...text.replace(/\s+/g, ' ').trim()];
  return characters.length > max ? `${characters.slice(0, max).join('')}…` : characters.join('');
}
