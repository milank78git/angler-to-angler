package android.app;
import android.location.LocationManager;
import java.util.*;
public class Activity {
  public LocationManager manager = new LocationManager();
  public final Set<String> permissions = new HashSet<>();
  public final List<String[]> prompts = new ArrayList<>();
  public <T> T getSystemService(Class<T> type) { return type.cast(manager); }
  public int checkSelfPermission(String permission) { return permissions.contains(permission) ? 0 : -1; }
  public void requestPermissions(String[] permissions, int code) { prompts.add(permissions); }
}
