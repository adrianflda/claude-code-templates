"""Slice a: Bedrock detection, config dir, doctor read-only (BR-DET-*, BR-CLI-*, BR-DOC-RO)."""
import json
import os
import unittest

from bedrock_helpers import Box, covers, doctor, report, apply_mod, write

BAD_DAYS = ("0", "-3", "1.5", "abc")


def snapshot(path):
    out = {}
    for base, dirs, files in os.walk(path):
        for name in dirs:
            out[os.path.relpath(os.path.join(base, name), path) + "/"] = None
        for name in files:
            p = os.path.join(base, name)
            with open(p, "rb") as f:
                out[os.path.relpath(p, path)] = (f.read(), os.stat(p).st_mtime_ns)
    return out


class DetectionTest(unittest.TestCase):
    @covers("BR-DET-1", "BR-DET-3")
    def test_detection_by_source_value_and_conflict(self):
        cases = [("1", "", True), ("true", "", True), ("TRUE", "", True), ("", "1", True), ("", "true", True),
                 ("", "", False), ("0", "", False), ("false", "", False), ("", "0", False),
                 ("1", "0", True), ("0", "1", False)]
        for proc, file, has in cases:
            with self.subTest(proc=proc, file=file):
                box = Box(self)
                box.settings(env={"CLAUDE_CODE_USE_BEDROCK": file} if file else {}, bedrock=False)
                res = box.doctor(CLAUDE_CODE_USE_BEDROCK=proc or None)
                self.assertEqual(bool(res.rows("bedrock")), has, res.out)

    @covers("BR-DET-3")
    def test_source_and_directory_are_named(self):
        box = Box(self)
        box.settings()
        _, text = box.doctor().row("bedrock")
        self.assertIn("settings.env", text)
        self.assertIn(box.cfg, text)
        _, text = box.doctor(CLAUDE_CODE_USE_BEDROCK="1").row("bedrock")
        self.assertIn("process env", text)

    @covers("BR-DET-2")
    def test_no_bedrock_row_whatever_the_other_knobs_hold(self):
        for var, value in (("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "8000"), ("MAX_THINKING_TOKENS", "0"),
                           ("DISABLE_PROMPT_CACHING", "1")):
            with self.subTest(var=var):
                box = Box(self)
                box.settings(env={var: value}, bedrock=False, effortLevel="high")
                res = box.doctor()
                self.assertEqual([c for c in res.checks() if c.startswith("bedrock")], [], res.out)
                self.assertIn("autocompact", res.checks())

    @covers("BR-DET-4")
    def test_exit_code_is_one_iff_a_warn_exists_with_the_new_rows(self):
        box = Box(self)
        quiet = {"CLAUDE_CODE_SUBAGENT_MODEL": "sonnet", "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "300000"}
        box.settings(env=quiet, effortLevel="medium")
        res = box.doctor()
        self.assertNotIn("WARN", [s for c in res.checks() for s, _ in res.rows(c)], res.out)
        self.assertEqual(res.code, 0, res.out)
        box.settings(env=dict(quiet, DISABLE_PROMPT_CACHING="1"), effortLevel="medium")
        res = box.doctor()
        self.assertEqual(res.row("bedrock-cache")[0], "WARN")
        self.assertEqual(res.code, 1)

    @covers("BR-DET-4")
    def test_the_documented_invocation_without_config_dir_keeps_working(self):
        box = Box(self)
        box.settings(bedrock=False, effortLevel="high")
        res = box.doctor(cfg_flag=False, CLAUDE_CONFIG_DIR=box.cfg)
        self.assertEqual(res.row("effort")[0], "WARN")
        self.assertEqual(res.code, 1)


class UnreadableSettingsTest(unittest.TestCase):
    @covers("BR-DET-5")
    def test_unreadable_settings_fall_back_to_the_process_env(self):
        for defect, text in (("not valid JSON", "{not json"), ("a JSON array", "[1]"),
                             ("env is a string", '{"env": "x"}')):
            with self.subTest(defect=defect):
                box = Box(self)
                write(box.settings_path, text)
                res = box.doctor(CLAUDE_CODE_USE_BEDROCK="1")
                status, wtext = res.row("bedrock-settings")
                self.assertEqual(status, "WARN")
                self.assertIn(box.settings_path, wtext)
                self.assertIn("fix: repair the file", wtext)
                self.assertIn("risk: none - checks are incomplete", wtext)
                self.assertIn("saving: none claimed", wtext)
                self.assertIn("process env", res.row("bedrock")[1])

    @covers("BR-DET-5")
    def test_settings_that_are_not_utf8_are_a_warn_row_not_a_crash(self):
        box = Box(self)
        with open(box.settings_path, "wb") as f:
            f.write(b'{"env": {"X": "\xff\xfe"}}')
        res = box.doctor(CLAUDE_CODE_USE_BEDROCK="1")
        status, wtext = res.row("bedrock-settings")
        self.assertEqual(status, "WARN")
        self.assertIn("not valid JSON", wtext)
        self.assertIn("process env", res.row("bedrock")[1])

    @covers("BR-DET-5")
    def test_a_file_unreadable_alone_does_not_make_bedrock(self):
        box = Box(self)
        write(box.settings_path, "{not json")
        res = box.doctor()
        self.assertEqual(res.rows("bedrock"), [])
        self.assertEqual([c for c in res.checks() if c.startswith("bedrock")], [])


class ConfigDirTest(unittest.TestCase):
    @covers("BR-CLI-1")
    def test_the_flag_wins_over_the_env_and_applies_to_existing_checks(self):
        box = Box(self)
        other = os.path.join(box.home, "other")
        box.settings(bedrock=False, effortLevel="high")
        write(os.path.join(other, "settings.json"), json.dumps({"effortLevel": "medium"}))
        res = box.doctor(CLAUDE_CONFIG_DIR=other)  # --config-dir cfg is prepended
        self.assertEqual(res.row("effort")[0], "WARN")
        res = box.doctor(cfg_flag=False, CLAUDE_CONFIG_DIR=other)
        self.assertEqual(res.row("effort")[0], "PASS")

    @covers("BR-CLI-2")
    def test_a_bad_config_dir_exits_2_and_creates_nothing(self):
        box = Box(self)
        regular = os.path.join(box.home, "a-regular-file")
        write(regular, "x")
        missing = os.path.join(box.home, "does-not-exist")
        before = snapshot(box.root)
        # positive control: a real directory is accepted by every tool, so exit 2 below is about the path
        self.assertIn(box.doctor().code, (0, 1))
        self.assertEqual(box.report().code, 0)
        self.assertIn(box.apply("--no-claude-mem").code, (0, 3))
        self.assertEqual(snapshot(box.root), before)
        for name, run, path in (("doctor", box.doctor, missing), ("applier", box.apply, regular),
                                ("report", box.report, missing), ("doctor-file", box.doctor, regular)):
            with self.subTest(tool=name):
                res = run(cfg_flag=False, *(["--config-dir", path] + (["--apply"] if name == "applier" else [])))
                self.assertEqual(res.code, 2, res.out + res.err)
        self.assertEqual(snapshot(box.root), before)

    @covers("BR-CLI-4")
    def test_days_must_be_a_positive_integer(self):
        box = Box(self)
        box.settings()
        for value in BAD_DAYS:
            with self.subTest(tool="doctor", value=value):
                self.assertEqual(box.doctor("--days", value).code, 2)
        for value in ("0", "-1", "x"):
            with self.subTest(tool="report", value=value):
                res = box.report("--days", value)
                self.assertEqual(res.code, 2)
                self.assertEqual(res.out, "")
        self.assertIn(box.doctor("--days", "3").code, (0, 1))
        self.assertEqual(box.report("--days", "3").code, 0)

    @covers("BR-CLI-5")
    def test_the_doctor_reads_transcripts_only_from_the_chosen_config_dir(self):
        box = Box(self)
        box.settings(env={"DISABLE_PROMPT_CACHING": "1"})
        other = os.path.join(box.home, "work")
        box.calls(2, "claude-opus-5-5", 10000, cfg=other)
        _, text = box.doctor("--days", "1").row("bedrock-cache")
        self.assertIn("not estimable (no calls in the last 1 day)", text)

    @covers("BR-DOC-RO")
    def test_the_doctor_writes_nothing(self):
        box = Box(self)
        box.settings(env={"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_SUBAGENT_MODEL": "opus",
                          "ANTHROPIC_SMALL_FAST_MODEL": "haiku"}, model="fable")
        box.calls(3, "claude-sonnet-5-5", 1000, requested="claude-fable-5-2")
        box.raw("{truncated")
        before = snapshot(box.root)
        res = box.doctor("--days", "30")
        self.assertEqual(res.code, 1)
        self.assertEqual(snapshot(box.root), before)


if __name__ == "__main__":
    unittest.main()
