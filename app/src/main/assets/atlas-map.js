import { replaceMarkup } from './markup.js';
import { countryBorders } from './country-lookup.js';
import { atlasMap } from './world-map.js';
import { by, button, esc, link, loc, sectionTitle, t, toast } from './ui.js';

/** Accept only a longitude and latitude pair inside geographic bounds. */
const valid = (p) =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every(Number.isFinite) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90;

/** Use a published coordinate on the water. A polygon centre can lie on land or in a hole. */
export function mapFeature(water, outlines) {
  const polygons = (outlines || [])
    .map((p) => p.map((r) => r.filter(valid)).filter((r) => r.length >= 3))
    .filter((p) => p.length);
  const lines = (water.lines || []).map((l) => l.filter(valid)).filter((l) => l.length >= 2);
  const points = (water.points || water.bounds || []).filter(valid);
  const access = valid(water.access?.pt) ? water.access.pt : null;
  const target = access || points[0] || lines[0]?.[0] || polygons[0]?.[0]?.[0];
  return target ? { target, access, polygons, lines, points } : null;
}

/** Fit published coordinates into the drawing area while reserving space for labels. */
function projection(points, width, height, padding) {
  const cos = Math.max(0.02, Math.cos((points[0][1] * Math.PI) / 180));
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity;
  for (const [lon, lat] of points) {
    left = Math.min(left, lon * cos);
    right = Math.max(right, lon * cos);
    bottom = Math.min(bottom, lat);
    top = Math.max(top, lat);
  }
  const scale = Math.min(
    (width - 2 * padding) / Math.max(0.003, right - left),
    (height - 2 * padding) / Math.max(0.003, top - bottom),
  );
  return ([lon, lat]) => [
    (width / 2 + (lon * cos - (left + right) / 2) * scale).toFixed(1),
    (height / 2 - (lat - (top + bottom) / 2) * scale).toFixed(1),
  ];
}

/** Project each point of a line into an SVG move and line sequence. */
const path = (line, xy) => 'M' + line.map((p) => xy(p).join(' ')).join('L');
/** Load the available locator boundaries for this water's country. */
async function countryOutline(country) {
  const borders = await countryBorders('europe').catch(() => ({}));
  return (borders[country] || []).filter((p) => p.length && p[0].length);
}

/** Give a lone reference point local and national context when the terrain is unavailable. */
function sketch(target, country, neighbours) {
  const xy = projection([target, ...neighbours.map((n) => n.point)], 320, 142, 20);
  /** Close each projected boundary separately so polygon holes are retained. */
  const rings = (polygon, project) => polygon.map((ring) => path(ring, project) + 'Z').join('');
  const [x, y] = xy(target);
  const labelled = [];
  const surroundings = neighbours
    .map(({ point, name }) => {
      const [px, py] = xy(point).map(Number);
      const text = name.length > 18 ? name.slice(0, 17) + '…' : name;
      const anchor = px > 150 ? 'end' : 'start';
      const labelX = px + (anchor === 'end' ? -5 : 5);
      const labelY = py < 22 ? py + 15 : py - 6;
      const left = anchor === 'end' ? labelX - text.length * 6 : labelX;
      const right = left + text.length * 6;
      const clipped = left < 0 || right > 320 || (country.length && right > 234 && labelY > 72);
      const overlaps = labelled.some(
        (box) => left < box.right && right > box.left && Math.abs(labelY - box.y) < 14,
      );
      let label = '';
      if (!clipped && !overlaps) {
        labelled.push({ left, right, y: labelY });
        label = `<text x="${labelX}" y="${labelY}" text-anchor="${anchor}" font-size="10" fill="#334b43">${esc(text)}</text>`;
      }
      return `<circle cx="${px}" cy="${py}" r="3" fill="#49848a"/>${label}`;
    })
    .join('');
  let inset = '';
  if (country.length) {
    const project = projection([target, ...country.flat(2)], 82, 66, 5);
    const [cx, cy] = project(target);
    inset = `<g transform="translate(235 72)"><rect width="82" height="66" rx="5" fill="#f9fbfa"/>
      ${country.map((poly) => '<path fill="#c3d2c6" fill-rule="evenodd" d="' + rings(poly, project) + '"/>').join('')}
      <circle cx="${cx}" cy="${cy}" r="3" fill="#903d20"/></g>`;
  }
  return `<svg viewBox="0 0 320 142" aria-hidden="true"><rect width="320" height="142" fill="#e8f0e6"/>
    ${surroundings}
    <circle cx="${x}" cy="${y}" r="6" fill="#a34a25" stroke="white" stroke-width="2"/>
    <text x="293" y="17" fill="#294237" font-size="13">↑ N</text>${inset}</svg>`;
}

/** Give a point-only record local context from the same offline edition, without inventing a shoreline. */
function nearbyLabels(water, directory, target) {
  const cos = Math.cos((target[1] * Math.PI) / 180);
  const nearby = [];
  for (const other of directory.waters) {
    if (other.key === water.key) continue;
    const point = other.access?.pt || other.points?.[0] || other.bounds?.[0] || other.lines?.[0]?.[0];
    if (!valid(point)) continue;
    const km = 111.2 * Math.hypot((point[0] - target[0]) * cos, point[1] - target[1]);
    if (km > 0.1 && km < 20) nearby.push({ point, name: other.name, km });
  }
  return nearby.sort((a, b) => a.km - b.km).slice(0, 4);
}

