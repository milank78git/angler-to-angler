package app.anglers.journal;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.regex.Pattern;

/** Read invitation codes only from the formats this app issues. */
final class GroupInvitation {
  private static final Pattern CODE =
      Pattern.compile("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}");

  /** Use the parser without keeping activity or invitation state. */
  private GroupInvitation() {}

  /** Accept a copied code, the public invitation page or this installation's native link. */
  static String parse(String value, String packageName) {
    if (value == null) return null;
    String input = value.trim();
    String code = code(input);
    if (code != null) return code;
    URI uri = uri(input);
    if (uri == null) return null;
    if ("https".equalsIgnoreCase(uri.getScheme())
        && "milank78git.github.io".equalsIgnoreCase(uri.getRawAuthority())
        && ("/angler-to-angler/invite/".equals(uri.getRawPath())
            || "/angler-to-angler/invite".equals(uri.getRawPath()))
        && uri.getRawQuery() == null) return code(uri.getRawFragment());
    return nativeCode(uri, packageName);
  }

  /** Validate an exported Android entry without accepting arbitrary URLs or duplicate arguments. */
  static String nativeCode(String value, String packageName) {
    return nativeCode(uri(value), packageName);
  }

  /** Read a single invitation code from the native join route. */
  private static String nativeCode(URI uri, String packageName) {
    if (uri == null || packageName == null || !packageName.equals(uri.getScheme())
        || !"group".equals(uri.getRawAuthority()) || !"/join".equals(uri.getRawPath())
        || uri.getRawFragment() != null) return null;
    String query = uri.getRawQuery();
    return query != null && query.startsWith("code=") ? code(query.substring(5)) : null;
  }

  /** Parse a bounded absolute hierarchical link. */
  private static URI uri(String value) {
    if (value == null || value.length() > 512) return null;
    try {
      URI uri = new URI(value);
      return uri.isAbsolute() && !uri.isOpaque() ? uri : null;
    } catch (URISyntaxException invalid) {
      return null;
    }
  }

  /** Normalize a complete UUID for the group join request. */
  private static String code(String value) {
    return value != null && CODE.matcher(value).matches() ? value.toLowerCase(Locale.ROOT) : null;
  }
}
