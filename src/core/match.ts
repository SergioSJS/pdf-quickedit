export function matchesAnyTarget(text: string, targets: string[]): boolean {
  const lower = text.toLowerCase();
  return targets.some((t) => lower.includes(t.toLowerCase()));
}
