import { displayProficiencyName } from '../proficiency';
export function peopleSearchPrompt(
  scope?: { id: string; label: string },
  hierarchy?: { id: string; name: string },
) {
  return `Find people${scope ? ` in ${scope.label.slice(0, 80)}` : ' in my authorized scopes'}. First ask what work, skill or certificate I need if none is known. Use only criteria I request and keep minimum level and other filters optional. Use conversational search, not a saved demand form.${scope ? ` Selected Analytics scope ID: ${scope.id}. Keep this scope unless I change it.` : ' Use the authorized union unless I narrow the scope.'}${hierarchy ? ` Selected hierarchy filter ID: ${hierarchy.id} (${hierarchy.name.slice(0, 80)}). Keep this narrowing filter unless I change it.` : ''}`;
}
export function peopleSearchUserText(content: string) {
  if (
    !content.startsWith('Find people') ||
    !content.includes('Use conversational search, not a saved demand form.')
  )
    return content;
  if (content.includes('\nUser requirements:\n'))
    return content.split('\nUser requirements:\n').slice(1).join('\nUser requirements:\n');
  return content.split('. First ask')[0];
}
export function peopleCriterionLabel(criterion: string) {
  const level = criterion.match(/\b(?:proficiency\s+)?(?:L|level\s+)([1-4])\s+or above\b/i);
  if (level?.[1] === '1') return 'Any level';
  if (level) return `${displayProficiencyName(Number(level[1]))}+`;
  if (criterion.startsWith('Current approved credential')) return 'Current approved certificate';
  return criterion;
}
