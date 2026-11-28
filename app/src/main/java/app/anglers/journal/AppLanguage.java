package app.anglers.journal;

import android.content.Context;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/** Share WebView dictionaries and overlay region-specific labels on the base language. */
final class AppLanguage {
  private static Locale loaded;
  private static final Map<String, String> messages = new HashMap<>();
  private static String legalLoaded;
  private static final Map<String, String> legalMessages = new HashMap<>();
  private static JSONObject status;
  private static java.util.Set<String> packs;

  /** Accept a locale only when its base language has a packaged dictionary. */
  private static boolean supports(Context context, Locale locale) {
    return packs(context).contains(locale.getLanguage());
  }

  /** Empty selection follows the phone. Android 13+ owns the setting shared with system Settings. */
  static String selection(Context context) {
    if (android.os.Build.VERSION.SDK_INT >= 33) {
      android.os.LocaleList locales = context.getSystemService(android.app.LocaleManager.class).getApplicationLocales();
      return locales.isEmpty() ? "" : locales.get(0).toLanguageTag();
    }
    return context.getSharedPreferences("appearance", Context.MODE_PRIVATE).getString("language", "");
  }

  /** Use an explicit app language when selected, otherwise use the device locale without extensions. */
  static Locale current(Context context) {
    String tag = selection(context);
    Locale requested = tag.isEmpty() ? context.getResources().getConfiguration().getLocales().get(0).stripExtensions()
        : Locale.forLanguageTag(tag);
    return supports(context, requested) ? requested : Locale.ENGLISH;
  }

  /** Transfer an older in-app choice once when the OS gains per-app locale support. */
  static void migrate(Context context) {
    android.content.SharedPreferences prefs = context.getSharedPreferences("appearance", Context.MODE_PRIVATE);
    String legacy = prefs.getString("language", "");
    if (android.os.Build.VERSION.SDK_INT < 33) {
      if (!legacy.isEmpty() && !supports(context, Locale.forLanguageTag(legacy))) prefs.edit().remove("language").apply();
      return;
    }
    android.app.LocaleManager manager = context.getSystemService(android.app.LocaleManager.class);
    android.os.LocaleList locales = manager.getApplicationLocales();
    if (!locales.isEmpty() && !supports(context, locales.get(0))) {
      manager.setApplicationLocales(android.os.LocaleList.getEmptyLocaleList());
    } else if (locales.isEmpty() && !legacy.isEmpty() && supports(context, Locale.forLanguageTag(legacy))) {
      manager.setApplicationLocales(android.os.LocaleList.forLanguageTags(legacy));
    }
    if (prefs.contains("language")) prefs.edit().remove("language").apply();
  }

  /** Apply the app language to the activity context on Android versions using local preferences. */
  static Context localized(Context base) {
    if (android.os.Build.VERSION.SDK_INT >= 33 || selection(base).isEmpty()) return base;
    android.content.res.Configuration copy = new android.content.res.Configuration(base.getResources().getConfiguration());
    copy.setLocale(Locale.forLanguageTag(selection(base)));
    return base.createConfigurationContext(copy);
  }

  /** Present translated language names and apply the chosen locale through the supported Android API. */
  static void pick(android.app.Activity activity) {
    List<String> codes = new ArrayList<>(packs(activity));
    java.text.Collator sorter = java.text.Collator.getInstance(current(activity));
    codes.sort((a, b) -> sorter.compare(displayName(a), displayName(b)));
    List<Locale> locales = new ArrayList<>();
    String[] names = new String[codes.size()+1];
    names[0] = text(activity, "settings.language_system");
    String selected = selection(activity);
    int checked = selected.isEmpty() ? 0 : -1;
    for (int i = 0; i < codes.size(); i++) {
      Locale locale = Locale.forLanguageTag(codes.get(i));
      locales.add(locale);
      names[i+1] = displayName(codes.get(i));
      // Label every dictionary that no native speaker has reviewed, including newly drafted ones.
      if (!reviewed(activity, codes.get(i))) names[i+1] += " · " + text(activity, "settings.machine_translation");
      if (locale.toLanguageTag().equalsIgnoreCase(selected)) checked = i+1;
    }
    new android.app.AlertDialog.Builder(activity).setTitle(text(activity,"settings.language"))
        .setSingleChoiceItems(names, checked, (dialog, index) -> {
          dialog.dismiss();
          String tag = index == 0 ? "" : locales.get(index-1).toLanguageTag();
          if (tag.equalsIgnoreCase(selected)) return;
          if (android.os.Build.VERSION.SDK_INT >= 33) {
            activity.getSystemService(android.app.LocaleManager.class)
                .setApplicationLocales(android.os.LocaleList.forLanguageTags(tag));
          } else {
            activity.getSharedPreferences("appearance",Context.MODE_PRIVATE).edit().putString("language",tag).apply();
            activity.recreate();
          }
        }).setNegativeButton(text(activity,"common.cancel"),null).show();
  }

  /** Name a packaged language in that language, as Android's own picker does. */
  private static String displayName(String code) {
    Locale locale = Locale.forLanguageTag(code);
    return locale.getDisplayName(locale);
  }

