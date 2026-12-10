package app.anglers.journal;

import android.app.Activity;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Executes the journal's allowed RPCs and delivers replies only to the original active account. */
final class JournalProfileRequests implements AutoCloseable {
  private final ExecutorService interactive = worker(), transfers = worker();

  /** Bound queued request bodies and preserve submission order within each lane. */
  private static ExecutorService worker() {
    return new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(24));
  }
  private final Activity activity;
  private final String subject;
  private final Consumer<String> evaluate;

  /** Bind the authenticated request worker to the original activity and account. */
  JournalProfileRequests(Activity activity, String subject, Consumer<String> evaluate) {
    this.activity = activity;
    this.subject = subject;
    this.evaluate = evaluate;
  }

  /** Validate the requested journal operation before dispatching it for the active subject. */
  void request(int id, String operation, String body) {
    if (operation == null) {
      reply(id, 400, "null");
      return;
    }
    switch (operation) {
      case "my_details":
      case "profile":
      case "card":
      case "directory":
      case "water_discussion":
      case "discussion_post":
      case "latest_reply":
      case "discussion_reply":
      case "discussion_withdraw":
      case "discussion_helpful":
      case "report_parking_note":
      case "report_content":
      case "discussion_report":
      case "public_card_options":
      case "public_card_publish":
      case "public_card_withdraw":
      case "public_cards":
      case "journal_sync":
      case "parking_waters":
      case "parking_list":
      case "parking_remove":
      case "parking_save":
      case "parking_feedback":
      case "parking_review":
      case "water_rating":
      case "water_rate":
      case "top_waters":
      case "trip_species":
      case "top_species":
      case "water_report":
      case "water_alerts":
      case "activity_state":
      case "activity_change":
      case "activity_summary":
      case "activity_mine":
      case "weekly_enter":
      case "weekly_board":
      case "group_monthly":
      case "weekly_vote":
      case "weekly_report":
      case "weekly_withdraw":
      case "message_inbox":
      case "message_read":
      case "message_history":
      case "message_send":
      case "message_block":
      case "message_report":
      case "message_react":
      case "tips":
      case "groups":
      case "group_catch_post":
      case "group_tip_post":
      case "save_card":
      case "evidence_submit":
      case "evidence_list":
      case "evidence_review":
      case "evidence_decide":
      case "evidence_remove":
        break;
      default:
        reply(id, 400, "null");
        return;
    }
    if (body == null || body.length() > 260000) {
      reply(id, body == null ? 400 : 413, "null");
      return;
    }
    ExecutorService queue = operation.equals("journal_sync") || operation.startsWith("evidence_")
        ? transfers : interactive;
    try {
      queue.execute(() -> dispatch(id, operation, body));
    } catch (RejectedExecutionException full) {
      reply(id, 503, "null");
    }
  }

  /** Distinguish invalid WebView input from a failed upstream response. */
  private void dispatch(int id, String operation, String body) {
    org.json.JSONObject args;
    try (JsonReader reader = new JsonReader(new StringReader(body))) {
      // Android's JSONObject accepts unquoted keys and ignores content after the object.
      if (reader.peek() != JsonToken.BEGIN_OBJECT) throw new IOException("Expected an object");
      reader.skipValue();
      if (reader.peek() != JsonToken.END_DOCUMENT) throw new IOException("Trailing input");
      args = new org.json.JSONObject(body);
    } catch (IOException | org.json.JSONException invalid) {
      reply(id, 400, "null");
      return;
    }
    try {
      org.json.JSONObject result = AccountStore.rpc(activity, new IdentityService(activity), subject, operation, args);
      if ("my_details".equals(operation)) LicenseReminder.remember(activity, subject, result);
      reply(id, 200, result == null ? "null" : result.toString());
    } catch (IdentityService.HttpFailure error) {
      String reason = "pending_review_limit".equals(error.code) ? org.json.JSONObject.quote(error.code) : "null";
      reply(id, error.status, reason);
    } catch (Exception unavailable) {
      reply(id, 503, "null");
    }
  }

  /** Complete every request in the live WebView without exposing a previous owner's response. */
  private void reply(int id, int status, String payload) {
    activity.runOnUiThread(() -> {
      if (activity.isFinishing() || activity.isDestroyed()) return;
      String outcome = subject.equals(AccountStore.active(activity)) ? status + "," + payload : "401,null";
      evaluate.accept("window.profileReply?.(" + id + "," + outcome + ")");
    });
  }

  /** Retire both workers when their WebView closes. */
  @Override public void close() {
    interactive.shutdownNow();
    transfers.shutdownNow();
  }
}
