package app.anglers.journal.smoke;

import org.json.JSONArray;
import org.json.JSONObject;

/** Exercise free reading and rating through the installed Android bridge. */
final class MarketChecks {
  private static final String ID="06ff0538-e318-4fab-acfe-bc1f8fd30127";
  private static final String WATER="CZ:401009";
  private JSONObject rating;
  JSONObject response(String op, JSONObject request) throws Exception {
    if (!"tips".equals(op)) throw new AssertionError(op);
    JSONObject item=new JSONObject().put("id",ID).put("revision",2).put("title","River float")
        .put("species","Carp").put("day","2026-01-01").put("access","shore").put("author","Pilot angler").put("water",WATER);
    JSONObject args=request.getJSONObject("args");
    switch(request.getString("op")) {
      case "count":
        return new JSONObject().put("count", WATER.equals(args.getString("water")) ? 1 : 0);
      case "list":
        JSONArray items = new JSONArray();
        if (args.isNull("water") || WATER.equals(args.getString("water"))) items.put(item);
        return new JSONObject().put("items",items);
      case "detail": return item.put("technique","Fish along the reeds.").put("mine",false)
          .put("myRating",rating==null?JSONObject.NULL:rating);
      case "rate":
        if (!ID.equals(args.getString("offer_id")) || args.getInt("expected_revision")!=2)
          throw new AssertionError("Incorrect rating target");
        rating=new JSONObject().put("accuracy",args.getInt("accuracy")).put("technique",args.getInt("technique"))
            .put("match",args.getInt("preview_match"));
        return new JSONObject().put("rated",true);
      default: throw new AssertionError(request.getString("op"));
    }
  }

  void run(Runner app) throws Exception {
    app.clickReady("#tabwaters");
    app.clickReady("#home-market");
    app.clickReady("#market-create");
    app.waitFor("document.querySelector('#offer-country').value==='CZ'"
        + " && !!document.querySelector('#offer-species option[value=\"Esox lucius\"]')"
        + " && !document.querySelector('#offer-species option[value=\"Alepocephalus agassizii\"]')");
    app.clickReady("#back");
    app.clickReady("#offer-0");
    app.waitFor("document.querySelector('#market-technique')?.textContent==='Fish along the reeds.' && !document.querySelector('#market-buy') && !window.PlayMarket");
    app.clickReady("#rating-editor summary");
    app.clickReady("input[name=accuracy][value='5']");
    app.clickReady("input[name=technique][value='4']");
    app.clickReady("input[name=match][value='3']");
    app.clickReady("#submit-rating");
    app.clickReady("#confirmation-accept");
    app.waitFor("!!document.querySelector('#my-rating') && !document.querySelector('#rating-form')");
    app.capture("community-tip-rating");
  }
}
