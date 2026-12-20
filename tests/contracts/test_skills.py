from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ProjectSkills(unittest.TestCase):
    def test_discovery_and_links(self):
        names = {"icaan-local-setup", "icaan-api-integration", "icaan-map-performance"}
        for name in names:
            skill = ROOT / "skills" / name / "SKILL.md"
            text = skill.read_text()
            self.assertTrue(text.startswith("---\nname: " + name + "\ndescription: "))
            for client in (".agents", ".claude"):
                entry = ROOT / client / "skills" / name / "SKILL.md"
                self.assertEqual(entry.resolve(strict=True), skill)
                for link in re.findall(r"\]\(([^)#]+)", text):
                    if "://" not in link:
                        self.assertTrue((entry.parent / link).resolve().exists(), link)
