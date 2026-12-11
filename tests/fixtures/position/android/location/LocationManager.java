package android.location;
import android.os.CancellationSignal;
import java.util.*;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
public class LocationManager {
  public static final String GPS_PROVIDER = "gps", NETWORK_PROVIDER = "network", FUSED_PROVIDER = "fused";
  public boolean enabled = true;
  public final Set<String> providers = new LinkedHashSet<>(Arrays.asList("fused", "network", "gps"));
  public final Set<String> denied = new HashSet<>();
  public final Map<String, Location> cached = new HashMap<>();
  public final List<Call> current = new ArrayList<>();
  public final Map<String, LocationListener> listeners = new HashMap<>();
  public boolean isLocationEnabled() { return enabled; }
  public boolean isProviderEnabled(String provider) {
    if (!providers.contains(provider)) throw new IllegalArgumentException(provider);
    return enabled;
  }
  private void check(String provider) {
    if (!providers.contains(provider)) throw new IllegalArgumentException(provider);
    if (denied.contains(provider)) throw new SecurityException(provider);
  }
  public Location getLastKnownLocation(String provider) { check(provider); return cached.get(provider); }
  public void getCurrentLocation(String provider, CancellationSignal cancellation, Executor executor, Consumer<Location> result) {
    check(provider); current.add(new Call(provider, cancellation, executor, result));
  }
  public void requestLocationUpdates(String provider, long time, float distance, LocationListener listener) {
    check(provider); listeners.put(provider, listener);
  }
  public void removeUpdates(LocationListener listener) { listeners.values().removeIf(value -> value == listener); }
  public static final class Call {
    public final String provider;
    public final CancellationSignal cancellation;
    private final Executor executor;
    private final Consumer<Location> result;
    Call(String provider, CancellationSignal cancellation, Executor executor, Consumer<Location> result) {
      this.provider = provider; this.cancellation = cancellation; this.executor = executor; this.result = result;
    }
    // Deliberately allow an already queued result after cancellation to exercise the ownership guard.
    public void reply(Location fix) { executor.execute(() -> result.accept(fix)); }
  }
}
