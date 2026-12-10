import { insertMarkup, replaceMarkup } from './markup.js';
import { techniqueForm } from './technique-form.js';
import { newJournalId } from './journal.js';
import { ratingForm, bindRatingForm } from './tip-ratings.js';
import { fishDirectory } from './fish-catalogue.js';
import { waterPicker, bindWaterPicker } from './water-picker.js';
import { rpc, failure } from './profile-api.js';
import {
  screen,
  by,
  back,
  bindBack,
  t,
  esc,
  button,
  displayDay,
  confirmAction,
  submitChange,
  toast,
} from './ui.js';

/** Call the community tip API with the current verified identity. */
export const tips = (op, args = {}) => rpc('tips', { op, args });
/** Render the route heading with an accessible back action. */
const heading = (label) => back(t('common.back')) + '<h1>' + esc(label) + '</h1>';

/** Include the identifying fields and reader scores on both the list and detail. */
function facts(item, waters, fish) {
  const score = item.offerRating;
  const parts = [
    item.author,
    fish?.names.get(item.species)?.label || item.species,
    displayDay(item.day),
    waters.byKey.get(item.water)?.name,
    t({ shore: 'market.from_shore', boat: 'market.from_a_boat', both: 'market.shore_or_boat' }[item.access]),
  ];
  return (
    '<p>' +
    parts.filter(Boolean).map(esc).join(' · ') +
    '</p><p>' +
    (score?.count
      ? t('market.this_tips_rating') +
        ' · ' +
        esc(score.average) +
        ' / 5 · ' +
        t('common.ratings') +
        ' ' +
        esc(score.count)
      : t('common.no_ratings_yet')) +
    '</p>'
  );
}

/** Translate free tip validation and revision errors at the point where they can be resolved. */
function tipError(error) {
  if (error.status === 400 || error.status === 422) return t('tips.invalid');
  if (error.status === 404) return t('tips.unavailable');
  if (error.status === 409) return t('water_activity.the_contribution_changed_refresh_the_screen');
  return failure(error);
}

/** Keep the retry on the current tip screen. */
function retry(view, nav, error) {
  if (!view.active()) return;
  replaceMarkup(
    screen,
    heading(t('tips.title')) +
      '<p role="alert">' +
      esc(tipError(error)) +
      '</p>' +
      button('market-reload', t('common.retry'), 'secondary'),
  );
  bindBack(nav);
  by('market-reload').onclick = () => nav.show();
}

