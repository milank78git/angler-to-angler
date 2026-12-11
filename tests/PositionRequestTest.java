package app.anglers.journal;

import android.Manifest;
import android.app.Activity;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.SystemClock;
import java.util.*;

/** Execute the production request state machine against controllable Android service boundaries. */
public final class PositionRequestTest {
  private static final String COARSE = Manifest.permission.ACCESS_COARSE_LOCATION;
  private static final String FINE = Manifest.permission.ACCESS_FINE_LOCATION;
  private final Activity activity = new Activity();
  private final List<Reply> replies = new ArrayList<>();
  private final PositionRequest request = new PositionRequest(activity,
      (id, fix, failure) -> replies.add(new Reply(id, fix, failure)));

  private static final class Reply {
    final int id;
    final Location fix;
    final PositionRequest.Failure failure;
    Reply(int id, Location fix, PositionRequest.Failure failure) {
      this.id = id; this.fix = fix; this.failure = failure;
    }
  }

  private PositionRequestTest() {
    Handler.reset();
    Build.VERSION.SDK_INT = 34;
    SystemClock.now = 600_000_000_000L;
    activity.permissions.add(COARSE);
  }

  private static void check(boolean ok, String message) {
    if (!ok) throw new AssertionError(message);
  }

  private static Location fix(long ageSeconds) {
    Location fix = new Location("network");
    fix.setElapsedRealtimeNanos(SystemClock.now - ageSeconds * 1_000_000_000L);
    return fix;
  }

  private void atlas() { request.request(1, PositionRequest.Mode.ATLAS); }

  private void outcome(Location expected, PositionRequest.Failure failure) {
    check(replies.size() == 1, "Expected exactly one completion, got " + replies.size());
    check(replies.get(0).id == 1 && replies.get(0).fix == expected && replies.get(0).failure == failure,
        "Wrong fix or failure: " + replies.get(0).failure);
    check(Handler.deadlines.isEmpty() && activity.manager.listeners.isEmpty(), "Leaked timeout/listener");
    for (LocationManager.Call call : activity.manager.current)
      check(call.cancellation.isCanceled(), "Provider request was not cancelled: " + call.provider);
  }

  private void recentDeliveredFix() {
    atlas();
    check(activity.manager.current.size() == 3, "Atlas must actively request a current fix");
    check(activity.manager.listeners.isEmpty(), "Atlas should not wait for periodic coarse updates");
    check(new HashSet<>(Arrays.asList(activity.manager.current.get(0).cancellation,
        activity.manager.current.get(1).cancellation, activity.manager.current.get(2).cancellation)).size() == 3,
        "Each provider must have its own cancellation signal");
    Location recent = fix(40);
    activity.manager.current.get(0).reply(null);
    Handler.drain();
    check(replies.isEmpty(), "One unavailable provider must not cancel the others");
    activity.manager.current.get(1).reply(recent);
    Handler.drain();
    outcome(recent, PositionRequest.Failure.NONE);
    activity.manager.current.get(2).reply(fix(0));
    Handler.drain();
    check(replies.size() == 1, "Late callback completed twice");
    check(activity.prompts.isEmpty(), "Approximate permission is sufficient for atlas");
  }

  private void legacyDeliveredFix() {
    Build.VERSION.SDK_INT = 29;
    atlas();
    check(activity.manager.current.isEmpty(), "Android 10 cannot use getCurrentLocation");
    LocationListener listener = activity.manager.listeners.get("network");
    listener.onLocationChanged(fix(301));
    check(replies.isEmpty(), "Expired delivered fix must be ignored");
    Location recent = fix(30);
    listener.onLocationChanged(recent);
    outcome(recent, PositionRequest.Failure.NONE);
  }

  private void api30Providers() {
    Build.VERSION.SDK_INT = 30;
    activity.manager.providers.remove("fused");
    atlas();
    check(activity.manager.current.size() == 2, "Android 11 should request GPS and network once");
    Location recent = fix(5);
    activity.manager.current.get(0).reply(recent);
    Handler.drain();
    outcome(recent, PositionRequest.Failure.NONE);
  }

  private void cachedNewest() {
    Location oldest = fix(120), newest = fix(15);
    activity.manager.cached.put("network", oldest);
    activity.manager.cached.put("gps", newest);
    activity.manager.cached.put("fused", fix(-1));
    atlas();
    outcome(newest, PositionRequest.Failure.NONE);
    check(activity.manager.current.isEmpty(), "A recent cache avoids activating providers");
  }

  private void invalidFixes() {
    activity.manager.cached.put("network", fix(301));
    activity.manager.cached.put("gps", fix(-1));
    Location invalid = fix(1);
    invalid.setLatitude(Double.NaN);
    activity.manager.cached.put("fused", invalid);
    atlas();
    check(activity.manager.current.size() == 3, "Invalid cache must trigger a new lookup");
    activity.manager.current.get(0).reply(invalid);
    activity.manager.current.get(1).reply(fix(301));
    activity.manager.current.get(2).reply(fix(-1));
    Handler.drain();
    outcome(null, PositionRequest.Failure.UNAVAILABLE);
  }

  private void cacheAgeAtDelivery() {
    atlas();
    Location staleOnDelivery = fix(295);
    SystemClock.now += 10_000_000_000L;
    for (LocationManager.Call call : activity.manager.current) call.reply(staleOnDelivery);
    Handler.drain();
    outcome(null, PositionRequest.Failure.UNAVAILABLE);
  }

