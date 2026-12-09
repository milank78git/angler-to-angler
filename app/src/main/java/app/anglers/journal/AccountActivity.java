package app.anglers.journal;

import android.app.*;
import android.content.*;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.text.InputType;
import android.view.View;
import android.widget.*;
import org.json.JSONObject;

/**
 * The launcher and account UI. The journal opens only after the server confirms the profile and
 * both revisions.
 */
public final class AccountActivity extends LocalizedActivity {
  private final AccountRequests requests = new AccountRequests(this);
  private IdentityService service;
  private AccountLayout ui;
  private AccountDocuments documents;
  private Button submit;
  private boolean groupLogin, profileLogin;
  private String email = "";
  private IdentityService.Session signing;
  private Button unlockButton;
  private CancellationSignal prompt;
  private boolean resumed, retryOnReturn;
  private Runnable pendingUnlock;
  private boolean managing;
  private JSONObject profile;
  private Runnable pageBack;

  /** Resolve account-screen copy using the current app language. */
  private String text(String key) {
    return AppLanguage.text(this, key);
  }

  /** Restore the sign-in context before choosing the account or registration screen. */
  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    if (android.os.Build.VERSION.SDK_INT >= 33)
      getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
          android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
    try {
      service = new IdentityService(this);
    } catch (Exception ignored) {
      /* Show the unavailable state. */
    }
    SharedPreferences pending = AccountStore.prefs(this);
    groupLogin = getIntent().getBooleanExtra("groupsSignIn", false);
    profileLogin = getIntent().getBooleanExtra("profileSignIn", false);
    if (!groupLogin && !profileLogin && PendingSignIn.fresh(pending)) {
      groupLogin = pending.getBoolean("pkceForGroups", false);
      profileLogin = pending.getBoolean("pkceForProfile", false);
    }
    ui = new AccountLayout(this);
    documents = new AccountDocuments(this, ui, service == null ? "" : service.notice);
    email = pending.getString("pkceEmail", pending.getString("email", ""));
    if (getIntent().getData() != null) {
      if (PendingSignIn.fresh(pending) && !email.isEmpty()) inbox();
      else login();
      callback(getIntent());
    } else if (!groupLogin && !profileLogin && !AccountStore.active(this).isEmpty()) {
      if (getIntent().getBooleanExtra("manage", false)) manage();
      else enter();
    } else if (PendingSignIn.fresh(pending)
        && pending.getBoolean("pkceMailAccepted", true)
        && !pending.getString("pkceEmail", "").isEmpty()) inbox();
    else {
      login();
      if (unlockButton != null && !groupLogin && !profileLogin) pendingUnlock = this::unlock;
    }
  }

  /** Re-offer an interrupted system attempt when returning to the same login page. */
  @Override
  protected void onRestart() {
    super.onRestart();
    if (retryOnReturn) pendingUnlock = this::unlock;
    retryOnReturn = false;
  }

  /** Recheck account state when returning to the activity. */
  @Override
  protected void onResume() {
    super.onResume();
    resumed = true;
    if (managing && AccountStore.active(this).isEmpty()) {
      login();
      if (unlockButton != null) pendingUnlock = this::unlock;
    }
    runPendingUnlock();
  }

  /** Android can resume the activity before its window is ready for a biometric dialog. */
  @Override
  public void onWindowFocusChanged(boolean focused) {
    super.onWindowFocusChanged(focused);
    if (focused) runPendingUnlock();
  }

  /** The system credential screen can pause this activity while an attempt is still valid. */
  @Override
  protected void onPause() {
    resumed = false;
    super.onPause();
  }

  /** Discard a completed authentication if the user leaves again before the vault can open. */
  @Override
  protected void onStop() {
    pendingUnlock = null;
    super.onStop();
  }

  /** Launch a prompt or consume its result only after the account window can receive input. */
  private void runPendingUnlock() {
    if (pendingUnlock == null || !resumed || !hasWindowFocus() || isFinishing()) return;
    Runnable action = pendingUnlock;
    pendingUnlock = null;
    if (unlockButton != null && unlockButton.isShown() && !requests.busy()) action.run();
  }

  /** Leave the current account step before allowing Back to close the account activity. */
  @Override
  public void onBackPressed() {
    // AccountRequests may still deliver a completion to this activity; keep its page until it ends.
    if (requests.busy()) return;
    if (pageBack != null) pageBack.run();
    else if (android.os.Build.VERSION.SDK_INT >= 33 && isTaskRoot()) moveTaskToBack(true);
    else if (android.os.Build.VERSION.SDK_INT >= 33) finish();
    else super.onBackPressed();
  }

  /** Route a new account callback to the existing foreground activity. */
  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    // A launcher tap or a plain internal launch only brings the current screen forward.
    if (intent.getData() == null && (Intent.ACTION_MAIN.equals(intent.getAction())
        || (intent.getAction() == null && intent.getExtras() == null))) return;
    if (intent.getData() != null) cancelPrompt();
    String resume = getIntent().getStringExtra("resumeJournal");
    if (resume != null && intent.getData() != null) intent.putExtra("resumeJournal", resume);
    String invite = getIntent().getStringExtra("invite");
    if (invite != null && intent.getData() != null) intent.putExtra("invite", invite);
    setIntent(intent);
    if ((intent.getBooleanExtra("groupsSignIn", false)
            || intent.getBooleanExtra("profileSignIn", false))
        && intent.getData() == null) {
      groupLogin = intent.getBooleanExtra("groupsSignIn", false);
      profileLogin = intent.getBooleanExtra("profileSignIn", false);
      login();
      return;
    }
    if (intent.hasExtra("invite") && intent.getData() == null) {
      if (!groupLogin && !profileLogin && !AccountStore.active(this).isEmpty()) enter();
      else login();
      return;
    }
    if (intent.hasExtra("fieldAlert") && !AccountStore.active(this).isEmpty()) { enter(); return; }
    callback(intent);
  }

  /** Cancel pending authentication work owned by this activity. */
  @Override
  protected void onDestroy() {
    requests.close();
    cancelPrompt();
    signing = null;
    super.onDestroy();
  }

  /** Create an account control that respects the activity's current request state. */
  private Button action(String title, AccountLayout.Action style, Runnable handler) {
    return ui.button(
        ui.form,
        title,
        style,
        () -> {
          if (!requests.busy()) handler.run();
        });
  }

  /** Explain why the consent and legal texts below use another language than the interface. */
  private void legalLanguageNotice() {
    if (AppLanguage.legalTextDiffers(this)) ui.label(text("account.legal_text_in_english"));
  }

  /** Open the localized terms, privacy and licence reader. */
  private void documents() {
    action(text("account.terms_and_privacy"), AccountLayout.Action.LINK, documents::open);
  }

  /** Build the available email, provider and returning-device sign-in choices. */
  private void login() {
    cancelPrompt();
    unlockButton = null;
    pageBack = null;
    signing = null;
    managing = false;
    profile = null;
    ui.page(text("account.account_sign_in"), true);
    String reason = AccountStore.signInReason(this);
    if (reason != null) ui.label(text(reason));
    boolean ready = service != null && service.configured();
    if (DeviceVault.enrolled(this))
      unlockButton = action(
          text("account.unlock_with_device"),
          AccountLayout.Action.PRIMARY,
          () -> {
            // A tap may arrive as the previous system dialog gives focus back to this window.
            cancelPrompt();
            pendingUnlock = this::unlock;
            runPendingUnlock();
          });
    EditText address = addressField(text("account.enter_the_email_address_for_your_account"));
    EditText password = passwordField(false);
    Button send =
        action(
            text("common.sign_in"),
            AccountLayout.Action.PRIMARY,
            () -> {
              if (!readAddress(address) || !validPassword(password, false)) return;
              String secret = password.getText().toString();
              run(() -> service.signIn(email, secret), this::verified);
            });
    // Keep the original confirmation usable if password sign-in happens before verification.
    SharedPreferences pending = AccountStore.prefs(this);
    if (PendingSignIn.fresh(pending) && "signup".equals(pending.getString("pkcePurpose", ""))
        && pending.getBoolean("pkceMailAccepted", true)) {
      action(text("account.return_to_confirmation"), AccountLayout.Action.LINK, () -> {
        email = pending.getString("pkceEmail", "");
        inbox();
      });
    }
    send.setEnabled(ready);
    password.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_GO);
    password.setOnEditorActionListener(
        (v, id, e) ->
            id == android.view.inputmethod.EditorInfo.IME_ACTION_GO && send.performClick());
    action(
            text("account.create_account"),
            AccountLayout.Action.SECONDARY,
            () -> {
              email = address.getText().toString().trim();
              emailForm(false);
            })
        .setEnabled(ready);
    action(
            text("account.set_or_reset_password"),
            AccountLayout.Action.LINK,
            () -> {
              email = address.getText().toString().trim();
              emailForm(true);
            })
        .setEnabled(ready);
    LinearLayout social = providerSection();
    ui.label(text("age.before_signup"));
    legalLanguageNotice();
    if (ready) loadProviders(social, send, "google", "facebook");
    else
      ui.message(text("account.sign_in_is_currently_unavailable"));
    documents();
    action(text("settings.language"), AccountLayout.Action.LINK, () -> AppLanguage.pick(this));
  }

  /** Reserve space for the provider buttons while the current page loads its auth settings. */
  private LinearLayout providerSection() {
    LinearLayout social = new LinearLayout(this);
    social.setOrientation(LinearLayout.VERTICAL);
    ui.form.addView(social);
    return social;
  }

  /**
   * Discover enabled providers once for this page without blocking email or a returning callback.
   */
  private void loadProviders(LinearLayout social, Button emailButton, String... providers) {
    requests.discoverProviders(service, enabled -> {
      if (social.getParent() != ui.form) return;
      if (enabled.has("email")) emailButton.setEnabled(enabled.optBoolean("email"));
      for (String provider : providers) {
        if (!enabled.optBoolean(provider)) continue;
        String name = provider.equals("google") ? "Google" : "Facebook";
        Button button =
            ui.button(
                social,
                text("account.continue_with") + name,
                AccountLayout.Action.SECONDARY,
                () -> {
                  if (!requests.busy()) oauth(provider);
                });
        if (provider.equals("google")) {
          android.graphics.drawable.Drawable logo =
              getDrawable(R.drawable.google_sign_in);
          int size = Math.round(20 * getResources().getDisplayMetrics().density);
          logo.setBounds(0, 0, size, size);
          button.setCompoundDrawablesRelative(logo, null, null, null);
        }
      }
    });
  }

  /** Create the email field with the expected input mode and explanatory text. */
  private EditText addressField(String explanation) {
    EditText field =
        ui.field(
            text("account.email"),
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    ui.explain(field.getHint().toString(), explanation, field);
    field.setAutofillHints(View.AUTOFILL_HINT_USERNAME, View.AUTOFILL_HINT_EMAIL_ADDRESS);
    field.setText(email);
    return field;
  }

  /** Retain the submitted email only after the visible field passes validation. */
  private boolean readAddress(EditText field) {
    String value = field.getText().toString().trim();
    if (!android.util.Patterns.EMAIL_ADDRESS.matcher(value).matches()) {
      field.setError(text("account.check_the_address"));
      return false;
    }
    email = value;
    return true;
  }

  /** Select the input configuration appropriate to a new or existing password. */
  private EditText passwordField(boolean fresh) {
    EditText field =
        ui.field(
            fresh ? text("account.new_password") : text("account.password"),
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    ui.explain(field.getHint().toString(), fresh
        ? text("account.choose_a_password_of_at_least_8")
        : text("account.enter_the_password_set_at_registration_use"), field);
    field.setSaveEnabled(false);
    field.setAutofillHints(fresh ? "newPassword" : View.AUTOFILL_HINT_PASSWORD);
    return field;
  }

  /** Validate the password for this operation before sending an account request. */
  private boolean validPassword(EditText field, boolean fresh) {
    String value = field.getText().toString();
    if (!value.isEmpty() && (!fresh || value.codePointCount(0, value.length()) >= 8)) return true;
    field.setError(
        fresh
            ? text("account.use_at_least_8_characters")
            : text("account.enter_your_password"));
    return false;
  }

  /** Offer email registration, password login or recovery according to the selected mode. */
  private void emailForm(boolean recovery) {
    ui.page(
        recovery ? text("account.password_setup") : text("account.registration"),
        false);
    if (!recovery) {
      ui.label(text("age.before_signup"));
      legalLanguageNotice();
    }
    LinearLayout social = recovery ? null : providerSection();
    ui.label(
        recovery
            ? text("account.if_you_already_have_an_account_well")
            : text("account.choose_a_password_with_at_least_8"));
    EditText address = addressField(recovery
        ? text("account.the_password_reset_link_will_go_to")
        : text("account.enter_an_email_address_where_you_can"));
    pageBack = () -> {
      email = address.getText().toString().trim();
      login();
    };
    EditText password = recovery ? null : passwordField(true);
    Button send = action(
        recovery
            ? text("account.send_password_setup_link")
            : text("account.register"),
        AccountLayout.Action.PRIMARY,
        () -> {
          if (!readAddress(address) || (!recovery && !validPassword(password, true))) return;
          String purpose = recovery ? "recovery" : "signup";
          SharedPreferences p = AccountStore.prefs(this);
          String verifier =
              PendingSignIn.fresh(p)
                      && purpose.equals(p.getString("pkcePurpose", ""))
                      && email.equalsIgnoreCase(p.getString("pkceEmail", ""))
                  ? p.getString("pkce", "")
                  : IdentityService.verifier();
          if (!savePending(verifier, email, purpose)) return;
          String secret = recovery ? "" : password.getText().toString();
          run(
              () -> {
                if (recovery) {
                  service.recover(email, verifier);
                  return null;
                }
                return service.signUp(email, secret, verifier);
              },
              (IdentityService.Session session) -> {
                p.edit().putBoolean("pkceMailAccepted", true).apply();
                if (session != null) verified(session);
                else {
                  inbox();
                }
              });
        });
    if (social != null) loadProviders(social, send, "google");
    action(text("account.back_to_sign_in"), AccountLayout.Action.LINK, this::onBackPressed);
  }

  /** Apply the password chosen for the verified recovery session. */
  private void choosePassword(IdentityService.Session recovery) {
    pageBack = this::login;
    PendingSignIn.clear(AccountStore.prefs(this));
    ui.page(text("account.set_a_new_password"), false);
    EditText field = passwordField(true);
    action(
        text("account.save_password"),
        AccountLayout.Action.PRIMARY,
        () -> {
          if (!validPassword(field, true)) return;
          String secret = field.getText().toString();
          run(
              () -> {
                service.setPassword(recovery, secret);
                return recovery;
              },
              this::verified);
        });
    action(text("account.back_to_sign_in"), AccountLayout.Action.LINK, this::onBackPressed);
  }

  /** Retire the attempt before cancelling it. Android may deliver its callback later. */
  private void cancelPrompt() {
    pendingUnlock = null;
    retryOnReturn = false;
    CancellationSignal previous = prompt;
    prompt = null;
    if (previous != null) previous.cancel();
  }

  /** Use the OS authentication UI and a Keystore-protected key on the same device. */
  private void unlock() {
    if (!DeviceVault.enrolled(this)) {
      ui.message(text("account.device_unlock_failed_sign_in_with_your"));
      return;
    }
    String title = text("account.unlock_journal");
    try {
      if (android.os.Build.VERSION.SDK_INT < 29) {
        Intent confirm = getSystemService(KeyguardManager.class).createConfirmDeviceCredentialIntent(title, null);
        if (confirm != null) startActivityForResult(confirm, 31);
        else ui.message(text("account.device_unlock_failed_sign_in_with_your"));
        return;
      }
      BiometricPrompt.Builder builder = new BiometricPrompt.Builder(this).setTitle(title);
      if (android.os.Build.VERSION.SDK_INT >= 30)
        builder.setAllowedAuthenticators(
            android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
                | android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL);
      else builder.setDeviceCredentialAllowed(true);
      CancellationSignal attempt = new CancellationSignal();
      Button source = unlockButton;
      prompt = attempt;
      builder.build().authenticate(attempt, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
        /** Accept only the current dialog on the page that requested it. */
        private boolean finishAttempt() {
          if (prompt != attempt) return false;
          prompt = null;
          return !isFinishing() && !isDestroyed() && source.isAttachedToWindow();
        }

        /** Read the vault only after the current system prompt succeeds. */
        @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
          if (!finishAttempt()) return;
          deviceAuthenticated();
        }

        /** Keep system errors visible and allow the device button to retry immediately. */
        @Override public void onAuthenticationError(int code, CharSequence message) {
          if (!finishAttempt()) return;
          retryOnReturn = code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED;
          ui.message(message == null || message.length() == 0
              ? text("account.device_unlock_failed_sign_in_with_your") : message.toString());
        }
      });
    } catch (RuntimeException unavailable) {
      cancelPrompt();
      ui.message(text("account.device_unlock_failed_sign_in_with_your"));
    }
  }

  /** Resume a pending native unlock after the device credential screen returns. */
  @Override
  protected void onActivityResult(int request, int result, Intent data) {
    super.onActivityResult(request, result, data);
    if (request == 31) {
      pendingUnlock = null;
      if (result == RESULT_OK) deviceAuthenticated();
    }
  }

  /** A successful credential result may precede the activity resume or window-focus callback. */
  private void deviceAuthenticated() {
    retryOnReturn = false;
    pendingUnlock = this::openVault;
    runPendingUnlock();
  }

  /** Restore the locally protected account session after device authentication. */
  private void openVault() {
    run(
        () -> AccountStore.unlock(this),
        local -> {
          if (!groupLogin && !profileLogin && !AccountStore.active(this).isEmpty()) {
            if (getIntent().getBooleanExtra("manage", false)) manage();
            else enter();
          } else run(() -> AccountStore.online(this, service, local.id, null), this::verified);
        });
  }

  /** Explain the pending email step and expose the permitted retry action. */
  private void inbox() {
    String purpose = AccountStore.prefs(this).getString("pkcePurpose", "");
    boolean signup = "signup".equals(purpose);
    // Going back must keep an accepted signup link usable, including from the sign-in page.
    pageBack = () -> {
      if (!signup) PendingSignIn.clear(AccountStore.prefs(this));
      login();
    };
    ui.page(text(signup ? "account.confirm_email_or_sign_in" : "account.check_your_email"), false);
    ui.label(signup ? text("account.signup_confirmation_help").replace("{email}", email)
        : text("account.recovery_link_help").replace("{email}", email));
    action(
        text("account.open_inbox"),
        AccountLayout.Action.PRIMARY,
        () -> {
          try {
            startActivity(
                Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
          } catch (ActivityNotFoundException missing) {
            ui.message(
                text("account.open_your_webmail_in_the_browser_on"));
          }
        });
    if (signup) {
      action(text("account.confirmed_sign_in"), AccountLayout.Action.SECONDARY, this::login);
      action(text("account.set_or_reset_password"), AccountLayout.Action.LINK, () -> emailForm(true));
    }
    if (signup || "recovery".equals(purpose))
      action(
          text("account.request_another_link"),
          AccountLayout.Action.SECONDARY,
          () -> resendEmail(purpose));
    if (!signup)
      action(
          text("account.back_to_sign_in"),
          AccountLayout.Action.LINK,
          this::onBackPressed);
  }

  /** Reissue the pending link with the same address, callback and device verifier. */
  private void resendEmail(String purpose) {
    SharedPreferences pending = AccountStore.prefs(this);
    String verifier = pending.getString("pkce", "");
    String address = pending.getString("pkceEmail", "");
    if (verifier.isEmpty() || address.isEmpty()) {
      login();
      return;
    }
    run(
        () -> {
          if ("signup".equals(purpose)) service.resendSignup(address, verifier);
          else service.recover(address, verifier);
          return null;
        },
        ignored -> {
          pending.edit().putLong("pkceAt", System.currentTimeMillis()).apply();
          ui.message(
              text("account.new_link_requested_check_your_inbox"));
        });
  }

  /** Persist the verifier, email and purpose together for the returning browser callback. */
  private boolean savePending(String verifier, String address, String purpose) {
    boolean saved = PendingSignIn.save(AccountStore.prefs(this), verifier, address, purpose, groupLogin, profileLogin);
    if (!saved) ui.message(text("account.could_not_save_the_sign_in_request"));
    return saved;
  }

  /** Choose the recovery message for an expired verification link. */
  private String expiredEmailMessage() {
    return text("account.this_link_was_already_used_or_has");
  }

  /** Start the selected provider flow with a fresh verifier bound to this device. */
  private void oauth(String provider) {
    try {
      String verifier = IdentityService.verifier();
      Uri url = service.authorize(provider, verifier);
      if (!savePending(verifier, "", "oauth")) return;
      startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
    } catch (Exception e) {
      ui.message(text("account.could_not_open_a_browser"));
    }
  }

  /** Match the incoming account response to the pending verification or recovery operation. */
  private void callback(Intent intent) {
    Uri uri = intent.getData();
    if (uri == null || service == null || requests.busy()) return;
    if (!AccountCallbackActivity.matches(this, intent)) return;
    intent.setData(null);
    SharedPreferences p = AccountStore.prefs(this);
    String verifier = p.getString("pkce", "");
    String expectedEmail = p.getString("pkceEmail", "");
    String errorCode = uri.getQueryParameter("error_code");
    if (errorCode == null && uri.getEncodedFragment() != null) {
      errorCode =
          Uri.parse("https://callback.invalid/?" + uri.getEncodedFragment())
              .getQueryParameter("error_code");
    }
    if ("otp_expired".equals(errorCode)) {
      android.util.Log.i("AnglerAuth", "Email callback expired or already used");
      ui.message(expiredEmailMessage());
      return;
    }
    String code = uri.getQueryParameter("code");
    if (!service.configured()
        || !PendingSignIn.fresh(p)
        || verifier.isEmpty()
        || code == null
        || code.isEmpty()) {
      ui.message(
          text("account.sign_in_was_not_completed_please_retry"));
      return;
    }
    android.util.Log.i("AnglerAuth", "Exchanging pending email or provider callback");
    boolean recovery = "recovery".equals(p.getString("pkcePurpose", ""));
    run(
        // Bind the browser response to the verifier and identity saved on this installation.
        () -> service.exchange(code, verifier, expectedEmail),
        session -> {
          if (recovery) choosePassword(session);
          else verified(session);
        });
  }

  /** Read the registration state before granting access to the journal. */
  private void verified(IdentityService.Session auth) {
    PendingSignIn.clear(AccountStore.prefs(this));
    signing = auth;
    run(
        () -> service.profile(auth.access),
        result -> {
          profile = result;
          if (result.optBoolean("current")) finishProfile(result);
          else registration();
        });
  }

  /** Present the required identity, age and document acceptance fields. */
  private void registration() {
    pageBack = this::login;
    ui.page(text("account.angler_profile"), false);
    EditText nickname =
        ui.field(
            text("account.display_name_2_60_characters"),
            InputType.TYPE_CLASS_TEXT);
    ui.explain(nickname.getHint().toString(), text("account.other_anglers_will_see_this_display_name"), nickname);
    if (profile.has("name")) {
      nickname.setText(profile.optString("name"));
      nickname.setEnabled(false);
    }
    boolean firstRegistration = !profile.has("name");
    ui.label(text("age.registration_notice"));
    ui.label(text("retention.policy"));
    boolean needsBirthDate = !profile.has("ageBand") || "unknown".equals(profile.optString("ageBand"));
    EditText birth = needsBirthDate ? ui.field(text("age.birth_date"), InputType.TYPE_CLASS_DATETIME | InputType.TYPE_DATETIME_VARIATION_DATE) : null;
    if (birth != null) {
      birth.setSingleLine();
      birth.setKeyListener(android.text.method.DigitsKeyListener.getInstance("0123456789-"));
      action(text("age.choose_date"), AccountLayout.Action.LINK, () -> chooseBirthDate(birth));
    }
    legalLanguageNotice();
    CheckBox terms = ui.check(text("account.i_accept_the_terms_of_use"));
    CheckBox privacy =
        ui.check(
            text("account.i_acknowledge_the_privacy_notice"));
    submit =
        action(
            text("common.save_profile"),
            AccountLayout.Action.PRIMARY,
            () -> {
              String name = nickname.getText().toString().trim();
              if (name.codePointCount(0, name.length()) < 2
                  || name.codePointCount(0, name.length()) > 60) {
                nickname.setError(text("account.enter_2_to_60_characters"));
                return;
              }
              if (!terms.isChecked() || !privacy.isChecked()) return;
              String date = birth == null ? null : birth.getText().toString().trim();
              /** Submit the collected registration details after any required date confirmation. */
              Runnable register = () -> submitRegistration(name, date, firstRegistration);
              if (birth == null) {
                register.run();
                return;
              }
              try {
                java.time.LocalDate supplied = java.time.LocalDate.parse(date);
                java.time.LocalDate today = java.time.LocalDate.now(java.time.ZoneId.of("Europe/Prague"));
                int years = java.time.Period.between(supplied, today).getYears();
                if (supplied.isAfter(today) || years > 125) throw new IllegalArgumentException();
                AccountLayout.Prompt review = ui.prompt(text("age.birth_date"));
                review.description(text("age.review_date").replace("{date}", date)
                    .replace("{age}", Integer.toString(years)));
                review.action(text("common.cancel"), AccountLayout.Action.SECONDARY, null);
                review.action(text("age.confirm_date"), AccountLayout.Action.PRIMARY, register);
                review.show();
              } catch (java.time.DateTimeException | IllegalArgumentException invalid) {
                birth.setError(text("age.invalid_date"));
              }
            });
    submit.setEnabled(false);
    /** Enable registration only after both legal acknowledgements have been checked. */
    CompoundButton.OnCheckedChangeListener update =
        (box, value) -> submit.setEnabled(terms.isChecked() && privacy.isChecked());
    terms.setOnCheckedChangeListener(update);
    privacy.setOnCheckedChangeListener(update);
    documents();
    action(text("account.back_to_sign_in"), AccountLayout.Action.LINK, this::onBackPressed);
  }

  /** Populate the registration field from the native date picker. */
  private void chooseBirthDate(EditText input) {
    java.time.LocalDate today = java.time.LocalDate.now(java.time.ZoneId.of("Europe/Prague"));
    java.time.LocalDate initial = today.minusYears(18);
    try {
      java.time.LocalDate entered = java.time.LocalDate.parse(input.getText().toString());
      if (!entered.isAfter(today) && entered.isAfter(today.minusYears(126))) initial = entered;
    } catch (java.time.DateTimeException ignored) {
      // The calendar can also complete a partially entered date.
    }
    DatePickerDialog picker = new DatePickerDialog(this,
        (view, year, month, day) -> input.setText(java.time.LocalDate.of(year, month + 1, day).toString()),
        initial.getYear(), initial.getMonthValue() - 1, initial.getDayOfMonth());
    picker.show();
  }

  /** Submit the entered profile and birth date with the current document versions. */
  private void submitRegistration(String name, String date, boolean firstRegistration) {
    run(() -> service.accept(signing.access, name, date), result -> {
      if (firstRegistration && signing.id.equals(result.optString("id")) && result.optBoolean("current")) {
        AccountStore.prefs(this).edit().putBoolean("cloudJournal." + signing.id,
            !"child".equals(result.optString("ageBand"))).apply();
      }
      finishProfile(result);
    });
  }

  /** Choose the next account screen from the verified registration response. */
  private void finishProfile(JSONObject result) {
    if (!result.optBoolean("current")
        || signing == null
        || !signing.id.equals(result.optString("id"))
        || !result.has("name")) {
      login();
      return;
    }
    /** Activate the account without linking an earlier journal to it. */
    Runnable fresh = () -> activate(result, false);
    if (AccountStore.prefs(this).contains("legacyOwner")) {
      fresh.run();
      return;
    }
    AccountLayout.Prompt journal =
        ui.prompt(text("account.journal_from_an_older_version"));
    journal.description(
        text("account.does_the_earlier_journal_on_this_device"));
    journal.setCancelable(false);
    journal.action(
        text("account.link_my_journal"),
        AccountLayout.Action.PRIMARY,
        () -> activate(result, true));
    journal.action(text("account.fresh_journal"), AccountLayout.Action.SECONDARY, fresh);
    journal.show();
  }

  /** Persist the verified account and its access state before entering the pilot. */
  private void activate(JSONObject result, boolean legacy) {

    IdentityService.Session auth = signing;
    run(
        () -> {
          AccountStore.activate(this, result.getString("name"), result.getString("ageBand"), legacy, auth);
          return auth.id;
        },
        id -> {
          signing = null;
          if (!id.equals(AccountStore.active(this))) {
            login();
            return;
          }
          if (groupLogin) {
            groupLogin = false;
            getIntent().removeExtra("groupsSignIn");
            getIntent().putExtra("manage", true);
            manage();
            Intent groups = new Intent(this, GroupsActivity.class);
            String invite = GroupInvitation.parse(getIntent().getStringExtra("invite"), getPackageName());
            if (invite != null) groups.putExtra("invite", invite);
            getIntent().removeExtra("invite");
            startActivity(groups);
          } else enter();
        });
  }

  /** Launch the destination requested by the signed-in user. */
  private void enter() {
    String invite = GroupInvitation.parse(getIntent().getStringExtra("invite"), getPackageName());
    if (invite != null) {
      startActivity(new Intent(this, GroupsActivity.class).putExtra("invite", invite));
      finish();
      return;
    }
    if (AccountStore.active(this).equals(getIntent().getStringExtra("resumeJournal"))) {
      setResult(RESULT_OK);
      finish();
      return;
    }
    Intent journal=new Intent(this,FishingActivity.class).putExtra("openProfile",profileLogin)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
    if (AccountStore.active(this).equals(getIntent().getStringExtra("fieldOwner")))
      journal.putExtra("fieldAlert",getIntent().getStringExtra("fieldAlert"))
          .putExtra("fieldWater",getIntent().getStringExtra("fieldWater"));
    startActivity(journal);
    finish();
  }

  /** Present the account actions available to the active profile. */
  private void manage() {
    pageBack = null;
    managing = true;
    ui.page(AccountStore.prefs(this).getString("name", ""), false);
    ui.label(
        text("account.for_account_correction_access_or_deletion_contact"));
    ui.label(text("age.correction_help"));
    action(text("store.deletion_request"), AccountLayout.Action.SECONDARY,
        () -> startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(
            "https://milank78git.github.io/angler-to-angler/delete-account/"))));
    action(text("settings.title"), AccountLayout.Action.SECONDARY,
        () -> startActivity(new Intent(this, WaterSettingsActivity.class)));
    action(
        text("common.fishing_groups"),
        AccountLayout.Action.PRIMARY,
        () -> startActivity(new Intent(this, GroupsActivity.class)));
    action(
        text("account.sign_out_on_this_phone"),
        AccountLayout.Action.SECONDARY,
        () -> {
          PendingSignIn.clear(AccountStore.prefs(this));
          IdentityService.Session previous = AccountStore.logout(this);
          IdentityService auth = service;
          if (auth != null && previous != null) {
            new Thread(() -> {
              try {
                auth.signOut(previous);
              } catch (Exception offline) {
                android.util.Log.i("AnglerAuth", "Could not confirm remote sign-out");
              }
            }, "angler-sign-out").start();
          }
          email = "";
          login();
        });
    action(text("account.open_journal"), AccountLayout.Action.PRIMARY, this::enter);
    documents();
  }

  /** Submit account work through the activity's serialized request controller. */
  private <T> void run(java.util.concurrent.Callable<T> work, java.util.function.Consumer<T> done) {
    requests.run(work, value -> { ui.message(""); done.accept(value); },
        error -> ui.message(errorMessage(error)),
        () -> ui.message(text("account.contacting_account_service")), () -> callback(getIntent()));
  }

  /** Convert service and local authentication failures into localized recovery instructions. */
  private String errorMessage(Exception error) {
    if (error instanceof IdentityService.EmailRateLimit)
      return text("account.too_many_attempts_please_try_again_later");
    if (error instanceof IdentityService.HttpFailure) {
      IdentityService.HttpFailure failure = (IdentityService.HttpFailure) error;
      if (failure.status == 429) return text("account.too_many_attempts_please_try_again_later");
      String code = failure.code;
      if ("AN002".equals(code)) return text("age.invalid_date");
      if ("AN003".equals(code)) return text("account.mixed_script_name");
      if ("AN001".equals(code)) return text("account.invisible_name");
      if ("PT409".equals(code)) return text("account.name_in_use");
      if ("23514".equals(code)) return text("account.visible_name_required");
      if ("invalid_credentials".equals(code))
        return text("account.incorrect_email_or_password_if_you_previously");
      if ("email_address_not_authorized".equals(code))
        return text("account.the_pilot_cannot_send_to_this_address");
      if ("email_not_confirmed".equals(code))
        return text("account.confirm_your_email_on_this_phone_first");
      if ("weak_password".equals(code))
        return text("account.choose_a_stronger_password");
      if ("same_password".equals(code))
        return text("account.choose_a_different_password");
    }
    if (error instanceof java.security.GeneralSecurityException)
      return text("account.device_unlock_failed_sign_in_with_your");
    return text("account.could_not_complete_this_step_check_your");
  }
}
