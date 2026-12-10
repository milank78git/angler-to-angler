package app.anglers.journal;

import java.util.Currency;

/** Keep credit denominations independent of the buyer's regional Play price. */
final class PlayProducts {
  enum Pack {
    SMALL("credits_50", "credits_50_czk", 50), LARGE("credits_100", "credits_100_czk", 100);

    final String sku;
    final String legacySku;
    final int credits;

    /** Associate both generations of product IDs with the same credit entitlement. */
    Pack(String sku, String legacySku, int credits) {
      this.sku = sku;
      this.legacySku = legacySku;
      this.credits = credits;
    }

    /** Offer only the currency-independent products for a new checkout. */
    static Pack checkout(String sku) {
      for (Pack pack : values()) if (pack.sku.equals(sku)) return pack;
      return null;
    }

    /** Recover earlier paid purchases without advertising their retired product IDs. */
    static Pack receipt(String sku) {
      for (Pack pack : values()) if (pack.sku.equals(sku) || pack.legacySku.equals(sku)) return pack;
      return null;
    }
  }

  /** Accept a priced, ordinary buy option while leaving all currency conversion to Play. */
  static boolean eligible(String currency, long micros, String price, String token,
      String offerId, boolean rental, boolean preorder) {
    if (rental || preorder || (offerId != null && !offerId.isEmpty()) || micros <= 0
        || micros > 9_007_199_254_740_991L || price == null || price.trim().isEmpty()
        || token == null || token.isEmpty() || currency == null || !currency.matches("[A-Z]{3}")) return false;
    try {
      return Currency.getInstance(currency).getDefaultFractionDigits() >= 0;
    } catch (IllegalArgumentException unsupported) {
      return false;
    }
  }
}
