package app.anglers.journal;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/** Accept only an invitation code. Joining always requires the recipient's confirmation. */
public final class GroupInviteActivity extends Activity {
  /** Validate the incoming group URI and pass its invite code to the account confirmation flow. */
  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    Uri uri = getIntent().getData();
    if (Intent.ACTION_VIEW.equals(getIntent().getAction()) && uri != null) {
      String code = GroupInvitation.nativeCode(uri.toString(), getPackageName());
      if (code != null)
        startActivity(new Intent(this, AccountActivity.class).putExtra("invite", code)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP));
    }
    finish();
  }
}
