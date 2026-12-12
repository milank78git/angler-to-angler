"""Verify Android UI reads can recover without repeating a user action or logging input."""
import io
import subprocess
import unittest
import xml.etree.ElementTree as ET
from unittest.mock import patch

import registration
import journal_devices


class RegistrationWindowTest(unittest.TestCase):
    @patch('registration.shell')
    @patch('registration.read_window')
    def test_enter_leaves_the_registration_form_open_after_typing(self, read, shell):
        label = registration.LABELS['account.email']
        address = 'test@example.test'
        field = '<node package="app.anglers.journal.preview" class="android.widget.EditText" hint="{}" text="{}" focused="true" enabled="true" clickable="true" bounds="[0,0][40,60]"/>'
        read.side_effect = [ET.fromstring('<hierarchy>' + field.format(label, text) + '</hierarchy>')
                            for text in ('', '', '', address)]
        shell.return_value = 'mInputShown=false'
        registration.enter('account.email', address)
        self.assertEqual([call.args for call in shell.call_args_list],
                         [('input', 'tap', '20', '30'), ('input', 'text', address), ('dumpsys', '-t', '5', 'input_method')])

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_visible_keyboard_is_dismissed_once_and_its_animation_finishes(self, shell, _sleep):
        shell.side_effect = ['mInputShown=true', '', 'mInputShown=true', 'mInputShown=false']
        registration.dismiss_keyboard()
        check = ('dumpsys', '-t', '5', 'input_method')
        self.assertEqual([call.args for call in shell.call_args_list],
                         [check, ('input', 'keyevent', 'KEYCODE_ESCAPE'), check, check])

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_transient_keyboard_reads_do_not_replay_input(self, shell, _sleep):
        shell.side_effect = [RuntimeError('ADB read failed'), 'mInputShown=true', '',
                             'incomplete dump', 'mInputShown=false']
        registration.dismiss_keyboard()
        self.assertEqual([call.args for call in shell.call_args_list if call.args[0] == 'input'],
                         [('input', 'keyevent', 'KEYCODE_ESCAPE')])

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_unreadable_keyboard_state_fails_without_sending_input(self, shell, _sleep):
        shell.return_value = 'incomplete dump'
        with self.assertRaisesRegex(RuntimeError, 'keyboard visibility could not be read'):
            registration.dismiss_keyboard()
        self.assertIn(('dumpsys', '-t', '5', 'window', 'displays'), [c.args for c in shell.call_args_list])
        self.assertTrue(all(call.args[0] == 'dumpsys' for call in shell.call_args_list))

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_incomplete_input_service_uses_only_the_ime_inset(self, shell, _sleep):
        missing = [RuntimeError('ADB'), '', 'input method switching']
        bars = '    InsetsSource id=22 type=statusBars frame=[0,0][100,10] visible=true\n'
        ime = '    InsetsSource id=3ab type=ime frame=[0,90][100,100] visible='
        shell.side_effect = [*missing, bars + ime + 'true', '', *missing, bars + ime + 'false']
        registration.dismiss_keyboard()
        self.assertEqual([c.args for c in shell.call_args_list if c.args[0] == 'input'],
                         [('input', 'keyevent', 'KEYCODE_ESCAPE')])

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_conflicting_or_missing_ime_insets_never_trigger_navigation(self, shell, _sleep):
        shell.side_effect = ['', '', '', 'InsetsSource id=1 type=navigationBars visible=true',
                             '', 'InsetsSource id=2 type=ime visible=true\nInsetsSource id=3 type=ime visible=false',
                             '', RuntimeError('private-value')]
        with self.assertRaisesRegex(RuntimeError, 'keyboard visibility could not be read') as failure:
            registration.dismiss_keyboard()
        self.assertNotIn('private-value', str(failure.exception))
        self.assertTrue(all(c.args[0] == 'dumpsys' for c in shell.call_args_list))

    @patch('registration.time.sleep')
    @patch('registration.subprocess.run')
    def test_only_taps_once_after_a_transient_read_and_an_incomplete_window(self, run, _sleep):
        label = registration.LABELS['common.save_profile']
        window = f'<hierarchy><node package="{registration.PACKAGE}" text="{label}" enabled="true" clickable="true" bounds="[0,0][20,30]"/></hierarchy>'.encode()
        run.side_effect = [subprocess.TimeoutExpired('adb', 15),
                           subprocess.CompletedProcess([], 0, b'<hierarchy>'),
                           subprocess.CompletedProcess([], 0, window),
                           subprocess.CompletedProcess([], 0, window),
                           subprocess.CompletedProcess([], 0, b'')]
        with patch('sys.stderr', new_callable=io.StringIO):
            registration.tap('common.save_profile')
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual([command[-1] for command in commands if 'input tap' in command[-1]],
                         ['input tap 10 15'])

    @patch('registration.time.sleep')
    @patch('registration.shell')
    @patch('registration.read_window')
    def test_scrolls_to_an_offscreen_control_and_taps_its_settled_position(self, read, shell, _sleep):
        label = registration.LABELS['account.register']
        empty = ET.fromstring(f'<hierarchy><node package="{registration.PACKAGE}" class="android.widget.ScrollView" scrollable="true" bounds="[0,0][100,200]"/></hierarchy>')
        def shown(y):
            return ET.fromstring(f'<hierarchy><node package="{registration.PACKAGE}" text="{label}" enabled="true" clickable="true" bounds="[0,{y}][40,100]"/></hierarchy>')
        read.side_effect = [empty, empty, empty, shown(10), shown(20), shown(20)]
        registration.tap('account.register')
        self.assertEqual([call.args for call in shell.call_args_list],
                         [('input', 'swipe', '50', '160', '50', '40', '300'), ('input', 'tap', '20', '60')])

    @patch('registration.time.sleep')
    @patch('registration.subprocess.run')
    def test_optional_control_requires_a_readable_window_and_keeps_output_private(self, run, _sleep):
        run.side_effect = subprocess.CalledProcessError(1, 'adb', stderr=b'private UI content')
        with patch('sys.stderr', new_callable=io.StringIO) as log:
            with self.assertRaisesRegex(RuntimeError, 'Android window could not be read'):
                registration.control('account.fresh_journal', optional=True)
        self.assertEqual(run.call_count, 3)
        self.assertIn('account.fresh_journal', log.getvalue())
        self.assertNotIn('private UI content', log.getvalue())

    @patch('registration.time.sleep')
    @patch('registration.subprocess.run')
    def test_absent_optional_control_can_be_skipped(self, run, _sleep):
        run.return_value = subprocess.CompletedProcess([], 0, b'<hierarchy/>')
        self.assertIsNone(registration.control('account.fresh_journal', optional=True))


