"""Publisher contract at the Google Play API boundary, without store credentials."""
import hashlib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('publish', Path(__file__).resolve().parents[1] / 'scripts/play/publish.py')
play = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(play)
SIGNED = b'signed bundle fixture'
VERSION = 1010300
TAG = 'v0.27.3-build.10300'
BUNDLE = {'versionCode': VERSION, 'sha256': hashlib.sha256(SIGNED).hexdigest()}


class ReleaseTest(unittest.TestCase):
    def test_upload_check_and_commit(self):
        with patch.object(play, 'request', side_effect=[{'id': '1'}, {}, {}, BUNDLE, {}, {}]) as api:
            play.publish(SIGNED, VERSION, TAG, 'alpha')
        methods = [call.args[0] for call in api.call_args_list]
        self.assertEqual(methods, ['POST', 'GET', 'GET', 'POST', 'PUT', 'POST'])
        self.assertEqual(api.call_args_list[3].args[2], SIGNED)
        self.assertEqual(api.call_args_list[4].args[2]['releases'][0],
                         {'name': TAG, 'status': 'completed', 'versionCodes': [str(VERSION)]})
        self.assertTrue(api.call_args_list[-1].args[1].endswith(':commit'))

    def test_already_committed_retry(self):
        current = {'releases': [{'status': 'completed', 'versionCodes': [str(VERSION)]}]}
        with patch.object(play, 'request', side_effect=[{'id': '1'}, current, {}]) as api:
            play.publish(SIGNED, VERSION, TAG, 'alpha')
        self.assertEqual(api.call_args.args[0], 'DELETE')

    def test_existing_bundle_is_reused_only_if_identical(self):
        for digest in (BUNDLE['sha256'], 'different'):
            with self.subTest(digest=digest):
                existing = {'bundles': [{**BUNDLE, 'sha256': digest}]}
                with patch.object(play, 'request', side_effect=[{'id': '1'}, {}, existing, {}, {}]) as api:
                    if digest == BUNDLE['sha256']:
                        play.publish(SIGNED, VERSION, TAG, 'production')
                        self.assertEqual(api.call_args_list[3].args[0], 'PUT')
                    else:
                        with self.assertRaises(ValueError):
                            play.publish(SIGNED, VERSION, TAG, 'production')
                        self.assertEqual(api.call_args.args[0], 'DELETE')

    def test_protect_newer_releases_and_unfinished_rollouts(self):
        for status, version in [('completed', VERSION + 1), ('draft', VERSION), ('inProgress', VERSION - 1)]:
            with self.subTest(status=status):
                current = {'releases': [{'status': status, 'versionCodes': [str(version)]}]}
                with patch.object(play, 'request', side_effect=[{'id': '1'}, current, {}]) as api:
                    with self.assertRaises(ValueError):
                        play.publish(SIGNED, VERSION, TAG, 'alpha')
                    self.assertEqual(api.call_args.args[0], 'DELETE')
