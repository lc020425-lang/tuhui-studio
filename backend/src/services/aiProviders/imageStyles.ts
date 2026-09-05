/** Style prefixes are disabled; the model follows the user prompt as written. */
export function imageStylePrefix(_style?: string): string {
  return '';
}

export function applyImageStyle(prompt: string, _style?: string, negPrompt?: string): string {
  return negPrompt?.trim() ? `${prompt}\nAvoid: ${negPrompt.trim()}` : prompt;
}
