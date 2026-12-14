"""Verify BB-Plus static website integrity, locale pairing, and privacy parity."""

from __future__ import annotations

import datetime as dt
import hashlib
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

DEFAULT_BASE_URL = "https://bb-plus.nuochen.dev/"
PRIVACY_MD_URL = "https://github.com/nuochan/BB-Plus/blob/main/privacy.md"
SHA_COMMENT_RE = re.compile(r"^\s*privacy-source-sha256:\s*([0-9a-f]{64})\s*$")
LAST_UPDATED_RE = re.compile(r"^Last updated:\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})\.\s*$", re.MULTILINE)
LOCALE_TAG_RE = re.compile(r"^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$")
H2_MD_RE = re.compile(r"^##\s+\S", re.MULTILINE)
EXTERNAL_SCHEMES = ("http", "https", "mailto")


class PageParser(HTMLParser):
	"""Collect structural metadata and links from a static HTML document."""

	def __init__(self) -> None:
		super().__init__(convert_charrefs=True)
		self.html_lang: str | None = None
		self.links: list[dict[str, str]] = []
		self.anchors: list[dict[str, str]] = []
		self.nav_anchors: list[dict[str, str]] = []
		self.media_srcs: list[str] = []
		self.h2_count = 0
		self.time_datetimes: list[str] = []
		self.comments: list[str] = []
		self.has_governing_notice = False
		self.governing_notice_hrefs: list[str] = []
		self._nav_depth = 0
		self._notice_depth = 0

	def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
		attr_map = {k.lower(): (v or "") for k, v in attrs}
		t = tag.lower()
		if t == "html" and self.html_lang is None:
			self.html_lang = attr_map.get("lang", "")
		elif t == "link":
			self.links.append(attr_map)
		elif t == "nav":
			classes = set(attr_map.get("class", "").split())
			if self._nav_depth > 0 or "lang-nav" in classes:
				self._nav_depth += 1
		elif t == "a":
			self.anchors.append(attr_map)
			if self._nav_depth > 0:
				self.nav_anchors.append(attr_map)
			if self._notice_depth > 0 and "href" in attr_map:
				self.governing_notice_hrefs.append(attr_map["href"])
		elif t in ("img", "script") and "src" in attr_map:
			self.media_srcs.append(attr_map["src"])
		elif t == "h2":
			self.h2_count += 1
		elif t == "time" and "datetime" in attr_map:
			self.time_datetimes.append(attr_map["datetime"])

		if attr_map.get("data-governing-notice") == "en":
			self.has_governing_notice = True
			self._notice_depth += 1
		elif self._notice_depth > 0 and t not in ("br", "img", "link", "meta", "hr", "input"):
			self._notice_depth += 1

	def handle_endtag(self, tag: str) -> None:
		t = tag.lower()
		if t == "nav" and self._nav_depth > 0:
			self._nav_depth -= 1
		if self._notice_depth > 0 and t not in ("br", "img", "link", "meta", "hr", "input"):
			self._notice_depth -= 1

	def handle_comment(self, data: str) -> None:
		self.comments.append(data)


def parse_html_file(path: Path) -> PageParser:
	parser = PageParser()
	parser.feed(path.read_text(encoding="utf-8"))
	parser.close()
	return parser


def expected_page_url(base_url: str, locale: str | None, page_name: str) -> str:
	base = base_url.rstrip("/") + "/"
	prefix = f"{base}{locale}/" if locale else base
	if page_name == "index.html":
		return prefix
	slug = page_name[:-5] if page_name.endswith(".html") else page_name
	return f"{prefix}{slug}"


def resolve_local_ref(html_path: Path, docs_root: Path, raw_ref: str) -> Path | None:
	parts = urlsplit(raw_ref)
	if parts.scheme.lower() in EXTERNAL_SCHEMES:
		return None
	if not parts.path:
		return None
	if parts.path.startswith("/"):
		return None
	candidate = (html_path.parent / parts.path).resolve()
	docs_resolved = docs_root.resolve()
	try:
		candidate.relative_to(docs_resolved)
	except ValueError:
		return Path("__ESCAPES_DOCS__")
	if candidate.is_dir():
		return candidate / "index.html"
	return candidate


