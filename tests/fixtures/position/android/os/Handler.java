package android.os;
import java.util.*;
public class Handler {
  public static final List<Runnable> posted = new ArrayList<>(), deadlines = new ArrayList<>();
  public Handler(Looper looper) {}
  public boolean post(Runnable work) { posted.add(work); return true; }
  public boolean postDelayed(Runnable work, long delay) { deadlines.add(work); return true; }
  public void removeCallbacks(Runnable work) { posted.removeIf(r -> r == work); deadlines.removeIf(r -> r == work); }
  public static void drain() { while (!posted.isEmpty()) posted.remove(0).run(); }
  public static void expire() { for (Runnable work : new ArrayList<>(deadlines)) work.run(); drain(); }
  public static void reset() { posted.clear(); deadlines.clear(); }
}
