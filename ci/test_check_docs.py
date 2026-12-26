"""Unit tests for ci/check-docs.py."""

from __future__ import annotations

import importlib.util
import re
import shutil
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CHECK_SCRIPT = REPO_ROOT / "ci" / "check-docs.py"


def load_checker():
	spec = importlib.util.spec_from_file_location("check_docs_module", CHECK_SCRIPT)
	assert spec is not None and spec.loader is not None
	module = importlib.util.module_from_spec(spec)
	spec.loader.exec_module(module)
	return module


class CheckDocsTests(unittest.TestCase):
	def setUp(self) -> None:
		self.checker = load_checker()
		self.tmp = Path(tempfile.mkdtemp(prefix="bb-plus-docs-test-"))
		shutil.copytree(REPO_ROOT / "docs", self.tmp / "docs")
		shutil.copy2(REPO_ROOT / "privacy.md", self.tmp / "privacy.md")

	def tearDown(self) -> None:
		shutil.rmtree(self.tmp, ignore_errors=True)

	def test_live_docs_pass(self) -> None:
		errors = self.checker.check_docs(self.tmp)
		self.assertEqual(errors, [])

	def test_detects_missing_locale_counterpart(self) -> None:
		(self.tmp / "docs" / "zh-Hans" / "privacy.html").unlink()
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any("docs/zh-Hans/privacy.html: missing counterpart" in e for e in errors),
			errors,
		)

	def test_detects_duplicate_icon_in_locale(self) -> None:
		shutil.copy2(
			self.tmp / "docs" / "icon.png",
			self.tmp / "docs" / "zh-Hans" / "icon.png",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any("docs/zh-Hans/icon.png: duplicate asset" in e for e in errors),
			errors,
		)

	def test_rejects_bare_zh_locale_folder(self) -> None:
		shutil.copytree(self.tmp / "docs" / "zh-Hans", self.tmp / "docs" / "zh")
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(any("docs/zh/:" in e for e in errors), errors)

	def test_detects_wrong_html_lang_attribute(self) -> None:
		zh_index = self.tmp / "docs" / "zh-Hans" / "index.html"
		zh_index.write_text(
			zh_index.read_text(encoding="utf-8").replace('lang="zh-Hans"', 'lang="zh"', 1),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any(
				'docs/zh-Hans/index.html: expected <html lang="zh-Hans">' in e
				for e in errors
			),
			errors,
		)

	def test_detects_broken_relative_asset_link(self) -> None:
		zh_index = self.tmp / "docs" / "zh-Hans" / "index.html"
		zh_index.write_text(
			zh_index.read_text(encoding="utf-8").replace('src="../icon.png"', 'src="./missing.png"'),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any(
				"docs/zh-Hans/index.html: broken relative reference './missing.png'" in e
				for e in errors
			),
			errors,
		)

	def test_detects_broken_switcher_pair(self) -> None:
		en_privacy = self.tmp / "docs" / "privacy.html"
		en_privacy.write_text(
			en_privacy.read_text(encoding="utf-8").replace(
				'href="./zh-Hans/privacy.html"', 'href="./zh-Hans/"'
			),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any("docs/privacy.html: lang-nav missing paired link for 'zh-Hans'" in e for e in errors),
			errors,
		)

	def test_detects_privacy_md_drift(self) -> None:
		privacy_md = self.tmp / "privacy.md"
		privacy_md.write_text(
			privacy_md.read_text(encoding="utf-8") + "\nAdditional clause.\n",
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any("docs/privacy.html: privacy-source-sha256 mismatch" in e for e in errors),
			errors,
		)
		self.assertTrue(
			any("docs/zh-Hans/privacy.html: privacy-source-sha256 mismatch" in e for e in errors),
			errors,
		)

	def test_detects_h2_section_count_drift(self) -> None:
		expected_sections = sum(
			1
			for line in (self.tmp / "privacy.md").read_text(encoding="utf-8").splitlines()
			if line.startswith("## ")
		)
		self.assertGreater(expected_sections, 1)
		zh_privacy = self.tmp / "docs" / "zh-Hans" / "privacy.html"
		zh_privacy.write_text(
			zh_privacy.read_text(encoding="utf-8").replace("<h2>第三方</h2>", "<h3>第三方</h3>"),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any(f"docs/zh-Hans/privacy.html: expected {expected_sections} <h2> sections" in e for e in errors),
			errors,
		)

	def test_detects_date_skew(self) -> None:
		zh_privacy = self.tmp / "docs" / "zh-Hans" / "privacy.html"
		content = zh_privacy.read_text(encoding="utf-8")
		match = re.search(r'datetime="(\d{4}-\d{2}-\d{2})"', content)
		self.assertIsNotNone(match)
		assert match is not None
		expected_date = match.group(1)
		zh_privacy.write_text(
			content.replace(match.group(0), 'datetime="2000-01-01"', 1),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any(f'docs/zh-Hans/privacy.html: expected <time datetime="{expected_date}">' in e for e in errors),
			errors,
		)

	def test_detects_missing_governing_english_notice(self) -> None:
		zh_privacy = self.tmp / "docs" / "zh-Hans" / "privacy.html"
		zh_privacy.write_text(
			zh_privacy.read_text(encoding="utf-8").replace('data-governing-notice="en"', ""),
			encoding="utf-8",
		)
		errors = self.checker.check_docs(self.tmp)
		self.assertTrue(
			any("docs/zh-Hans/privacy.html: missing English-precedence notice" in e for e in errors),
			errors,
		)


if __name__ == "__main__":
	unittest.main()