def parse_privacy_source(privacy_md: Path) -> tuple[str, int, str]:
	text = privacy_md.read_text(encoding="utf-8").replace("\r\n", "\n")
	digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
	h2_count = len(H2_MD_RE.findall(text))
	match = LAST_UPDATED_RE.search(text)
	if not match:
		raise ValueError(f"{privacy_md}: missing 'Last updated: <day> <Month> <year>.' line")
	parsed_date = dt.datetime.strptime(match.group(1), "%d %B %Y").date().isoformat()
	return digest, h2_count, parsed_date


def check_docs(repo_root: Path, base_url: str = DEFAULT_BASE_URL) -> list[str]:
	repo_root = repo_root.resolve()
	errors: list[str] = []
	docs_root = repo_root / "docs"
	privacy_md = repo_root / "privacy.md"

	if not docs_root.is_dir():
		return [f"missing docs directory: {docs_root}"]
	if not privacy_md.is_file():
		return [f"missing privacy source file: {privacy_md}"]

	root_pages = sorted(p.name for p in docs_root.glob("*.html"))
	for required in ("index.html", "privacy.html"):
		if required not in root_pages:
			errors.append(f"docs/{required}: missing required root page")

	locale_dirs = sorted(p.name for p in docs_root.iterdir() if p.is_dir())
	if not locale_dirs:
		errors.append("docs/: expected at least one localized subdirectory (for example, zh-Hans)")

	valid_locales: list[str] = []
	for locale in locale_dirs:
		if locale == "zh":
			errors.append("docs/zh/: use an explicit BCP 47 script tag such as zh-Hans or zh-Hant")
		elif not LOCALE_TAG_RE.match(locale):
			errors.append(f"docs/{locale}/: invalid BCP 47 locale folder name")
		else:
			valid_locales.append(locale)

		locale_path = docs_root / locale
		for forbidden_asset in ("icon.png", "style.css"):
			if (locale_path / forbidden_asset).exists():
				errors.append(
					f"docs/{locale}/{forbidden_asset}: duplicate asset; reference ../{forbidden_asset}"
				)

		locale_pages = sorted(p.name for p in locale_path.glob("*.html"))
		missing_pages = sorted(set(root_pages) - set(locale_pages))
		extra_pages = sorted(set(locale_pages) - set(root_pages))
		for page in missing_pages:
			errors.append(f"docs/{locale}/{page}: missing counterpart for docs/{page}")
		for page in extra_pages:
			errors.append(f"docs/{locale}/{page}: extra page with no root docs/{page} counterpart")

	try:
		expected_sha, expected_h2_count, expected_date = parse_privacy_source(privacy_md)
	except ValueError as exc:
		errors.append(str(exc))
		return errors

	all_locales: list[str | None] = [None, *valid_locales]
	for locale in all_locales:
		page_dir = docs_root / locale if locale else docs_root
		expected_lang = locale or "en"
		for page_name in root_pages:
			html_path = page_dir / page_name
			if not html_path.is_file():
				continue
			rel_label = html_path.relative_to(repo_root).as_posix()
			parsed = parse_html_file(html_path)

			if parsed.html_lang != expected_lang:
				errors.append(
					f"{rel_label}: expected <html lang=\"{expected_lang}\">, found {parsed.html_lang!r}"
				)

			# Verify every local href and src resolves inside docs/.
			all_refs: list[str] = []
			all_refs.extend(link.get("href", "") for link in parsed.links if "href" in link)
			all_refs.extend(anchor.get("href", "") for anchor in parsed.anchors if "href" in anchor)
			all_refs.extend(parsed.media_srcs)
			for ref in all_refs:
				resolved = resolve_local_ref(html_path, docs_root, ref)
				if resolved is None:
					continue
				if resolved == Path("__ESCAPES_DOCS__"):
					errors.append(f"{rel_label}: relative reference escapes docs/: {ref!r}")
				elif not resolved.is_file():
					errors.append(f"{rel_label}: broken relative reference {ref!r}")

			# Verify canonical and hreflang alternates.
			canonicals = [
				link.get("href", "")
				for link in parsed.links
				if "canonical" in link.get("rel", "").split()
			]
			expected_canonical = expected_page_url(base_url, locale, page_name)
			if canonicals != [expected_canonical]:
				errors.append(
					f"{rel_label}: canonical mismatch: expected {[expected_canonical]}, found {canonicals}"
				)

			alternates: dict[str, str] = {}
			for link in parsed.links:
				if "alternate" in link.get("rel", "").split() and "hreflang" in link:
					alternates[link["hreflang"]] = link.get("href", "")
			expected_alternates = {
				"en": expected_page_url(base_url, None, page_name),
				"x-default": expected_page_url(base_url, None, page_name),
				**{loc: expected_page_url(base_url, loc, page_name) for loc in valid_locales},
			}
			if alternates != expected_alternates:
				errors.append(
					f"{rel_label}: hreflang alternates mismatch: expected {expected_alternates}, found {alternates}"
				)

			# Verify paired language switcher targets every other locale's exact counterpart.
			nav_targets: dict[str, Path] = {}
			for anchor in parsed.nav_anchors:
				hreflang = anchor.get("hreflang", "")
				href = anchor.get("href", "")
				resolved = resolve_local_ref(html_path, docs_root, href)
				if hreflang and resolved and resolved.is_file():
					nav_targets[hreflang] = resolved.resolve()
			for other_locale in all_locales:
				other_tag = other_locale or "en"
				if other_tag == expected_lang:
					continue
				expected_target = (
					(docs_root / other_locale / page_name) if other_locale else (docs_root / page_name)
				).resolve()
				if nav_targets.get(other_tag) != expected_target:
					errors.append(
						f"{rel_label}: lang-nav missing paired link for {other_tag!r} -> "
						f"{expected_target.relative_to(repo_root).as_posix()}"
					)

			# Verify privacy policy parity.
			if page_name == "privacy.html":
				shas = [
					match.group(1)
					for comment in parsed.comments
					if (match := SHA_COMMENT_RE.match(comment))
				]
				if shas != [expected_sha]:
					errors.append(
						f"{rel_label}: privacy-source-sha256 mismatch: expected {expected_sha}, found {shas}"
					)
				if parsed.h2_count != expected_h2_count:
					errors.append(
						f"{rel_label}: expected {expected_h2_count} <h2> sections to match privacy.md, "
						f"found {parsed.h2_count}"
					)
				if expected_date not in parsed.time_datetimes:
					errors.append(
						f"{rel_label}: expected <time datetime=\"{expected_date}\"> matching privacy.md, "
						f"found {parsed.time_datetimes}"
					)
				if locale is not None:
					if not parsed.has_governing_notice:
						errors.append(
							f"{rel_label}: missing English-precedence notice (data-governing-notice=\"en\")"
						)
					else:
						en_privacy = (docs_root / "privacy.html").resolve()
						resolved_notice_targets = {
							r.resolve()
							for href in parsed.governing_notice_hrefs
							if (r := resolve_local_ref(html_path, docs_root, href)) is not None
							and r.is_file()
						}
						if en_privacy not in resolved_notice_targets:
							errors.append(
								f"{rel_label}: governing notice must link to ../privacy.html"
							)
						if PRIVACY_MD_URL not in parsed.governing_notice_hrefs:
							errors.append(
								f"{rel_label}: governing notice must link to {PRIVACY_MD_URL}"
							)

	return errors


def main(argv: list[str] | None = None) -> int:
	args = argv if argv is not None else sys.argv[1:]
	repo_root = Path(args[0]).resolve() if args else Path(__file__).resolve().parent.parent
	errors = check_docs(repo_root)
	if errors:
		for err in errors:
			print(f"ERROR: {err}", file=sys.stderr)
		print(f"FAIL: {len(errors)} documentation check error(s)", file=sys.stderr)
		return 1
	docs_root = repo_root / "docs"
	locales = ["en", *sorted(p.name for p in docs_root.iterdir() if p.is_dir())]
	html_count = sum(1 for _ in docs_root.rglob("*.html"))
	print(f"OK: checked {html_count} HTML pages across locales: {', '.join(locales)}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