  private void timeout() {
    atlas();
    Handler.expire();
    outcome(null, PositionRequest.Failure.TIMEOUT);
    activity.manager.current.get(0).reply(fix(0));
    Handler.drain();
    check(replies.size() == 1, "Timed-out lookup must ignore queued callbacks");
  }

  private void locationDisabled() {
    activity.manager.enabled = false;
    activity.manager.cached.put("network", fix(0));
    atlas();
    outcome(null, PositionRequest.Failure.LOCATION_DISABLED);
    check(activity.manager.current.isEmpty(), "Disabled location must not start a provider");
  }

  private void permissionDenied() {
    activity.permissions.clear();
    atlas();
    check(Arrays.equals(activity.prompts.get(0), new String[]{COARSE}), "Atlas asks only for approximate location");
    check(Handler.deadlines.isEmpty(), "Permission dialog must not consume lookup deadline");
    request.permissionResult();
    outcome(null, PositionRequest.Failure.PERMISSION_DENIED);
  }

  private void permissionGranted() {
    activity.permissions.clear();
    atlas();
    SystemClock.now += 60_000_000_000L;
    activity.permissions.add(COARSE);
    request.permissionResult();
    Location recent = fix(2);
    activity.manager.current.get(0).reply(recent);
    Handler.drain();
    outcome(recent, PositionRequest.Failure.NONE);
  }

  private void providerFallback() {
    activity.manager.providers.remove("fused");
    activity.manager.denied.add("gps");
    atlas();
    check(activity.manager.current.size() == 1 && activity.manager.current.get(0).provider.equals("network"),
        "A restricted GPS or absent fused provider must not block network");
    Location recent = fix(10);
    activity.manager.current.get(0).reply(recent);
    Handler.drain();
    outcome(recent, PositionRequest.Failure.NONE);
  }

  private void noProviders() {
    activity.manager.providers.clear();
    atlas();
    outcome(null, PositionRequest.Failure.UNAVAILABLE);
  }

  private void cancelledThenRetried() {
    atlas();
    List<LocationManager.Call> old = new ArrayList<>(activity.manager.current);
    request.cancel(99);
    check(!old.get(0).cancellation.isCanceled(), "Another ID must not cancel this lookup");
    request.cancel(1);
    check(replies.isEmpty() && Handler.deadlines.isEmpty(), "Explicit cancellation must be silent and clean");
    atlas();
    for (LocationManager.Call call : old) {
      check(call.cancellation.isCanceled(), "Cancel must stop every provider");
      call.reply(fix(0));
    }
    Handler.drain();
    check(replies.isEmpty(), "Retried request must ignore callbacks from the old request with the same ID");
    Location recent = fix(10);
    activity.manager.current.get(3).reply(recent);
    Handler.drain();
    outcome(recent, PositionRequest.Failure.NONE);
  }

  private void superseded() {
    atlas();
    LocationManager.Call old = activity.manager.current.get(0);
    request.request(2, PositionRequest.Mode.ATLAS);
    check(replies.size() == 1 && replies.get(0).failure == PositionRequest.Failure.CANCELLED,
        "Superseding must retire the original caller");
    old.reply(fix(0));
    Handler.drain();
    check(replies.size() == 1, "Old request must not finish its replacement");
    activity.manager.current.get(3).reply(fix(0));
    Handler.drain();
    check(replies.size() == 2 && replies.get(1).id == 2 && replies.get(1).fix != null,
        "Replacement did not receive its fix");
  }

  private void preciseCapture() {
    activity.permissions.add(FINE);
    activity.manager.cached.put("network", fix(1));
    request.request(1, PositionRequest.Mode.PRECISE);
    check(replies.isEmpty(), "Capture must not reuse atlas cache");
    LocationListener listener = activity.manager.listeners.get("gps");
    listener.onLocationChanged(fix(1));
    Location poor = fix(0); poor.setAccuracy(101);
    listener.onLocationChanged(poor);
    Location mock = fix(0); mock.setMock(true);
    listener.onLocationChanged(mock);
    Location unknown = fix(0); unknown.removeAccuracy();
    listener.onLocationChanged(unknown);
    check(replies.isEmpty(), "Capture must reject old, imprecise, mock and unmeasured fixes");
    Location precise = fix(0);
    listener.onLocationChanged(precise);
    outcome(precise, PositionRequest.Failure.NONE);
  }

  private void preciseDuringPermission() {
    activity.permissions.clear();
    atlas();
    request.request(2, PositionRequest.Mode.PRECISE);
    activity.permissions.add(COARSE);
    request.permissionResult();
    check(activity.prompts.size() == 2 && Arrays.asList(activity.prompts.get(1)).contains(FINE),
        "Capture replacing atlas must separately ask for precise permission");
    activity.permissions.add(FINE);
    request.permissionResult();
    activity.manager.listeners.get("gps").onLocationChanged(fix(0));
    check(replies.size() == 2 && replies.get(1).id == 2 && replies.get(1).fix != null,
        "Capture did not resume after precise permission");
  }

  private void standardFreshness() {
    request.request(1);
    LocationListener listener = activity.manager.listeners.get("network");
    listener.onLocationChanged(fix(1));
    check(replies.isEmpty(), "Ordinary journal lookup must still require a new fix");
    Location fresh = fix(0);
    listener.onLocationChanged(fresh);
    outcome(fresh, PositionRequest.Failure.NONE);
  }

  public static void main(String[] args) throws Exception {
    PositionRequestTest fixture = new PositionRequestTest();
    PositionRequestTest.class.getDeclaredMethod(args[0]).invoke(fixture);
    System.out.println("PASS " + args[0]);
  }
}
