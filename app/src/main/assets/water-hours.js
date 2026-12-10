import { today } from './domain.js';
import { displayDay, t } from './ui.js';

/** A malformed or partial set of windows cannot describe the permitted hours for the day. */
function formatWindows(windows) {
  if (!Array.isArray(windows)) return '';
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const ranges = [];
  for (const window of windows) {
    if (!Array.isArray(window) || window.length < 2 || window.length > 3) return '';
    const [from, until, note] = window;
    if (
      typeof from !== 'string' ||
      typeof until !== 'string' ||
      !clock.test(from) ||
      !(until === '24:00' || clock.test(until)) ||
      from === until ||
      (window.length === 3 && (typeof note !== 'string' || !note.trim()))
    )
      return '';
    ranges.push(from + '–' + until + (note ? ' (' + note + ')' : ''));
  }
  return ranges.join(', ');
}

/** Display only the windows verified for this water on an exact Prague calendar day. */
export function attachFishingHours(host, site, view) {
  const calendar = site.fishingHours;
  if (!calendar || site.country !== 'CZ' || site.provider !== 'CRS') return;
  let timer;

  /** Refresh the offline row after a whole UTC hour or a WebView resume crosses Prague midnight. */
  function render() {
    clearTimeout(timer);
    if (!view.active()) return;
    const day = today('Europe/Prague');
    const hours = formatWindows(calendar[day]);
    host.hidden = !hours;
    host.textContent = hours ? t('waters.fishing_hours') + ' · ' + displayDay(day) + ' · ' + hours : '';
    timer = setTimeout(render, 3600000 - (Date.now() % 3600000));
  }
  /** Android can suspend the hourly timer while the app is in the background. */
  const resume = () => {
    if (!document.hidden) render();
  };
  document.addEventListener('visibilitychange', resume);
  const dispose = view.dispose;
  view.dispose = () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', resume);
    dispose();
  };
  render();
}
