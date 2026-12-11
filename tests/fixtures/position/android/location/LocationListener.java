package android.location;
import android.os.Bundle;
public interface LocationListener {
  void onLocationChanged(Location location);
  void onStatusChanged(String provider, int status, Bundle extras);
  void onProviderDisabled(String provider);
  void onProviderEnabled(String provider);
}
