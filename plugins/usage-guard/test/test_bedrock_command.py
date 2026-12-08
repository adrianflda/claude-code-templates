"""Slice f: the /usage-guard command forwards and documents the Bedrock flags (BR-CLI-4, BR-CLI-6)."""
import os
import re
import unittest

from bedrock_helpers import PLUGIN, covers

COMMAND = os.path.join(PLUGIN, "commands", "usage-guard.md")


def section(text, name):
    """The bullet of subcommand ``name``: from its ``- `name`` line to the next top-level bullet."""
    m = re.search(rf"(?ms)^- `{name}\b.*?(?=^- `|\Z)", text)
    assert m, f"no section for {name}"
    return m.group(0)


class CommandFileTest(unittest.TestCase):
    def setUp(self):
        with open(COMMAND, encoding="utf-8") as f:
            self.text = f.read()

    @covers("BR-CLI-6")
    def test_each_subcommand_forwards_its_flags_unchanged(self):
        expected = {"report": ("--config-dir", "--bedrock", "--before", "--after", "--days"),
                    "doctor": ("--config-dir", "--days"),
                    "setup": ("--config-dir", "--fix", "--main-model", "--subagent-model", "--haiku-model",
                              "--autocompact-window", "--revert", "--apply")}
        for name, flags in expected.items():
            body = section(self.text, name)
            self.assertIn("scripts/" + {"report": "report", "doctor": "doctor", "setup": "apply"}[name] + ".py", body)
            for flag in flags:
                with self.subTest(sub=name, flag=flag):
                    self.assertIn(flag, body)
            self.assertRegex(body, r"(?i)forward")

    @covers("BR-CLI-4")
    def test_every_new_flag_is_listed_in_the_help_text(self):
        for flag in ("--config-dir", "--fix", "--main-model", "--subagent-model", "--haiku-model", "--autocompact-window",
                     "--revert", "--bedrock", "--before", "--after", "--days"):
            self.assertIn(f"`{flag}", self.text, flag)

    @covers("BR-CLI-6", "BR-APPLY-1")
    def test_nothing_is_applied_without_the_user_agreeing(self):
        self.assertRegex(self.text, r"(?i)dry run")
        self.assertRegex(self.text, r"--apply.*only if the user")


if __name__ == "__main__":
    unittest.main()
