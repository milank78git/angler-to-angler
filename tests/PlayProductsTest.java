package app.anglers.journal;

/** Exercise localized prices and legacy receipt recovery without a Play account. */
public final class PlayProductsTest {
  /** Fail immediately when a price or entitlement would be misclassified. */
  private static void check(boolean condition, String message) {
    if (!condition) throw new AssertionError(message);
  }

  /** Apply the production standard-offer predicate to a regional quote. */
  private static boolean quote(String currency, long micros, String price) {
    return PlayProducts.eligible(currency, micros, price, "provider-offer-token", null, false, false);
  }

  /** Verify native checkout eligibility independently of store-account configuration. */
  public static void main(String[] args) {
    check(quote("GBP", 1_990_000L, "£1.99"), "A British buyer must see the Play price in pounds");
    check(quote("EUR", 2_490_000L, "2,49 €"), "A euro price must not be pegged to the credit count");
    check(quote("JPY", 300_000_000L, "￥300"), "A zero-decimal currency is a valid Play quote");
    check(quote("CZK", 49_000_000L, "49 K\u010d"), "Czech regional pricing also comes from Play");
    check(quote("KWD", 990_000L, "KWD 0.990"), "A three-decimal currency keeps its provider price");
    check(!quote("GBP", 0, "Free") && !quote("GBP", -1, "£-1"), "Credit packs need a positive price");
    check(!quote("GBP", Long.MAX_VALUE, "£1"), "Native quotes must remain exact in JavaScript");
    check(!quote("gbp", 1, "£1") && !quote("GB", 1, "£1") && !quote("ZZZ", 1, "?"), "Reject invalid currencies");
    check(!quote("XXX", 1, "?") && !quote(null, 1, "£1"), "Require a real payment currency");
    check(!quote("GBP", 1, " ") && !quote("GBP", 1, null), "Never invent a missing localized display price");
    check(!PlayProducts.eligible("GBP", 1, "£1", "", null, false, false), "A quote needs its exact offer token");
    check(!PlayProducts.eligible("GBP", 1, "£1", "token", "discount", false, false), "Do not advertise unsupported discounts");
    check(!PlayProducts.eligible("GBP", 1, "£1", "token", null, true, false), "Credits are not rentals");
    check(!PlayProducts.eligible("GBP", 1, "£1", "token", null, false, true), "Credits are not preorders");
    for (PlayProducts.Pack pack : PlayProducts.Pack.values()) {
      check(PlayProducts.Pack.checkout(pack.sku) == pack, "New products must be offered");
      check(PlayProducts.Pack.receipt(pack.sku) == pack, "New products must deliver");
      check(PlayProducts.Pack.checkout(pack.legacySku) == null, "Retired products must not be offered");
      check(PlayProducts.Pack.receipt(pack.legacySku) == pack, "Earlier paid receipts must still deliver");
    }
    check(PlayProducts.Pack.receipt("credits_50").credits == 50, "Small pack entitlement changed");
    check(PlayProducts.Pack.receipt("credits_100").credits == 100, "Large pack entitlement changed");
    check(PlayProducts.Pack.receipt("credits_500") == null && PlayProducts.Pack.checkout(null) == null,
        "Unknown product IDs must not reach delivery or checkout");
  }
}
