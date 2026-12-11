package android.os;
public final class SystemClock {
  public static long now = 600_000_000_000L;
  public static long elapsedRealtimeNanos() { return now; }
}
