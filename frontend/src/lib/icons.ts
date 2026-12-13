import type { IconName } from '../components/Icon.astro';

/** Pick an icon for a free-text skill/tag/category, so new content gets a sensible picture automatically. */
export function iconFor(text = ''): IconName {
  const t = text.toLowerCase();
  if (/embedded|firmware|hardware|pcb|circuit/.test(t)) return 'cpu';
  if (/vision|yolo|camera|image/.test(t)) return 'vision';
  if (/ai|ml|learning|neural|brain/.test(t)) return 'brain';
  if (/iot|wifi|wireless|network|sensor/.test(t)) return 'iot';
  if (/robot|rover|ros|drone|agri/.test(t)) return 'bot';
  if (/web|full ?stack|frontend|backend|app|code|software/.test(t)) return 'code';
  if (/assist|haptic|health/.test(t)) return 'sparkles';
  if (/raspberry|jetson|arduino|esp/.test(t)) return 'board';
  return 'sparkles';
}
