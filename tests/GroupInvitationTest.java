package app.anglers.journal;

import java.util.Locale;
import java.util.Objects;

final class GroupInvitationTest {
  private static final String CODE = "d18590e4-a811-4937-a16f-8eb2dacc019d";
  private static final String PACKAGE = "app.anglers.journal";
  private static final String PAGE = "https://milank78git.github.io/angler-to-angler/invite/";

  private static void expect(Object expected, Object actual) {
    if (!Objects.equals(expected, actual))
      throw new AssertionError("Expected " + expected + ", received " + actual);
  }

  public static void main(String[] args) {
    for (String value : new String[] {
        CODE, CODE.toUpperCase(Locale.ROOT), " \n" + CODE + "\t",
        PAGE + "#" + CODE, PAGE.substring(0, PAGE.length() - 1) + "#" + CODE,
        "HTTPS://MILANK78GIT.GITHUB.IO/angler-to-angler/invite/#" + CODE.toUpperCase(Locale.ROOT),
        "\n" + PAGE + "#" + CODE + "\n", PACKAGE + "://group/join?code=" + CODE}) {
      expect(CODE, GroupInvitation.parse(value, PACKAGE));
    }
    for (String value : new String[] {
        null, "", " ", CODE.substring(1), CODE + "0", "1-1-1-1-1", "#" + CODE,
        "Invitation: " + PAGE + "#" + CODE, PAGE, PAGE + "#", PAGE + "#" + CODE + "?next=1",
        PAGE + "#" + CODE + "#extra", PAGE + "#%64" + CODE.substring(1),
        PAGE + "?code=" + CODE, PAGE + "?next=1#" + CODE,
        "http://milank78git.github.io/angler-to-angler/invite/#" + CODE,
        "https://example.invalid/angler-to-angler/invite/#" + CODE,
        "https://milank78git.github.io.example.invalid/angler-to-angler/invite/#" + CODE,
        "https://milank78git.github.io@example.invalid/angler-to-angler/invite/#" + CODE,
        "https://example.invalid@milank78git.github.io/angler-to-angler/invite/#" + CODE,
        "https://milank78git.github.io:443/angler-to-angler/invite/#" + CODE,
        "https://milank78git.github.io/angler-to-angler/account/#" + CODE,
        "https://milank78git.github.io/angler-to-angler/%69nvite/#" + CODE,
        "https://milank78git.github.io/angler-to-angler/invite//" + "#" + CODE,
        PACKAGE + "://group/join?code=" + CODE + "&code=" + CODE,
        PACKAGE + "://group/join?code=" + CODE + "&other=1",
        PACKAGE + "://group/join?other=1&code=" + CODE,
        PACKAGE + "://group/join?code=%64" + CODE.substring(1),
        PACKAGE + "://group/join?code=" + CODE + "#",
        PACKAGE + "://group/join?code=" + CODE + "#extra",
        PACKAGE + "://group/join/?code=" + CODE,
        PACKAGE + "://group/%6aoin?code=" + CODE,
        PACKAGE + "://user@group/join?code=" + CODE,
        PACKAGE + "://group:443/join?code=" + CODE,
        PACKAGE + "://account/callback?code=" + CODE,
        PACKAGE + ".preview://group/join?code=" + CODE,
        "other.package://group/join?code=" + CODE,
        "intent://group/join?code=" + CODE + "#Intent;scheme=" + PACKAGE + ";end",
        "x".repeat(513), "https://[invalid/#" + CODE}) {
      expect(null, GroupInvitation.parse(value, PACKAGE));
    }
    expect(CODE, GroupInvitation.nativeCode(PACKAGE + "://group/join?code=" + CODE, PACKAGE));
    expect(null, GroupInvitation.nativeCode(PAGE + "#" + CODE, PACKAGE));
    expect(null, GroupInvitation.nativeCode(CODE, PACKAGE));
    expect(null, GroupInvitation.nativeCode(null, PACKAGE));
    expect(null, GroupInvitation.nativeCode(PACKAGE + "://group/join?code=" + CODE, null));
    String preview = PACKAGE + ".preview";
    expect(CODE, GroupInvitation.parse(preview + "://group/join?code=" + CODE, preview));
    expect(CODE, GroupInvitation.nativeCode(preview + "://group/join?code=" + CODE, preview));
    expect(null, GroupInvitation.nativeCode(PACKAGE + "://group/join?code=" + CODE, preview));
    expect(CODE, GroupInvitation.parse(PAGE + "#" + CODE, preview));
  }
}
