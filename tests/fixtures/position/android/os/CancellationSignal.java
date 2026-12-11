package android.os;
public class CancellationSignal {
  private boolean cancelled;
  public void cancel() { cancelled = true; }
  public boolean isCanceled() { return cancelled; }
}
