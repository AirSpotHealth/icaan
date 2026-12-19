"""Regression checks for the two Auth messages and their portable sender artwork."""
from html.parser import HTMLParser
from pathlib import Path
import struct
import unittest
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]


class Message(HTMLParser):
    def __init__(self, name):
        super().__init__()
        self.links = []
        self.content = []
        self.embeds = []
        self.source = (ROOT / "supabase/templates" / (name + ".html")).read_text()
        self.feed(self.source)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.links.append(dict(attrs).get("href"))
        if tag in {"script", "img", "iframe", "form", "link"}:
            self.embeds.append(tag)

    def handle_data(self, data):
        self.content.append(data.strip())


class MailTests(unittest.TestCase):
    def test_auth_link_is_not_rewritten_or_duplicated(self):
        for name in ("confirmation", "recovery"):
            with self.subTest(name=name):
                mail = Message(name)
                self.assertEqual(mail.embeds, [])
                self.assertEqual(mail.links, ["{{ .ConfirmationURL }}"])
                self.assertEqual(mail.source.count("{{"), 1)
                self.assertIn("iCAAN", " ".join(mail.content))

    def test_browser_and_draft_instructions(self):
        self.assertIn("browser", " ".join(Message("recovery").content))
        self.assertIn("draft", " ".join(Message("confirmation").content))

    def test_sender_assets_are_square_and_self_contained(self):
        # Basic shape and portability only. This does not certify an email mark.
        folder = ROOT / "apps/web/public/brand"
        svg = ElementTree.parse(folder / "icaan.svg").getroot()
        self.assertEqual(svg.attrib["baseProfile"], "tiny-ps")
        self.assertEqual(svg.attrib["viewBox"], "0 0 1024 1024")
        self.assertEqual(svg.findtext("{*}title"), "iCAAN")
        for node in svg.iter():
            self.assertIn(node.tag.split("}")[-1], {"svg", "title", "desc", "rect", "circle", "g", "path"})
            self.assertFalse(any("href" in key or key.startswith("on") or "url(" in val
                                 for key, val in node.attrib.items()))
        png = (folder / "icaan.png").read_bytes()
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", png[16:24]), (1024, 1024))
