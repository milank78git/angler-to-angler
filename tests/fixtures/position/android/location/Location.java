package android.location;
public class Location {
  private long elapsed;
  private double lat = 50.1, lon = 14.4;
  private float accuracy = 30;
  private boolean mock, hasAccuracy = true;
  public Location(String provider) {}
  public long getElapsedRealtimeNanos() { return elapsed; }
  public void setElapsedRealtimeNanos(long value) { elapsed = value; }
  public double getLatitude() { return lat; }
  public double getLongitude() { return lon; }
  public void setLatitude(double value) { lat = value; }
  public void setLongitude(double value) { lon = value; }
  public boolean isFromMockProvider() { return mock; }
  public void setMock(boolean value) { mock = value; }
  public boolean hasAccuracy() { return hasAccuracy; }
  public void removeAccuracy() { hasAccuracy = false; }
  public float getAccuracy() { return accuracy; }
  public void setAccuracy(float value) { accuracy = value; hasAccuracy = true; }
}
