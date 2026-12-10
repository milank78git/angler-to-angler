import { seasonalDay, sizeTerms } from './fish-catalogue.js';
import { forFishingDate, scopedFishRules } from './fish-rules.js';
import { validDay } from './domain.js';
import { displayDay, esc, link, t } from './ui.js';

/** Render one dated national reference in both the lookup screen and a private catch draft. */
export function nationalRulesHtml(data, site, type, latin, day, lookup = false) {
  /** Render the dated status with the original authority link and verification date. */
  function entry(rule) {
    const source = data.rules.sources[rule.source];
    const status = forFishingDate(rule, source, day);
    let value;
    if (status === 'unverified') value = t('dated_rules.unverified_date');
    else if (rule.closed)
      value =
        t(status === 'closed' ? 'dated_rules.active' : 'dated_rules.outside') +
        ' · ' +
        rule.closed.map(seasonalDay).join(' – ');
    else value = sizeTerms(rule).join(' · ');
    return (
      '<p data-rule-status="' +
      status +
      '">' +
      esc(value) +
      '</p><p class="meta">' +
      link(source.url, source.title) +
      ' · ' +
      esc(t('seasons.checked')) +
      ' ' +
      esc(displayDay(source.checked)) +
      '</p>'
    );
  }

  /** Associate the rule group with its localized heading and an explicit missing-evidence message. */
  function section(id, title, rows, missing) {
    return (
      '<section class="surface"' +
      (lookup ? ' id="' + id + '"' : '') +
      '><h3>' +
      esc(t(title)) +
      '</h3>' +
      (rows.length ? rows.map(entry).join('') : '<p>' + esc(t(missing)) + '</p>') +
      '</section>'
    );
  }

  let result = '<h2>' + esc(t('dated_rules.national')) + '</h2>';
  if (!type || !validDay(day)) {
    result += '<p>' + esc(t(type ? 'dated_rules.choose_date' : 'dated_rules.choose_class')) + '</p>';
  } else {
    const rules = scopedFishRules(data.rules, site.country, type, latin);
    if (rules.water.length) result += section('lookup-water', 'fish_rules.water_conditions', rules.water, '');
    if (latin) {
      result +=
        section(
          'lookup-size',
          'fish_rules.size',
          rules.species.filter((rule) => sizeTerms(rule).length),
          'fish_rules.size_unverified',
        ) +
        section(
          'lookup-closure',
          'fish_rules.species_conditions',
          rules.species.filter((rule) => rule.closed),
          'fish_rules.no_species_conditions',
        );
    } else
      result +=
        '<p>' + esc(t(lookup ? 'dated_rules.choose_species' : 'catch_picker.unidentified_rules')) + '</p>';
  }
  return result + '<p>' + esc(t('dated_rules.local')) + ' ' + link(site.source, site.name) + '</p>';
}
