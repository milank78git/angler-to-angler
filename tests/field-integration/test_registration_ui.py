"""Verify Android UI reads can recover without repeating a user action or logging input."""
import io
import subprocess
import unittest
import xml.etree.ElementTree as ET
from unittest.mock import patch

import registration


class RegistrationWindowTest(unittest.TestCase):
    @patch('registration.shell')
    @patch('registration.read_window')
    def test_enter_leaves_the_registration_form_open_after_typing(self, read, shell):
        label = registration.LABELS['account.email']
        address = 'test@example.test'
        field = '<node class="android.widget.EditText" hint="{}" text="{}" focused="true" enabled="true" clickable="true" bounds="[0,0][40,60]"/>'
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
        self.assertEqual(shell.call_count, 3)
        self.assertTrue(all(call.args[0] == 'dumpsys' for call in shell.call_args_list))

    @patch('registration.time.sleep')
    @patch('registration.subprocess.run')
    def test_only_taps_once_after_a_transient_read_and_an_incomplete_window(self, run, _sleep):
        label = registration.LABELS['common.save_profile']
        window = f'<hierarchy><node text="{label}" enabled="true" clickable="true" bounds="[0,0][20,30]"/></hierarchy>'.encode()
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
            return ET.fromstring(f'<hierarchy><node text="{label}" enabled="true" clickable="true" bounds="[0,{y}][40,100]"/></hierarchy>')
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
