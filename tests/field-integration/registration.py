"""Check both email confirmation paths with an installed APK and a disposable SMTP inbox."""
import html
import json
import os
import re
import secrets
import shlex
import shutil
import tempfile
from html.parser import HTMLParser
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE = 'app.anglers.journal.preview'
CALLBACK = 'https://milank78git.github.io/angler-to-angler/account/'
LABELS = json.loads(Path('app/src/main/assets/strings-en.json').read_text())


def adb(*args):
    result = subprocess.run(['adb', *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise RuntimeError('ADB operation failed; arguments suppressed')
    return result.stdout.decode()


def shell(*args):
    return adb('shell', shlex.join(args))


def launch(package):
    # Android launchers discover MAIN/LAUNCHER activities, then start the resolved component explicitly.
    selector = ('-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER')
    result = shell('cmd', 'package', 'query-activities', '--components', '--user', 'current', *selector, '-p', package)
    components = [line.strip() for line in result.splitlines() if line.strip().startswith(package + '/')]
    if len(components) != 1:
        raise AssertionError(f'Expected one launcher for {package}, found {components}')
    result = shell('am', 'start', '-W', *selector, '-n', components[0])
    if not re.search(r'^Status: ok\s*$', result, re.MULTILINE):
        raise RuntimeError('Android did not confirm the launch of ' + package)


def read_window(key):
    # A new window can briefly interrupt UiAutomator. Retry only this read, never an input action.
    dump = ('rm -f /sdcard/field-window.xml && '
            'uiautomator dump /sdcard/field-window.xml >/dev/null && cat /sdcard/field-window.xml')
    for attempt in range(1, 4):
        try:
            result = subprocess.run(['adb', 'shell', dump], capture_output=True, timeout=15, check=True)
            hierarchy = ET.fromstring(result.stdout)
            if hierarchy.tag != 'hierarchy':
                raise ET.ParseError('Unexpected window root')
            return hierarchy
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ET.ParseError) as error:
            # UI content and ADB output can include registration credentials.
            print(f'Android window for {key}: read {attempt}/3 failed ({type(error).__name__})',
                  file=sys.stderr, flush=True)
            if attempt < 3:
                time.sleep(.25)
    raise RuntimeError('Android window could not be read for ' + key)


def visible_controls(window, package):
    # Expose only dictionary keys in failures, never the UI dump or field contents.
    visible = {node.get('text') for node in window.iter('node') if node.get('package') == package}
    return sorted(k for k, text in LABELS.items() if k.startswith(('account.', 'common.', 'age.')) and text in visible)


def control(key, field=None, optional=False, visible_text=None, actionable=False, *, package=PACKAGE):
    label = LABELS[key] if visible_text is None else visible_text
    previous_bounds = None
    last_viewport = None
    forward = True
    for attempt in range(3 if optional else 15):
        window = read_window(key)
        for node in window.iter('node'):
            attrs = node.attrib
            if (attrs.get('package') == package
                    and label in (attrs.get('text'), attrs.get('hint'), attrs.get('content-desc'))
                    and (field is None or attrs.get('class') == field)
                    and (not actionable or (attrs.get('enabled') == 'true' and
                         attrs.get('clickable') == 'true'))):
                if not actionable or (attrs.get('bounds') and attrs['bounds'] == previous_bounds):
                    return attrs
                # Provider discovery and keyboard layout can move a button after the first dump.
                previous_bounds = attrs.get('bounds')
                break
        else:
            previous_bounds = None
            scroll = window.find(f".//node[@package='{package}'][@class='android.widget.ScrollView'][@scrollable='true']")
            if not optional and scroll is not None and attempt >= 2:
                # UiAutomator exposes only visible children. Reverse at the end of the form.
                viewport = tuple((n.get('text'), n.get('bounds')) for n in scroll.iter('node'))
                if viewport == last_viewport:
                    forward = not forward
                last_viewport = viewport
                left, top, right, bottom = map(int, re.findall(r'-?\d+', scroll.attrib['bounds']))
                margin = (bottom - top) // 5
                start, end = (bottom - margin, top + margin) if forward else (top + margin, bottom - margin)
                x = str((left + right) // 2)
                shell('input', 'swipe', x, str(start), x, str(end), '300')
        time.sleep(.25)
    if not optional:
        known = visible_controls(window, package)
        # Only identify the foreground package. Never expose labels, login details or deep links.
        packages = sorted({n.get('package') for n in window.iter('node')
                           if re.fullmatch(r'[A-Za-z0-9_.]+', n.get('package', ''))})
        raise RuntimeError(f'Android control unavailable for {package}: {key}. '
                           f'Visible controls: {", ".join(known)}. Window packages: {", ".join(packages)}')


def tap(key, field=None, optional=False, visible_text=None, *, package=PACKAGE):
    attrs = control(key, field, optional, visible_text, actionable=True, package=package)
    if attrs:
        x, y, right, bottom = map(int, re.findall(r'\d+', attrs['bounds']))
        shell('input', 'tap', str((x+right)//2), str((y+bottom)//2))


def dismiss_keyboard():
    """Dismiss a visible soft keyboard once; never send navigation to the form underneath."""
    def showing():
        for attempt in range(5):
            try:
                state = shell('dumpsys', '-t', '5', 'input_method')
            except RuntimeError:
                state = ''
            match = re.search(r'\bmInputShown=(true|false)\b', state)
            if match:
                return match.group(1) == 'true'
            if attempt >= 2:
                # The input service can omit its state while switching apps. Check the
                # window manager's IME inset independently. Never guess from other bars.
                try:
                    windows = shell('dumpsys', '-t', '5', 'window', 'displays')
                except RuntimeError:
                    windows = ''
                visible = set(re.findall(
                    r'^[ \t]*InsetsSource id=[0-9a-f]+ type=ime\b.*?\bvisible=(true|false)\b',
                    windows, re.MULTILINE))
                if len(visible) == 1:
                    return visible == {'true'}
            if attempt < 4:
                time.sleep(.25)
        raise RuntimeError('Android keyboard visibility could not be read from input_method or window displays')

    if not showing():
        return
    shell('input', 'keyevent', 'KEYCODE_ESCAPE')
    for _ in range(20):
        if not showing():
            return
        time.sleep(.1)
    raise RuntimeError('Android soft keyboard did not close')


def enter(key, value, *, package=PACKAGE):
    tap(key, 'android.widget.EditText', package=package)
    # Wait for focus before dispatching key events. A form or keyboard can still be moving.
    for _ in range(8):
        nodes = read_window(key).iter('node')
        if any(node.get('package') == package and node.get('class') == 'android.widget.EditText'
               and node.get('focused') == 'true'
               and LABELS[key] in (node.get('text'), node.get('hint'), node.get('content-desc'))
               for node in nodes):
            break
    else:
        raise RuntimeError('Input did not receive focus: ' + key)
    shell('input', 'text', value)
    # Read only the focused field. Passwords are masked by Android. Never log its contents.
    fields = [node for node in read_window(key).iter('node') if node.get('package') == package
              and node.get('focused') == 'true'
              and node.get('class') == 'android.widget.EditText']
    if len(fields) != 1 or (fields[0].get('password') != 'true' and fields[0].get('text') != value):
        raise RuntimeError('Android did not accept input for ' + key)
    dismiss_keyboard()


def mailbox(path):
    with urllib.request.urlopen('http://127.0.0.1:54324/api/v1/' + path, timeout=5) as response:
        return json.load(response)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def confirm_in_mailbox(address):
    for _ in range(30):
        messages = mailbox('messages').get('messages', [])
        message = next((m for m in messages if any(t['Address'] == address for t in m['To'])), None)
        if message:
            break
        time.sleep(1)
    else:
        raise RuntimeError('The test inbox did not receive confirmation')
    body = mailbox('message/' + message['ID'])['HTML']
    link = html.unescape(re.search(r'href=["\']([^"\']+/verify\?[^"\']+)["\']', body).group(1))
    parts = urllib.parse.urlsplit(link)
    assert parts.hostname in ('127.0.0.1', 'localhost') and parts.port == 54321
    assert urllib.parse.parse_qs(parts.query)['redirect_to'] == [CALLBACK]
    try:
        urllib.request.build_opener(NoRedirect()).open(link)
        raise RuntimeError('Expected an Auth redirect')
    except urllib.error.HTTPError as err:
        target = err.headers['Location']
        assert err.code in (302, 303)
    parts = urllib.parse.urlsplit(target)
    assert parts._replace(query='', fragment='').geturl() == CALLBACK
    assert urllib.parse.parse_qs(parts.query).get('code')
    return target


def register():
    address = 'field-' + secrets.token_hex(5) + '@example.test'
    password = secrets.token_hex(12) + 'Aa1'
    launch(PACKAGE)
    tap('account.create_account')
    enter('account.email', address)
    enter('account.new_password', password)
    tap('account.register')
    control('account.open_inbox')
    return address, password


def complete_profile(check_duplicate=False):
    enter('account.display_name_2_60_characters', 'FieldAngler')
    from datetime import date
    enter('age.birth_date', f'{date.today().year - 48}-01-01')
    tap('account.i_accept_the_terms_of_use')
    tap('account.i_acknowledge_the_privacy_notice')
    tap('common.save_profile')
    tap('age.confirm_date')
    if check_duplicate:
        control('account.name_in_use')
        tap('account.display_name_2_60_characters', 'android.widget.EditText', visible_text='FieldAngler')
        shell('input', 'keyevent', 'KEYCODE_MOVE_END')
        shell('input', 'text', 'Two')
        dismiss_keyboard()
        tap('common.save_profile')
        tap('age.confirm_date')
    wait_for_journal(fresh=True)


def wait_for_journal(package=PACKAGE, *, fresh=False):
    """Wait for the intended installation, before attempting to attach to its WebView."""
    activity = re.compile(r'\s' + re.escape(package) + r'/(?:app\.anglers\.journal)?\.FishingActivity(?=\s|})')
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        try:
            state = shell('dumpsys', '-t', '5', 'activity', 'activities').splitlines()
        except RuntimeError:
            time.sleep(.5)
            continue
        resumed = [line for line in state if 'topResumedActivity' in line]
        if not resumed:
            resumed = [line for line in state if 'mResumedActivity' in line]
        if any(activity.search(line) for line in resumed):
            return
        # A first login may prompt for ownership. Never answer this for an existing journal.
        if fresh and 'account.fresh_journal' in visible_controls(read_window('journal-start'), package):
            tap('account.fresh_journal', package=package)
            fresh = False
        time.sleep(.5)
    known = visible_controls(read_window('journal-start'), package)
    raise RuntimeError(f'Journal activity did not open for {package}. Visible controls: {", ".join(known)}')


def phone_confirmation():
    address, password = register()
    target = confirm_in_mailbox(address)
    # Render the published HTML with a mobile browser, then give its actual intent to Android.
    # Only a local fixture sees this real short-lived PKCE code; no request goes to live Pages.
    page = Path(sys.argv[1], 'account-pages/account/index.html').as_uri()
    opened = urllib.parse.urlsplit(target)
    browser = shutil.which('google-chrome') or shutil.which('chromium')
    assert browser, 'Browser is required for the handoff test'
    with tempfile.TemporaryDirectory() as profile:
        rendered = subprocess.run(
            [browser, '--headless', '--disable-gpu', '--no-sandbox', '--disable-background-networking',
             '--user-data-dir=' + profile, '--user-agent=Mozilla/5.0 (Linux; Android 15)',
             '--dump-dom', page + '?' + opened.query], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=30)
    assert rendered.returncode == 0, 'Browser could not render the callback'
    class Handoff(HTMLParser):
        intent = None
        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if tag == 'a' and attrs.get('href', '').startswith('intent://'):
                self.intent = attrs['href']
    handoff = Handoff()
    handoff.feed(rendered.stdout.decode())
    assert handoff.intent and handoff.intent.endswith(';package=' + PACKAGE + ';end'), 'Missing Android intent'
    shell('am', 'force-stop', PACKAGE)
    shell('am', 'start', handoff.intent)
    complete_profile()
    print('Phone: SMTP, rendered Pages handoff, Android intent, cold start, PKCE and profile creation passed.', flush=True)
    return address, password


def desktop_confirmation():
    # Remove the first synthetic account from this disposable installation only.
    assert shell('pm', 'clear', PACKAGE).strip() == 'Success'
    address, password = register()
    tap('account.confirmed_sign_in')
    enter('account.password', password)
    tap('common.sign_in', 'android.widget.Button')
    control('account.confirm_your_email_on_this_phone_first')
    tap('account.return_to_confirmation')
    confirm_in_mailbox(address)  # Another device consumes the email; Android receives no callback.
    shell('am', 'force-stop', PACKAGE)
    launch(PACKAGE)
    tap('account.confirmed_sign_in')
    enter('account.password', password)  # The registration address must already be filled in.
    tap('common.sign_in', 'android.widget.Button')
    complete_profile(check_duplicate=True)
    matching = [m for m in mailbox('messages')['messages'] if any(t['Address'] == address for t in m['To'])]
    assert len(matching) == 1, 'Password continuation unexpectedly requested another email'
    print('Desktop: unconfirmed login rejected, original message confirmed, password and profile accepted.', flush=True)
    return address, password


def existing_registration(identity):
    """Repeat signup against the real local Auth service, keeping the original identity and password."""
    address, password = identity
    attempted_password = secrets.token_hex(12) + 'Aa1'
    assert attempted_password != password
    # Clear only the disposable installation, after its independent journal scenarios have finished.
    assert shell('pm', 'clear', PACKAGE).strip() == 'Success'
    before = {m['ID'] for m in mailbox('messages')['messages']
              if any(t['Address'] == address for t in m['To'])}
    assert len(before) == 1
    launch(PACKAGE)
    tap('account.create_account')
    enter('account.email', address)
    enter('account.new_password', attempted_password)
    tap('account.register')
    control('account.confirm_email_or_sign_in')
    control('account.signup_confirmation_help',
            visible_text=LABELS['account.signup_confirmation_help'].replace('{email}', address))
    tap('account.request_another_link')
    control('account.new_link_requested_check_your_inbox')
    # Opening recovery is navigation only; it must neither send an email nor discard confirmation.
    tap('account.set_or_reset_password')
    control('account.password_setup')
    assert control('account.email', 'android.widget.EditText', visible_text=address)['text'] == address
    tap('account.back_to_sign_in')
    tap('account.return_to_confirmation')
    shell('am', 'force-stop', PACKAGE)
    launch(PACKAGE)
    control('account.confirm_email_or_sign_in')
    control('account.signup_confirmation_help',
            visible_text=LABELS['account.signup_confirmation_help'].replace('{email}', address))
    tap('account.confirmed_sign_in')
    assert control('account.email', 'android.widget.EditText', visible_text=address)['text'] == address
    enter('account.password', password)
    tap('common.sign_in', 'android.widget.Button')
    wait_for_journal(fresh=True)
    after = {m['ID'] for m in mailbox('messages')['messages']
             if any(t['Address'] == address for t in m['To'])}
    assert after == before, 'Existing signup, resend or recovery navigation unexpectedly sent email'
    print('Existing account: repeat signup and resend sent no confirmation; recovery navigation, '
          'cold restart and original password sign-in passed.', flush=True)


if __name__ == '__main__':
    address, password = phone_confirmation()
    owner = desktop_confirmation()
    # The restore probe must find the original identity after the second account was created.
    with os.fdopen(os.open(Path(sys.argv[1]) / 'test-identity.json',
                           os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as out:
        json.dump({'email': address, 'password': password}, out)

    # Keep credentials in memory. Both installed packages talk only to the ephemeral loopback pilot.
    from journal_devices import verify_installations
    verify_installations(Path(sys.argv[1]), owner, (address, password))
    existing_registration(owner)
