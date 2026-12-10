"""Verify that dropping a language cannot pass the release dictionary check."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

source = Path(__file__).resolve().parents[1] / "scripts/index-translations.py"
spec = importlib.util.spec_from_file_location("translations", source)
translations = importlib.util.module_from_spec(spec)
spec.loader.exec_module(translations)


class LocaleRegistryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.assets = self.root / "app/src/main/assets"
        self.assets.mkdir(parents=True)
        self.android = self.root / "app/src/main/res/xml/locales_config.xml"
        self.android.parent.mkdir(parents=True)
        self.enterContext(patch.multiple(translations, ROOT=self.root, ASSETS=self.assets))
        self.enterContext(patch.object(translations, "EU_LANGUAGES", {"de", "en"}))
        self.registry(["de", "en"], ["de", "en"])
        for locale in ("de", "en"):
            (self.assets / f"strings-{locale}.json").write_text("{}")
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "Base")

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True)

    def registry(self, picker, android):
        (self.assets / "ui-locales.json").write_text(json.dumps(picker))
        tags = "".join(f'<locale android:name="{tag}"/>' for tag in android)
        self.android.write_text('<locale-config xmlns:android="http://schemas.android.com/apk/res/android">'
                                + tags + '</locale-config>')

    def validate(self):
        translations.registered_locales(sorted(self.assets.glob("strings-*.json")))

    def test_complete_removal_fails_against_release(self):
        (self.assets / "strings-de.json").unlink()
        self.registry(["en"], ["en"])
        with self.assertRaisesRegex(ValueError, "official EU languages.*de"):
            self.validate()

    def test_missing_android_entry_fails(self):
        self.registry(["de", "en"], ["en"])
        with self.assertRaisesRegex(ValueError, "Android locales_config.xml"):
            self.validate()

    def test_unlisted_regional_dictionary_cannot_be_added(self):
        (self.assets / "strings-en-gb.json").write_text("{}")
        self.registry(["de", "en", "en-gb"], ["de", "en", "en-GB"])
        with self.assertRaisesRegex(ValueError, "official EU languages"):
            self.validate()


class ReviewStatusTest(unittest.TestCase):
    english = {"sync.consent": "Save trips privately to your account.", "common.ok": "OK"}

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.assets = Path(directory.name)
        self.enterContext(patch.multiple(translations, ASSETS=self.assets))
        for code in ("cs", "en"):
            for document in translations.LEGAL_DOCUMENTS:
                (self.assets / f"{document}-{code}.txt").write_text("Text")

    def status(self, reviewed=("cs", "en"), languages=("cs", "en"), messages=("sync.consent",)):
        (self.assets / "translation-status.json").write_text(json.dumps(
            {"reviewed": list(reviewed), "legal": {"languages": list(languages), "messages": list(messages)}}))
        return translations.review_status(self.english, ["cs", "de", "en"])

    def test_valid_registry_returns_legal_languages_and_messages(self):
        self.assertEqual(self.status(), ({"cs", "en"}, {"sync.consent"}))

    def test_unreviewed_legal_language_fails(self):
        with self.assertRaisesRegex(ValueError, "legal languages must be reviewed"):
            self.status(languages=("cs", "de", "en"))

    def test_legal_language_needs_its_documents(self):
        (self.assets / "privacy-cs.txt").unlink()
        with self.assertRaisesRegex(ValueError, "Legal language cs lacks privacy-cs.txt"):
            self.status()

    def test_unknown_legal_message_fails(self):
        with self.assertRaisesRegex(ValueError, "unknown legal messages.*retention.policy"):
            self.status(messages=("retention.policy",))

    def test_review_of_an_unpackaged_language_fails(self):
        with self.assertRaisesRegex(ValueError, "reviewed must list packaged languages"):
            self.status(reviewed=("cs", "en", "br"))


class GuideContentTest(unittest.TestCase):
    steps = {"atlas.help"}
    titles = {"help-topics.waters.title"}
    hints = {"field-hints.fish"}
    english = {
        "atlas.help": "The online map provider receives the map extent and device IP address.",
        "help-topics.waters.title": "Waters",
        "field-hints.fish": "Choose a fish from the list or enter the species name yourself.",
    }

    def validate(self, locale, entries):
        translations.validate_guide(locale, entries, self.english, self.titles | self.steps, self.steps, self.hints)

    def test_base_language_requires_every_title_and_step_including_shared_steps(self):
        with self.assertRaisesRegex(ValueError, "missing help translations.*atlas.help"):
            self.validate("br", {"help-topics.waters.title": "Dour"})

    def test_partially_translated_paragraph_is_detected(self):
        key = "field-hints.fish"
        mixed = {key: "Wahl: Choose a fish from the list. Dann bestaetigen."}
        with self.assertRaisesRegex(ValueError, "untranslated English phrase"):
            self.validate("de-at", mixed)

    def test_base_language_requires_contextual_field_hints(self):
        entries = {"atlas.help": "Karte", "help-topics.waters.title": "Wasser"}
        with self.assertRaisesRegex(ValueError, "missing help translations.*field-hints.fish"):
            self.validate("de", entries)

    def test_numeric_range_includes_the_negative_bound(self):
        source = {"field-hints.lat": "Latitude from -90 to 90"}
        with self.assertRaisesRegex(ValueError, "missing negative coordinate bound"):
            translations.validate_guide("fr", {"field-hints.lat": "Latitude de 90 a 90"},
                                        source, set(), set(), source.keys())

    def test_map_provider_or_ip_cannot_disappear(self):
        key = "atlas.help"
        source = {key: "openmaps.fr, CUZK and EOX receive the IP address."}
        for name in ("openmaps.fr", "CUZK", "EOX", "IP"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "missing map provider or IP"):
                translations.validate_guide("de", {key: source[key].replace(name, "")},
                                            source, {key}, {key}, set())

    def test_region_may_inherit_steps_but_an_english_copy_is_still_rejected(self):
        self.validate("fr-ca", {})
        self.validate("en-gb", self.english)
        for key in self.steps | self.hints:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "English source copied"):
                self.validate("fr-ca", {key: self.english[key].replace(" ", "  ")})


class PackagedAndroidResourcesTest(unittest.TestCase):
    def test_all_offered_languages_include_native_messages_and_format_arguments(self):
        import xml.etree.ElementTree as ET
        import re
        res = Path(__file__).resolve().parents[1] / "app/src/main/res"
        def strings(directory):
            return {node.attrib["name"]: node.text for node in ET.parse(res / directory / "strings.xml").findall("string")}
        reference = strings("values")
        for locale in translations.EU_LANGUAGES - {"en"}:
            translated = strings("values-" + locale)
            for key, message in reference.items():
                if key == "app_name":  # The brand can inherit its default spelling.
                    continue
                with self.subTest(locale=locale, key=key):
                    self.assertTrue(translated.get(key))
                    self.assertEqual(sorted(re.findall(r"%\d+\$[ds]", message)),
                                     sorted(re.findall(r"%\d+\$[ds]", translated[key])))


if __name__ == "__main__":
    unittest.main()
