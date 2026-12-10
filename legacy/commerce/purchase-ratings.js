import { ratingForm, bindRatingForm } from '../../app/src/main/assets/tip-ratings.js';
import { rpc } from '../../app/src/main/assets/profile-api.js';
import { t } from '../../app/src/main/assets/ui.js';

/** Historical buyers can rate an acquired copy. */
export function purchaseRating(item) {
  return item.purchased ? ratingForm(item, t('tip_ratings.rate_purchased_tip'), true) : '';
}

/** Use the historical buyer contract only in the archived market. */
export function bindPurchaseRating(view, nav, id) {
  bindRatingForm(view, nav, {
    once: t('tip_ratings.you_can_rate_each_purchase_once'),
    conflict: t('tip_ratings.this_purchase_was_already_rated_loading_the'),
    submit: (scores) => rpc('market_rate', { offer_id: id, ...scores }),
  });
}
