"""Slice e: the applier's Bedrock fixes (BR-APPLY-1..16, BR-CLI-1/2, INV-6..13)."""
import glob
import json
import os
import stat
import unittest

from bedrock_helpers import ARN, HAIKU45, Box, covers, read_bytes, tree, write

H5 = "us.anthropic.claude-haiku-5-5"
S5 = "us.anthropic.claude-sonnet-5-5"
O5 = "us.anthropic.claude-opus-5-5"
RECORD = "usage-guard-bedrock-revert.json"


def jload(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def backups(box):
    return sorted(glob.glob(os.path.join(box.cfg, "settings.json.*.bak")))


def entries(box):
    path = os.path.join(box.cfg, RECORD)
    return len(jload(path)["entries"]) if os.path.exists(path) else 0


def fixture(case, env=None, **top):
    box = Box(case)
    box.settings(env=env, **top)
    return box


class DryRunTest(unittest.TestCase):
    @covers("BR-APPLY-1", "INV-6")
    def test_the_default_prints_each_change_and_writes_nothing(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1", "ANTHROPIC_DEFAULT_HAIKU_MODEL": HAIKU45}, model="fable")
        before = tree(box.root)
        res = box.apply("--fix", "cache,main-model,haiku-model", "--main-model", O5, "--haiku-model", H5)
        self.assertEqual(res.code, 3, res.out + res.err)
        for line in ("env.DISABLE_PROMPT_CACHING: 1 -> (removed)", f"model: fable -> {O5}",
                     f"env.ANTHROPIC_DEFAULT_HAIKU_MODEL: {HAIKU45} -> {H5}", "3 change(s)"):
            self.assertIn(line, res.out)
        self.assertEqual(tree(box.root), before)

    @covers("BR-APPLY-1")
    def test_absent_and_compact_json_values(self):
        box = fixture(self)
        res = box.apply("--fix", "main-model,autocompact", "--main-model", "opus")
        self.assertIn("model: (absent) -> opus", res.out)
        self.assertIn("env.CLAUDE_CODE_AUTO_COMPACT_WINDOW: (absent) -> 300000", res.out)

    @covers("BR-APPLY-10")
    def test_nothing_to_change_exits_0(self):
        box = fixture(self)
        res = box.apply("--fix", "cache")
        self.assertEqual(res.code, 0)
        self.assertIn("0 change(s)", res.out)


class ApplyCacheTest(unittest.TestCase):
    @covers("BR-APPLY-3", "BR-APPLY-9", "BR-APPLY-10", "BR-APPLY-11", "INV-7", "INV-8")
    def test_apply_backup_record_idempotence(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1", "KEEP": "x"}, theme="dark")
        original = read_bytes(box.settings_path)
        res = box.apply("--apply", "--fix", "cache")
        self.assertEqual(res.code, 0, res.out + res.err)
        data = jload(box.settings_path)
        self.assertNotIn("DISABLE_PROMPT_CACHING", data["env"])
        self.assertEqual((data["theme"], data["env"]["KEEP"]), ("dark", "x"))
        self.assertEqual(list(data), ["theme", "env"])  # order of the other keys is kept
        self.assertEqual(len(backups(box)), 1)
        self.assertEqual(read_bytes(backups(box)[0]), original)
        self.assertRegex(os.path.basename(backups(box)[0]), r"^settings\.json\.\d{8}T\d{6}Z\.bak$")
        self.assertEqual(entries(box), 1)
        after = read_bytes(box.settings_path)
        res = box.apply("--apply", "--fix", "cache")
        self.assertEqual(res.code, 0)
        self.assertIn("0 change(s)", res.out)
        self.assertEqual((read_bytes(box.settings_path), len(backups(box)), entries(box)), (after, 1, 1))

    @covers("BR-APPLY-3")
    def test_the_cache_fix_removes_all_five_variables_only(self):
        names = ["DISABLE_PROMPT_CACHING"] + [f"DISABLE_PROMPT_CACHING_{t}" for t in ("OPUS", "SONNET", "HAIKU", "FABLE")]
        box = fixture(self, dict({n: "1" for n in names}, KEEP="x"))
        self.assertEqual(box.apply("--apply", "--fix", "cache").code, 0)
        env = jload(box.settings_path)["env"]
        self.assertEqual(env, {"CLAUDE_CODE_USE_BEDROCK": "1", "KEEP": "x"})

    @covers("BR-APPLY-2")
    def test_fix_runs_only_the_named_fixes(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        box.apply("--apply", "--fix", "cache")
        data = jload(box.settings_path)
        self.assertNotIn("effortLevel", data)
        self.assertNotIn("statusLine", data)
        self.assertNotIn("CLAUDE_CODE_SUBAGENT_MODEL", data["env"])

    @covers("BR-APPLY-2", "BR-APPLY-16")
    def test_apply_without_fix_is_the_baseline_with_the_bedrock_compact_target(self):
        env = {"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_SUBAGENT_MODEL": "opus", "ANTHROPIC_DEFAULT_HAIKU_MODEL": HAIKU45}
        box = fixture(self, env, model="fable")
        res = box.apply("--apply", "--no-claude-mem", "--style", "keep")
        data = jload(box.settings_path)
        self.assertEqual((data["model"], data["env"]["DISABLE_PROMPT_CACHING"], data["env"]["ANTHROPIC_DEFAULT_HAIKU_MODEL"]),
                         ("fable", "1", HAIKU45))
        self.assertEqual(data["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], "300000")
        self.assertEqual(data["env"]["CLAUDE_CODE_SUBAGENT_MODEL"], "sonnet")  # the baseline still writes it
        self.assertEqual(data["effortLevel"], "medium")
        self.assertEqual(box.apply("--apply", "--no-claude-mem", "--style", "keep", "--autocompact", "250000").code, 0)
        self.assertEqual(jload(box.settings_path)["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], "250000")  # explicit wins
        plain = Box(self)
        plain.settings(bedrock=False)
        plain.apply("--apply", "--no-claude-mem", "--style", "keep")
        self.assertEqual(jload(plain.settings_path)["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], "200000")
        self.assertEqual(res.code, 0)

    @covers("BR-APPLY-16", "BR-PRICE-1")
    def test_the_baseline_target_follows_the_price_file(self):
        box = fixture(self)
        data = json.loads(read_bytes(box.prices_path))
        data["routing"]["autocompact_window"] = 250000
        box.set_prices(data)
        box.apply("--apply", "--no-claude-mem", "--style", "keep")
        self.assertEqual(jload(box.settings_path)["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], "250000")


class ArgumentErrorTest(unittest.TestCase):
    @covers("BR-APPLY-4", "BR-APPLY-5", "BR-APPLY-16")
    def test_argument_errors_change_nothing(self):
        for args in (["--apply", "--fix", "foo"], ["--apply", "--fix", "cache,cache"], ["--apply", "--main-model", "opus"],
                     ["--apply", "--fix", "cache", "--revert"], ["--apply", "--revert"],
                     ["--apply", "--fix", "subagent-model", "--subagent-model", ""],
                     ["--apply", "--fix", "subagent-model", "--subagent-model", "mystery"],
                     ["--apply", "--fix", "subagent-model", "--subagent-model", ARN],
                     ["--apply", "--fix", "cache", "--haiku-model", H5], ["--apply", "--fix", "cache", "--autocompact-window", "300000"],
                     ["--apply", "--fix", "cache", "--subagent-model", "sonnet"],
                     ["--apply", "--fix", "main-model"], ["--apply", "--fix", "subagent-model"], ["--apply", "--fix", "haiku-model"],
                     ["--apply", "--fix", ""], ["--apply", "--fix", "autocompact", "--autocompact-window", "99999"],
                     ["--apply", "--fix", "autocompact", "--autocompact-window", "1000001"],
                     ["--apply", "--fix", "autocompact", "--autocompact-window", "abc"]):
            with self.subTest(args=args):
                box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
                before = tree(box.root)
                res = box.apply(*args)
                self.assertEqual(res.code, 2, res.out + res.err)
                self.assertEqual(tree(box.root), before)

    @covers("BR-APPLY-5", "INV-12")
    def test_the_main_model_never_goes_below_the_opus_tier(self):
        table = [("opus", 0, "opus"), ("fable", 0, "fable"), (O5, 0, O5), ("mythos", 0, "mythos"), ("sonnet", 2, "fable"),
                 ("haiku", 2, "fable"), ("opusplan", 2, "fable"), (S5, 2, "fable"), (ARN, 2, "fable"), ("mystery", 2, "fable"),
                 ("", 2, "fable")]
        for target, code, result in table:
            with self.subTest(target=target):
                box = fixture(self, model="fable")
                res = box.apply("--apply", "--fix", "main-model", "--main-model", target)
                self.assertEqual(res.code, code, res.out + res.err)
                self.assertEqual(jload(box.settings_path)["model"], result)

    @covers("BR-APPLY-7")
    def test_a_bedrock_fix_outside_bedrock_is_refused(self):
        box = Box(self)
        box.settings(env={"DISABLE_PROMPT_CACHING": "1"}, bedrock=False)
        before = tree(box.root)
        self.assertEqual(box.apply("--apply", "--fix", "cache").code, 2)
        self.assertEqual(tree(box.root), before)
        self.assertEqual(box.apply("--apply", "--fix", "cache", CLAUDE_CODE_USE_BEDROCK="1").code, 0)  # the process env counts

    @covers("BR-CLI-1", "BR-APPLY-14")
    def test_two_profiles_stay_separate(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        work = os.path.join(box.home, "work")
        box.settings(env={"DISABLE_PROMPT_CACHING": "1"}, cfg=work)
        cfg_bytes = read_bytes(box.settings_path)
        self.assertEqual(box.apply("--config-dir", work, "--apply", "--fix", "cache", cfg_flag=False).code, 0)
        self.assertNotIn("DISABLE_PROMPT_CACHING", jload(os.path.join(work, "settings.json"))["env"])
        self.assertEqual(read_bytes(box.settings_path), cfg_bytes)
        self.assertEqual(os.listdir(box.cfg), ["settings.json"])

    @covers("BR-CLI-2")
    def test_a_bad_config_dir_touches_nothing(self):
        box = fixture(self)
        before = tree(box.root)
        for path in (os.path.join(box.home, "missing"), box.settings_path):
            res = box.apply("--config-dir", path, "--apply", "--fix", "cache", cfg_flag=False)
            self.assertEqual(res.code, 2)
        self.assertEqual(tree(box.root), before)


class FixValuesTest(unittest.TestCase):
    @covers("BR-APPLY-3")
    def test_subagent_and_autocompact_fixes(self):
        box = fixture(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "opus", "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"})
        self.assertEqual(box.apply("--apply", "--fix", "subagent-model,autocompact", "--subagent-model", S5).code, 0)
        env = jload(box.settings_path)["env"]
        self.assertEqual((env["CLAUDE_CODE_SUBAGENT_MODEL"], env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]), (S5, "300000"))

    @covers("BR-APPLY-16", "INV-23")
    def test_the_autocompact_window_flag(self):
        for flag, code, result in ((None, 0, "300000"), ("250000", 0, "250000"), ("100000", 0, "100000"),
                                   ("1000000", 0, "1000000"), ("99999", 2, "400000"), ("1000001", 2, "400000"), ("abc", 2, "400000")):
            with self.subTest(flag=flag):
                box = fixture(self, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"})
                args = ["--apply", "--fix", "autocompact"] + (["--autocompact-window", flag] if flag else [])
                self.assertEqual(box.apply(*args).code, code)
                self.assertEqual(jload(box.settings_path)["env"]["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], result)

    @covers("BR-APPLY-6")
    def test_the_haiku_fix_leaves_the_deprecated_key_alone(self):
        for value, code, written in ((H5, 0, H5), ("haiku", 0, "haiku"), (S5, 2, None), ("mystery", 2, None)):
            with self.subTest(value=value):
                box = fixture(self, {"ANTHROPIC_SMALL_FAST_MODEL": HAIKU45})
                res = box.apply("--apply", "--fix", "haiku-model", "--haiku-model", value)
                self.assertEqual(res.code, code, res.out + res.err)
                env = jload(box.settings_path)["env"]
                self.assertEqual(env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL"), written)
                self.assertEqual(env["ANTHROPIC_SMALL_FAST_MODEL"], HAIKU45)
                self.assertEqual("ANTHROPIC_SMALL_FAST_MODEL" in res.out, code == 0)  # the note

    @covers("BR-APPLY-8")
    def test_a_fix_that_another_source_overrides_is_not_claimed(self):
        cases = [({}, {"DISABLE_PROMPT_CACHING": "1"}, ["--fix", "cache"]),
                 ({"ANTHROPIC_MODEL": "fable"}, {}, ["--fix", "main-model", "--main-model", "opus"]),
                 ({}, {"ANTHROPIC_MODEL": "fable"}, ["--fix", "main-model", "--main-model", "opus"]),
                 ({}, {"CLAUDE_CODE_SUBAGENT_MODEL": "opus"}, ["--fix", "subagent-model", "--subagent-model", "sonnet"]),
                 ({}, {"ANTHROPIC_DEFAULT_HAIKU_MODEL": "x"}, ["--fix", "haiku-model", "--haiku-model", H5]),
                 ({}, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"}, ["--fix", "autocompact"])]
        for settings_env, proc, args in cases:
            with self.subTest(settings_env=settings_env, proc=proc):
                box = fixture(self, settings_env)
                for dry in ([], ["--apply"]):
                    res = box.apply(*dry, *args, **proc)
                    self.assertIn("overridden by", res.out)
                    self.assertIn("has no effect", res.out)
                    self.assertIn("warning: ", res.out)

    @covers("BR-APPLY-8")
    def test_no_warning_when_nothing_overrides(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        self.assertNotIn("overridden", box.apply("--fix", "cache").out)


class SafetyTest(unittest.TestCase):
    @covers("BR-APPLY-13")
    def test_unusable_settings_are_never_overwritten(self):
        for text in ("{not json", "[1]", '{"env": "x"}', ""):
            with self.subTest(text=text):
                box = Box(self)
                write(box.settings_path, text)
                res = box.apply("--apply", "--fix", "cache", CLAUDE_CODE_USE_BEDROCK="1")
                self.assertNotEqual(res.code, 0)
                self.assertEqual(read_bytes(box.settings_path).decode(), text)
                self.assertEqual(backups(box), [])

    @covers("BR-APPLY-9")
    def test_a_symlinked_settings_file_is_refused(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        target = os.path.join(box.home, "elsewhere.json")
        os.rename(box.settings_path, target)
        os.symlink(target, box.settings_path)
        before = read_bytes(target)
        self.assertEqual(box.apply("--apply", "--fix", "cache").code, 2)
        self.assertEqual(read_bytes(target), before)
        self.assertTrue(os.path.islink(box.settings_path))

    @covers("BR-APPLY-14", "BR-LOCAL-4", "INV-6", "INV-13")
    def test_writes_stay_inside_the_config_dir_and_quality_knobs_are_untouched(self):
        env = {"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000", "MAX_THINKING_TOKENS": "0"}
        box = fixture(self, env, alwaysThinkingEnabled=False)
        project = os.path.join(box.root, ".claude", "settings.json")
        aws = os.path.join(box.home, ".aws", "config")
        write(project, "{}\n")
        write(aws, "[default]\n")
        before = tree(box.root)
        self.assertEqual(box.apply("--apply", "--fix", "cache,main-model,subagent-model", "--main-model", "opus",
                                   "--subagent-model", "sonnet").code, 0)
        after = tree(box.root)
        changed = {k for k in set(before) | set(after) if before.get(k) != after.get(k)}
        cfg_rel = os.path.relpath(box.cfg, box.root)
        self.assertTrue(changed)
        for rel in changed:
            self.assertTrue(rel.startswith(cfg_rel + os.sep), rel)
            self.assertRegex(os.path.basename(rel), r"^(settings\.json(\..*\.bak)?|usage-guard-bedrock-revert\.json)$")
        data = jload(box.settings_path)
        self.assertEqual((data["env"]["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], data["env"]["MAX_THINKING_TOKENS"], data["alwaysThinkingEnabled"]),
                         ("8000", "0", False))

    @covers("BR-APPLY-13", "BR-APPLY-15", "INV-9")
    def test_a_crash_after_the_backup_leaves_the_file_and_a_rerun_converges(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        original = read_bytes(box.settings_path)
        res = box.apply("--apply", "--fix", "cache", USAGE_GUARD_TEST_AFTER_BACKUP="exit", USAGE_GUARD_TEST_STAMP="20260101T000000Z")
        self.assertEqual(res.code, 99)
        self.assertEqual(read_bytes(box.settings_path), original)
        self.assertEqual(len(backups(box)), 1)
        self.assertEqual(entries(box), 0)
        self.assertEqual(box.apply("--apply", "--fix", "cache").code, 0)
        self.assertNotIn("DISABLE_PROMPT_CACHING", jload(box.settings_path)["env"])
        self.assertEqual(len(backups(box)), 2)
        for b in backups(box):
            self.assertEqual(read_bytes(b), original)

    @covers("BR-APPLY-13", "BR-APPLY-15", "INV-10")
    def test_a_concurrent_modification_aborts_with_exit_4(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        res = box.apply("--apply", "--fix", "cache", USAGE_GUARD_TEST_AFTER_BACKUP="modify")
        self.assertEqual(res.code, 4, res.out + res.err)
        data = jload(box.settings_path)
        self.assertEqual(data["x-test"], 1)
        self.assertEqual(data["env"]["DISABLE_PROMPT_CACHING"], "1")
        self.assertEqual(len(backups(box)), 1)
        self.assertEqual(entries(box), 0)

    @covers("BR-APPLY-9", "BR-APPLY-15")
    def test_backup_names_never_clash(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"}, model="fable")
        original = read_bytes(box.settings_path)
        stamp = {"USAGE_GUARD_TEST_STAMP": "20260101T000000Z"}
        box.apply("--apply", "--fix", "cache", **stamp)
        box.apply("--apply", "--fix", "main-model", "--main-model", "opus", **stamp)
        names = sorted(os.path.basename(b) for b in backups(box))
        self.assertEqual(names, ["settings.json.20260101T000000Z-1.bak", "settings.json.20260101T000000Z.bak"])
        self.assertEqual(read_bytes(os.path.join(box.cfg, "settings.json.20260101T000000Z.bak")), original)

    @covers("BR-APPLY-13")
    def test_a_backup_that_cannot_be_written_exits_5(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        original = read_bytes(box.settings_path)
        os.chmod(box.cfg, stat.S_IRUSR | stat.S_IXUSR)
        self.addCleanup(os.chmod, box.cfg, 0o700)
        if os.access(box.cfg, os.W_OK):
            self.skipTest("running with privileges that ignore directory modes")
        self.assertEqual(box.apply("--apply", "--fix", "cache").code, 5)
        self.assertEqual(read_bytes(box.settings_path), original)


class RevertTest(unittest.TestCase):
    @covers("BR-APPLY-9", "BR-APPLY-11", "BR-APPLY-12", "INV-11")
    def test_a_missing_file_is_created_and_revert_deletes_it(self):
        box = Box(self)
        res = box.apply("--apply", "--fix", "main-model", "--main-model", "opus", CLAUDE_CODE_USE_BEDROCK="1")
        self.assertEqual(res.code, 0, res.out + res.err)
        self.assertEqual(jload(box.settings_path), {"model": "opus"})
        self.assertEqual(backups(box), [])
        self.assertTrue(jload(os.path.join(box.cfg, RECORD))["entries"][0]["created_file"])
        res = box.apply("--revert")
        self.assertEqual(res.code, 0, res.out + res.err)
        self.assertFalse(os.path.exists(box.settings_path))
        self.assertEqual(backups(box), [])

    @covers("BR-APPLY-11", "BR-APPLY-12", "INV-9", "INV-11")
    def test_revert_undoes_only_the_newest_entry(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"}, model="fable")
        original = jload(box.settings_path)
        box.apply("--apply", "--fix", "cache")
        box.apply("--apply", "--fix", "main-model", "--main-model", "opus")
        self.assertEqual(entries(box), 2)
        self.assertEqual(box.apply("--revert").code, 0)
        data = jload(box.settings_path)
        self.assertEqual(data["model"], "fable")
        self.assertNotIn("DISABLE_PROMPT_CACHING", data["env"])
        self.assertEqual(entries(box), 1)
        self.assertEqual(box.apply("--revert").code, 0)
        self.assertEqual(jload(box.settings_path), original)
        res = box.apply("--revert")
        self.assertEqual(res.code, 0)
        self.assertIn("nothing to revert", res.out)
        self.assertEqual(jload(box.settings_path), original)
        self.assertEqual(len(backups(box)), 2)  # revert writes no backup

    @covers("BR-APPLY-11")
    def test_revert_respects_later_user_edits(self):
        box = fixture(self, model="fable")
        box.apply("--apply", "--fix", "main-model", "--main-model", "opus")
        data = jload(box.settings_path)
        data["model"] = O5
        write(box.settings_path, json.dumps(data))
        res = box.apply("--revert")
        self.assertEqual(res.code, 0)
        self.assertEqual(jload(box.settings_path)["model"], O5)
        self.assertRegex(res.out, r"(?m)^left alone: model\b")
        self.assertEqual(entries(box), 0)

    @covers("BR-APPLY-11")
    def test_a_key_that_did_not_exist_is_removed_again_and_one_already_restored_counts(self):
        box = fixture(self)
        box.apply("--apply", "--fix", "subagent-model", "--subagent-model", "sonnet")
        data = jload(box.settings_path)
        del data["env"]["CLAUDE_CODE_SUBAGENT_MODEL"]  # the user already removed it
        write(box.settings_path, json.dumps(data))
        res = box.apply("--revert")
        self.assertEqual(res.code, 0)
        self.assertNotRegex(res.out, r"(?m)^left alone:")
        self.assertNotIn("CLAUDE_CODE_SUBAGENT_MODEL", jload(box.settings_path).get("env", {}))

    @covers("BR-APPLY-12")
    def test_a_created_file_with_foreign_keys_is_kept(self):
        box = Box(self)
        box.apply("--apply", "--fix", "main-model", "--main-model", "opus", CLAUDE_CODE_USE_BEDROCK="1")
        write(box.settings_path, json.dumps({"model": "opus", "theme": "dark"}))
        self.assertEqual(box.apply("--revert").code, 0)
        self.assertEqual(jload(box.settings_path), {"theme": "dark"})

    @covers("BR-APPLY-12", "BR-APPLY-13", "BR-APPLY-15")
    def test_revert_aborts_on_a_concurrent_edit(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
        box.apply("--apply", "--fix", "cache")
        res = box.apply("--revert", USAGE_GUARD_TEST_AFTER_BACKUP="modify")
        self.assertEqual(res.code, 4, res.out + res.err)
        self.assertEqual(entries(box), 1)
        self.assertEqual(jload(box.settings_path)["x-test"], 1)
        self.assertNotIn("DISABLE_PROMPT_CACHING", jload(box.settings_path)["env"])

    @covers("BR-APPLY-11")
    def test_a_malformed_revert_record_stops_everything(self):
        for text in ("{oops", "[]", '{"entries": 3}', '{"entries": [{"keys": []}]}'):
            with self.subTest(text=text):
                box = fixture(self, {"DISABLE_PROMPT_CACHING": "1"})
                write(os.path.join(box.cfg, RECORD), text)
                before = tree(box.root)
                self.assertEqual(box.apply("--revert").code, 2)
                self.assertEqual(box.apply("--apply", "--fix", "cache").code, 2)
                self.assertEqual(tree(box.root), before)

    @covers("BR-APPLY-12")
    def test_revert_needs_neither_apply_nor_bedrock(self):
        box = Box(self)
        box.settings(bedrock=False)
        res = box.apply("--revert")
        self.assertEqual((res.code, "nothing to revert" in res.out), (0, True))
        self.assertEqual(os.listdir(box.cfg), ["settings.json"])

    @covers("BR-APPLY-11", "INV-15")
    def test_the_record_holds_only_changed_keys(self):
        box = fixture(self, {"DISABLE_PROMPT_CACHING": "1", "AWS_PROFILE": "PROFILE-SENTINEL-1"}, model="fable")
        box.apply("--apply", "--fix", "cache,main-model", "--main-model", "opus")
        text = read_bytes(os.path.join(box.cfg, RECORD)).decode()
        self.assertNotIn("PROFILE-SENTINEL-1", text)
        keys = {k["path"]: k for k in json.loads(text)["entries"][0]["keys"]}
        self.assertEqual(set(keys), {"env.DISABLE_PROMPT_CACHING", "model"})
        self.assertEqual((keys["model"]["before"], keys["model"]["wrote"], keys["model"]["had_before"], keys["model"]["removed"]),
                         ("fable", "opus", True, False))
        self.assertTrue(keys["env.DISABLE_PROMPT_CACHING"]["removed"])


if __name__ == "__main__":
    unittest.main()