/** Resolve the geometry available for this record from the current atlas edition. */
export async function waterFeature(water, directory, fallbackCourse = null) {
  const outlines = water.mapped ? await directory.geography().catch(() => ({})) : {};
  const feature = mapFeature(water, outlines[water.key]);
  if (fallbackCourse?.length && !feature?.polygons.length && !feature?.lines.length) {
    const river = mapFeature({ ...water, lines: fallbackCourse });
    if (river) return { ...river, osmCourse: true };
  }
  return feature;
}

/** Pair pilot landmarks with their legend, and distinguish imported reference points from access sites. */
function detailPins(feature, pilot) {
  if (pilot) {
    return [
      ...pilot.bounds.map((point, i) => ({
        point,
        symbol: String(i + 1),
        kind: 'boundary',
        title: loc(pilot.ends[i]),
      })),
      { point: pilot.danger, symbol: '!', kind: 'restriction', title: loc(pilot.restriction) },
      ...(pilot.access
        ? [{ point: pilot.access.pt, symbol: 'A', kind: 'access', title: loc(pilot.access) }]
        : []),
    ];
  }
  const { target, points, access } = feature;
  const reference = t('atlas_map.reference');
  return [
    ...points
      .filter(([lon, lat]) => lon !== target[0] || lat !== target[1])
      .map((point) => ({
        point,
        symbol: '',
        kind: 'boundary',
        title: reference,
      })),
    {
      point: target,
      symbol: access ? 'A' : '',
      kind: 'access',
      title: access ? t('atlas_map.access') : reference,
    },
  ];
}

/** Mount the shared interactive map only for waters with published coordinates. */
export async function attachAtlasMap(host, water, directory, view, featurePromise, pilot = null) {
  const feature = await featurePromise;
  if (!view.active()) return;
  const isolated = feature && !feature.lines.length && !feature.polygons.length && feature.points.length < 2;
  const country = !feature || isolated ? await countryOutline(water.country) : [];
  if (!view.active()) return;
  let context = '';
  if (isolated) {
    const neighbours = nearbyLabels(water, directory, feature.target);
    if (country.length || neighbours.length) context = sketch(feature.target, country, neighbours);
  } else if (!feature && country.length) {
    const xy = projection(country.flat(2), 320, 142, 9);
    const land = country.map((poly) => poly.map((ring) => path(ring, xy) + 'Z').join('')).join('');
    context =
      '<svg viewBox="0 0 320 142" aria-hidden="true"><path fill="#c3d2c6" fill-rule="evenodd" d="' +
      land +
      '"/></svg>';
  }
  const pins = feature ? detailPins(feature, pilot) : [];
  const legend = pilot
    ? '<ul class="legend">' +
      pins
        .map(
          ({ symbol, kind, title }) =>
            '<li><span class="point ' + kind + '">' + esc(symbol) + '</span>' + esc(title) + '</li>',
        )
        .join('') +
      '</ul>'
    : '';
  const position = feature
    ? esc(t(feature.access ? 'atlas_map.access' : 'atlas_map.reference')) +
      ' · ' +
      feature.target
        .slice()
        .reverse()
        .map((v) => v.toFixed(5))
        .join(', ')
    : esc(t('atlas_map.no_position'));
  replaceMarkup(
    host,
    sectionTitle('map', t('waters.water_map')) +
      (feature ? '<div id="water-detail-map"></div>' : '') +
      (context
        ? '<figure class="water-map-context"' + (feature ? ' hidden' : '') + '>' + context + '</figure>'
        : '') +
      legend +
      '<p class="meta">' +
      position +
      '</p>' +
      button(
        'atlas-map-open',
        t(feature ? 'atlas_map.open' : 'atlas_map.search'),
        'secondary',
        'navigation',
      ) +
      (feature?.osmCourse
        ? '<p class="meta">' +
          link('https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors · ODbL') +
          '</p>'
        : ''),
  );
  by('atlas-map-open').onclick = () => {
    if (!window.Device) return toast(t('waters.directions_are_available_on_android'));
    if (feature) Device.navigate(feature.target[1], feature.target[0]);
    else Device.findWater([water.name, water.area, water.country].filter(Boolean).join(', '));
  };
  if (!feature) return;
  const mapHost = by('water-detail-map');
  if (feature.polygons.length && !feature.lines.length) mapHost.classList.add('water-area');
  const map = atlasMap(mapHost, view.route, null, {
    detail: { name: water.name, pins, context: host.querySelector('.water-map-context') },
  });
  const dispose = view.dispose;
  view.dispose = () => {
    map.dispose();
    dispose();
  };
  map.update(
    [{ key: water.key, points: [feature.target], lines: feature.lines }],
    { [water.key]: feature.polygons },
    water.key,
  );
}