/** Browse all active tips or manage the author's own publications.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export async function marketShelf({ view, nav, waterDirectory }) {
  const { shelf = 'browse', water = null, cursor = null } = view.route;
  let page, fish;
  try {
    [page, fish] = await Promise.all([
      tips('list', { shelf, water, before: cursor }),
      fishDirectory().catch(() => null),
    ]);
  } catch (error) {
    return retry(view, nav, error);
  }
  if (!view.active()) return;
  const tabs = [
    ['browse', t('market.available')],
    ['mine', t('tips.mine')],
  ];
  if (page.hasArchive) tabs.push(['archive', t('groups.older_tips')]);
  replaceMarkup(
    screen,
    heading(t('tips.title')) +
      '<div class="actions">' +
      tabs
        .map(([key, label]) => button('shelf-' + key, label, key === shelf ? 'primary' : 'secondary'))
        .join('') +
      '</div>' +
      (shelf === 'browse' ? waterPicker('market-water', t('common.water'), t('market.all_waters')) : '') +
      page.items
        .map(
          (item, i) =>
            '<article class="surface"><h3>' +
            esc(item.title) +
            '</h3>' +
            facts(item, waterDirectory, fish) +
            button('offer-' + i, t('market.open_tip'), 'secondary') +
            '</article>',
        )
        .join('') +
      (!page.items.length ? '<p class="empty">' + t('common.no_tips_here_yet') + '</p>' : '') +
      (page.next ? button('market-more', t('market.more_tips'), 'secondary') : '') +
      button('market-create', t('tips.publish'), 'primary'),
  );
  bindBack(nav);
  for (const [key] of tabs) {
    by('shelf-' + key).setAttribute('aria-pressed', String(shelf === key));
    by('shelf-' + key).onclick = () => {
      Object.assign(view.route, { shelf: key, cursor: null, water: null });
      nav.show();
    };
  }
  if (shelf === 'browse') {
    bindWaterPicker('market-water', view, waterDirectory, water);
    by('market-water').onchange = () => {
      const selected = by('market-water').value || null;
      if (selected === water) return;
      Object.assign(view.route, { water: selected, cursor: null });
      nav.show();
    };
  }
  page.items.forEach((item, i) => {
    by('offer-' + i).onclick = () => nav.open('marketDetail', { id: item.id, archived: shelf === 'archive' });
  });
  if (page.next)
    by('market-more').onclick = () => nav.open('marketShelf', { shelf, water, cursor: page.next });
  by('market-create').onclick = () => nav.open('marketEditor', { water });
}

/** Read the published instructions and rate another angler's tip.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export async function marketDetail({ view, nav, waterDirectory }) {
  const { id } = view.route;
  let item, fish;
  try {
    [item, fish] = await Promise.all([
      tips(view.route.archived ? 'archive' : 'detail', { offer_id: id }),
      fishDirectory().catch(() => null),
    ]);
  } catch (error) {
    return retry(view, nav, error);
  }
  if (!view.active()) return;
  replaceMarkup(
    screen,
    heading(item.title) +
      '<article class="surface">' +
      facts(item, waterDirectory, fish) +
      '<h2>' +
      t('market.fishing_technique') +
      '</h2><p class="discussion-body" id="market-technique">' +
      esc(item.technique) +
      '</p></article>' +
      (item.withdrawn ? '<p>' + t('market.withdrawn') + '</p>' : '') +
      (!view.route.archived && !item.mine && !item.withdrawn
        ? ratingForm(
            item,
            t('market.this_tips_rating'),
            Number.isSafeInteger(item.revision) && item.revision > 0,
          )
        : '') +
      (item.mine && !item.withdrawn
        ? button('market-edit', t('groups.edit_tip'), 'secondary') +
          button('market-withdraw', t('market.withdraw'), 'danger')
        : ''),
  );
  bindBack(nav);
  bindRatingForm(view, nav, {
    once: t('tips.rate_once'),
    conflict: t('water_activity.the_contribution_changed_refresh_the_screen'),
    submit: (scores) => tips('rate', { offer_id: id, expected_revision: item.revision, ...scores }),
  });
  if (by('market-edit')) by('market-edit').onclick = () => nav.open('marketEditor', { id });
  if (by('market-withdraw'))
    by('market-withdraw').onclick = async () => {
      if (
        !(await confirmAction({
          title: t('market.withdraw'),
          message: item.title,
          accept: t('market.withdraw'),
          destructive: true,
        }))
      )
        return;
      await submitChange(
        view,
        () => tips('withdraw', { offer_id: id }),
        () => nav.show(),
        (err) => toast(tipError(err)),
      );
    };
}

/**
 * Publish a free community tip using the version displayed to its author.
 * @param {import('../../../../types/screens.js').ScreenContext} context
 */
export async function tipEditor(context) {
  const { view, nav } = context;
  const route = view.route;
  let old, directory;
  try {
    [directory, old] = await Promise.all([
      fishDirectory(),
      route.id ? tips('detail', { offer_id: route.id }) : null,
    ]);
  } catch (error) {
    return retry(view, nav, error);
  }
  if (!view.active()) return;
  if (route.id && (!old?.mine || old.withdrawn)) return retry(view, nav, { status: 404 });
  route.requestId ??= newJournalId();
  techniqueForm(context, old, directory, {
    title: t(old ? 'groups.edit_tip' : 'tips.publish'),
    techniqueLabel: t('market.fishing_technique'),
    previewLabel: t('market.public_preview'),
    invalid: t('tips.invalid'),
    /** Confirm exactly the free content the reader will see before writing the current revision. */
    async review(draft, preview, form) {
      if (
        !(await confirmAction({
          title: t('tips.publish'),
          message: [...preview, draft.technique].join(' · '),
          accept: t('tips.publish'),
        }))
      )
        return;
      await submitChange(
        view,
        () =>
          tips('publish', {
            offer_id: old?.id ?? route.requestId,
            expected_revision: old?.revision ?? 0,
            draft,
          }),
        () => {
          view.dirty = false;
          toast(t('water_activity.contribution_saved'));
          nav.back();
        },
        (error) => {
          toast(tipError(error));
          if (error.status === 409 && !by('market-refresh-editor')) {
            insertMarkup(form, 'afterend', button('market-refresh-editor', t('common.refresh'), 'secondary'));
            by('market-refresh-editor').onclick = () => nav.leave(() => nav.show());
          }
        },
      );
    },
  });
}
