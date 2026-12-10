import { today, validDay } from './domain.js';
import { displayDay, t } from './ui.js';

// These two journal identities predate the RIS catalogue. Other CRS keys already contain its SID.
const pilotSids = new Map([
  ['CZ:401001', '4615401'],
  ['CZ:401009', '4615408'],
]);

/** Read all applicable time windows together, including any qualifications on the published hours. */
export function risHours(conditions, day) {
  const hours = conditions?.denniDobaLovu;
  const closures = conditions?.kratkodobeHajeni ?? [];
  const rules = conditions?.podminkaLovu ?? [];
  if (!Array.isArray(hours) || !Array.isArray(closures) || !Array.isArray(rules)) return '';
  // The official card suppresses the hours during a temporary closure. Condition 8 governs fishing itself.
  if (
    closures.some((row) => row?.platny !== false) ||
    rules.some(
      (row) =>
        row?.druhPodminkyLovu?.id === 8 && row.platny !== false && (row.jeZakazano !== false || row.poznamka),
    )
  )
    return '';
  const ranges = new Set();
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  for (const row of hours) {
    if (row?.platny === false) continue;
    if (row?.platny !== true || !validDay(row.datumOd) || !validDay(row.datumDo)) return '';
    if (day < row.datumOd || day > row.datumDo) continue;
    if (
      row.jeZakazano !== false ||
      typeof row.hodOd !== 'string' ||
      typeof row.hodDo !== 'string' ||
      !clock.test(row.hodOd) ||
      !(clock.test(row.hodDo) || row.hodDo === '24:00') ||
      row.hodOd === row.hodDo
    )
      return '';
    const note = row.poznamka ?? '';
    if (typeof note !== 'string') return '';
    ranges.add(row.hodOd + '–' + row.hodDo + (note.trim() ? ' (' + note.trim() + ')' : ''));
  }
  return [...ranges].join(', ');
}

/** Keep the optional detail row scoped to this water and the current Prague calendar day. */
export function attachFishingHours(host, site, view) {
  if (site.country !== 'CZ' || site.provider !== 'CRS') return;
  const sid = pilotSids.get(site.key) ?? /^CZ:CRS:(\d{1,30})$/.exec(site.key)?.[1];
  if (!sid) return;
  const zone = 'Europe/Prague';
  let requestedDay, request, timer;

  /** Refresh on a new local day or a reconnect, dropping stale or failed responses silently. */
  async function refresh(force = false) {
    const day = today(zone);
    if (!view.active() || (!force && requestedDay === day)) return;
    requestedDay = day;
    request?.abort();
    const current = new AbortController();
    request = current;
    host.hidden = true;
    host.textContent = '';
    try {
      const response = await fetch('fishing-hours.json?' + new URLSearchParams({ sid, day }), {
        signal: current.signal,
        cache: 'no-store',
      });
      if (!response.ok) return;
      const hours = risHours(await response.json(), day);
      if (hours && !current.signal.aborted && view.active() && today(zone) === day) {
        host.textContent = t('waters.fishing_hours') + ' · ' + displayDay(day) + ' · ' + hours;
        host.hidden = false;
      }
    } catch {
      // The detail stays usable when RIS is unreachable or returns an unreadable card.
    }
  }

  /** Prague midnight always falls on a whole UTC hour, including on clock-change days. */
  function checkDay() {
    clearTimeout(timer);
    refresh();
    timer = setTimeout(checkDay, 3600000 - (Date.now() % 3600000));
  }
  /** Retry on connection recovery even if the date has stayed the same. */
  const reconnect = () => refresh(true);
  /** Recheck the date after Android resumes its WebView timers. */
  const resume = () => {
    if (!document.hidden) checkDay();
  };
  window.addEventListener('online', reconnect);
  document.addEventListener('visibilitychange', resume);
  const dispose = view.dispose;
  view.dispose = () => {
    clearTimeout(timer);
    request?.abort();
    window.removeEventListener('online', reconnect);
    document.removeEventListener('visibilitychange', resume);
    dispose();
  };
  checkDay();
}
