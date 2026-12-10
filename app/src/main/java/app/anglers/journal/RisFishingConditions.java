package app.anglers.journal;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Read the same dated public conditions as the Czech Fishing Union's water card. */
final class RisFishingConditions {
  /** Fetch one bounded JSON document on the WebView's request thread. */
  static InputStream open(String sid, String day) throws IOException {
    if (sid == null || !sid.matches("[0-9]{1,30}") || day == null
        || !day.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) throw new IOException("Invalid RIS request");
    URL url = new URL("https://www.rybsvaz.cz/proxy/api/public/reviry/by-sid/" + sid
        + "/podminky?datum=" + day);
    HttpURLConnection conn = (HttpURLConnection) url.openConnection();
    try {
      conn.setInstanceFollowRedirects(false);
      conn.setUseCaches(false);
      conn.setConnectTimeout(5000);
      conn.setReadTimeout(7000);
      conn.setRequestProperty("Accept", "application/json");
      if (conn.getResponseCode() != 200
          || !"application/json".equalsIgnoreCase(String.valueOf(conn.getContentType()).split(";", 2)[0].trim())) {
        throw new IOException("RIS conditions unavailable");
      }
      try (InputStream input = conn.getInputStream()) {
        ByteArrayOutputStream content = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) {
          if (content.size() + count > 262144) throw new IOException("Oversized RIS response");
          content.write(buffer, 0, count);
        }
        return new ByteArrayInputStream(content.toByteArray());
      }
    } finally {
      conn.disconnect();
    }
  }
}