  /** Increasing priority: English, primary language, then script and region when available. */
  static List<String> codes(Context context) {
    Locale locale = current(context);
    List<String> result = new ArrayList<>();
    result.add("en");
    String prefix = "";
    for (String part : locale.toLanguageTag().toLowerCase(Locale.ROOT).split("-")) {
      prefix = prefix.isEmpty() ? part : prefix + "-" + part;
      if (!prefix.equals("en")) result.add(prefix);
    }
    return result;
  }

  /** Read the language registry; the release check verifies that it matches the dictionaries. */
  private static synchronized java.util.Set<String> packs(Context context) {
    if (packs == null) {
      java.util.Set<String> codes = new java.util.LinkedHashSet<>();
      try {
        org.json.JSONArray list = new org.json.JSONArray(IdentityService.asset(context, "ui-locales.json"));
        for (int i = 0; i < list.length(); i++) codes.add(list.getString(i));
      } catch (IOException | JSONException e) {
        throw new IllegalStateException("Missing language index", e);
      }
      packs = codes;
    }
    return packs;
  }

  /** Read which dictionaries a native speaker reviewed and which messages carry legal meaning. */
  private static synchronized JSONObject status(Context context) {
    if (status == null) {
      try {
        status = new JSONObject(IdentityService.asset(context, "translation-status.json"));
      } catch (IOException | JSONException e) {
        throw new IllegalStateException("Missing translation review status", e);
      }
    }
    return status;
  }

  /** Report whether a JSON list of language codes or message IDs contains the given value. */
  private static boolean listed(org.json.JSONArray values, String value) {
    for (int i = 0; i < values.length(); i++) if (value.equals(values.optString(i))) return true;
    return false;
  }

  /** A code without a review record is shown as a machine translation. */
  private static boolean reviewed(Context context, String code) {
    return listed(status(context).optJSONArray("reviewed"), code);
  }

  /** Return the most specific packaged dictionary that supplies the current interface. */
  static String contentLanguage(Context context) {
    List<String> candidates = codes(context);
    for (int i = candidates.size() - 1; i > 0; i--) {
      if (packs(context).contains(candidates.get(i))) return candidates.get(i);
    }
    return "en";
  }

  /** True when the interface uses a dictionary that no native speaker has reviewed yet. */
  static boolean machineTranslated(Context context) {
    return !reviewed(context, contentLanguage(context));
  }

  /** Consent, the legal documents and their acknowledgements share one reviewed language. */
  static String legalLanguage(Context context) {
    org.json.JSONArray languages = status(context).optJSONObject("legal").optJSONArray("languages");
    List<String> candidates = codes(context);
    for (int i = candidates.size() - 1; i > 0; i--) {
      if (listed(languages, candidates.get(i))) return candidates.get(i);
    }
    return "en";
  }

  /** True when consent and legal texts are shown in another language than the interface. */
  static boolean legalTextDiffers(Context context) {
    return !legalLanguage(context).equals(contentLanguage(context));
  }

  /** Read terms and privacy documents only in the language used for their acknowledgements. */
  static String document(Context context, String kind) throws IOException {
    String code = legalLanguage(context);
    try {
      return IdentityService.asset(context, kind + "-" + code + ".txt");
    } catch (FileNotFoundException missing) {
      if (code.equals("en")) throw missing;
      return IdentityService.asset(context, kind + "-en.txt");
    }
  }

  /** Add a bundled dictionary to a set of localized strings. */
  private static void overlay(Map<String, String> target, Context context, String code)
      throws IOException, JSONException {
    JSONObject pack = new JSONObject(IdentityService.asset(context, "strings-" + code + ".json"));
    for (Iterator<String> keys = pack.keys(); keys.hasNext(); ) {
      String key = keys.next();
      target.put(key, pack.getString(key));
    }
  }

  /** Resolve a legal message from the reviewed language that also supplies the documents. */
  private static String legalText(Context context, String key) {
    String code = legalLanguage(context);
    if (!code.equals(legalLoaded)) {
      legalMessages.clear();
      try {
        overlay(legalMessages, context, "en");
        if (!code.equals("en")) overlay(legalMessages, context, code);
      } catch (IOException | JSONException invalid) {
        throw new IllegalStateException("Could not read packaged legal dictionary", invalid);
      }
      legalLoaded = code;
    }
    return legalMessages.getOrDefault(key, key);
  }

  /** Reload the dictionary on a locale change and resolve a single UI message key. */
  static synchronized String text(Context context, String key) {
    if (listed(status(context).optJSONObject("legal").optJSONArray("messages"), key))
      return legalText(context, key);
    Locale locale = current(context);
    if (!locale.equals(loaded)) {
      messages.clear();
      try {
        for (String code : codes(context)) {
          try {
            overlay(messages, context, code);
          } catch (FileNotFoundException missing) {
            if (code.equals("en")) throw missing;
          }
        }
        loaded = locale;
      } catch (IOException | JSONException invalid) {
        throw new IllegalStateException("Could not read packaged UI dictionary", invalid);
      }
    }
    return messages.getOrDefault(key, key);
  }

  /** Keep locale resolution and dictionary caching on the shared static API. */
  private AppLanguage() {}
}