class JournalHandoffTest(unittest.TestCase):
    preview = 'topResumedActivity=ActivityRecord{abc u0 app.anglers.journal.preview/app.anglers.journal.FishingActivity t12}'
    legacy = 'mResumedActivity: ActivityRecord{def u0 app.anglers.journal/.FishingActivity t13}'

    @patch('registration.time.sleep')
    @patch('registration.shell')
    def test_waits_for_the_requested_app_even_with_a_stale_resumed_record(self, shell, _sleep):
        shell.side_effect = [RuntimeError('ADB'), self.preview + '\n' + self.legacy, self.legacy]
        registration.wait_for_journal(journal_devices.SECOND)
        self.assertEqual(shell.call_count, 3)
        shell.side_effect = [self.legacy, self.preview]
        registration.wait_for_journal(journal_devices.FIRST)
        self.assertEqual(shell.call_count, 5)

    @patch('registration.time.sleep')
    @patch('registration.shell')
    @patch('registration.read_window')
    def test_sign_in_uses_only_the_intended_package(self, read, shell, _sleep):
        label = registration.LABELS['common.sign_in']
        def window(package, x):
            return ET.fromstring(f'<hierarchy><node package="{package}" text="{label}" class="android.widget.Button" '
                                 f'enabled="true" clickable="true" bounds="[{x},0][60,40]"/></hierarchy>')
        wrong = window(journal_devices.FIRST, 0)
        right = window(journal_devices.SECOND, 20)
        read.side_effect = [wrong, wrong, right, right]
        registration.tap('common.sign_in', 'android.widget.Button', package=journal_devices.SECOND)
        shell.assert_called_once_with('input', 'tap', '40', '20')

    @patch('registration.time.sleep')
    @patch('registration.shell')
    @patch('registration.tap')
    @patch('registration.read_window')
    def test_delayed_fresh_choice_is_answered_once_only_on_an_empty_installation(self, read, tap, shell, _sleep):
        label = registration.LABELS['account.fresh_journal']
        prompt = ET.fromstring(f'<hierarchy><node package="{journal_devices.SECOND}" text="{label}"/></hierarchy>')
        shell.side_effect = ['starting', 'login', 'login', self.legacy]
        read.side_effect = [ET.fromstring('<hierarchy/>'), prompt]
        registration.wait_for_journal(journal_devices.SECOND, fresh=True)
        tap.assert_called_once_with('account.fresh_journal', package=journal_devices.SECOND)

    @patch('registration.time.monotonic', side_effect=[0, 1, 31])
    @patch('registration.time.sleep')
    @patch('registration.shell', return_value=preview)
    @patch('registration.tap')
    @patch('registration.read_window')
    def test_upgrade_does_not_claim_a_journal_or_log_form_values(self, read, tap, _shell, _sleep, _clock):
        label = registration.LABELS['account.fresh_journal']
        read.return_value = ET.fromstring(f'<hierarchy><node package="{journal_devices.SECOND}" text="{label}"/>'
                                          f'<node package="{journal_devices.SECOND}" text="sensitive-value"/></hierarchy>')
        with self.assertRaisesRegex(RuntimeError, 'account.fresh_journal') as failure:
            registration.wait_for_journal(journal_devices.SECOND)
        self.assertNotIn('sensitive-value', str(failure.exception))
        tap.assert_not_called()

    @patch('registration.shell', return_value='Success')
    @patch('registration.launch')
    @patch('registration.enter')
    @patch('registration.tap')
    @patch('registration.wait_for_journal', side_effect=RuntimeError('Login failed'))
    def test_native_login_failure_stops_before_webview_without_resubmitting(self, wait, tap, enter, _launch, _shell):
        pkg = journal_devices.SECOND
        with self.assertRaisesRegex(RuntimeError, 'Login failed'):
            journal_devices.sign_in(pkg, ('test@example.test', 'fixture'), fresh=True)
        wait.assert_called_once_with(pkg, fresh=True)
        tap.assert_called_once_with('common.sign_in', 'android.widget.Button', package=pkg)
        self.assertEqual([call.kwargs['package'] for call in enter.call_args_list], [pkg, pkg])
