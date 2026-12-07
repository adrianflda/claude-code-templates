"""Slice d: the doctor's Bedrock rows (BR-CACHE-*, BR-MODEL-*, BR-SWAP-*, BR-OUT-1, BR-COMPACT-1, BR-THINK-*,
BR-ROW-*, BR-PRICE-4/5, BR-LOCAL-3)."""
import copy
import os
import unittest

from bedrock_helpers import ARN, HAIKU45, PRICES, PRICES_ALT, Box, covers, defective_prices, write

FABLE_SWAP = dict(requested="claude-fable-5-2")


def bedrock_box(case, env=None, prices=PRICES, **top):
    box = Box(case, prices)
    box.settings(env=env, **top)
    return box


def has_fix_line(text):
    return any(l.strip().startswith("fix:") for l in text.splitlines())


class CacheRowTest(unittest.TestCase):
    @covers("BR-CACHE-1", "BR-CACHE-2", "BR-CACHE-3", "BR-ROW-1")
    def test_caching_disable_variables(self):
        cases = [("DISABLE_PROMPT_CACHING", "1", "WARN"), ("DISABLE_PROMPT_CACHING", "true", "WARN"),
                 ("DISABLE_PROMPT_CACHING", "0", "PASS"), ("DISABLE_PROMPT_CACHING_OPUS", "1", "WARN"),
                 ("DISABLE_PROMPT_CACHING_SONNET", "1", "WARN"), ("DISABLE_PROMPT_CACHING_HAIKU", "1", "WARN"),
                 ("DISABLE_PROMPT_CACHING_FABLE", "1", "WARN"), ("DISABLE_PROMPT_CACHING_OPUS", "0", "PASS")]
        for var, value, status in cases:
            with self.subTest(var=var, value=value):
                res = bedrock_box(self, {var: value}).doctor()
                got, text = res.row("bedrock-cache")
                self.assertEqual(got, status, text)
                self.assertEqual(has_fix_line(text), status == "WARN")
                self.assertEqual("risk:" in text, status == "WARN")

    @covers("BR-CACHE-1")
    def test_the_global_variable_says_all_models_and_names_the_variable(self):
        _, text = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"}).doctor().row("bedrock-cache")
        self.assertIn("DISABLE_PROMPT_CACHING=1 (all models)", text)
        self.assertIn("fix: unset it, or run apply.py --fix cache", text)

    @covers("BR-CACHE-2")
    def test_several_tier_variables_make_one_row_naming_each(self):
        res = bedrock_box(self, {"DISABLE_PROMPT_CACHING_OPUS": "1", "DISABLE_PROMPT_CACHING_HAIKU": "1"}).doctor()
        status, text = res.row("bedrock-cache")
        self.assertEqual(status, "WARN")
        self.assertIn("opus", text)
        self.assertIn("haiku", text)
        self.assertNotIn("sonnet", text)

    @covers("BR-CACHE-2")
    def test_the_global_variable_wins_over_the_tiers(self):
        _, text = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1", "DISABLE_PROMPT_CACHING_OPUS": "1"}).doctor().row("bedrock-cache")
        self.assertIn("all models", text)

    @covers("BR-CACHE-1", "BR-DET-1")
    def test_the_process_env_overrides_settings_env(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"})
        self.assertEqual(box.doctor(DISABLE_PROMPT_CACHING="0").row("bedrock-cache")[0], "PASS")
        self.assertEqual(box.doctor(DISABLE_PROMPT_CACHING="").row("bedrock-cache")[0], "WARN")

    @covers("BR-CACHE-4", "BR-ROW-1", "INV-16")
    def test_global_estimate(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"})
        box.calls(2, "claude-opus-5-5", 10000, out=500)
        _, text = box.doctor("--days", "1").row("bedrock-cache")
        self.assertIn("risk: none - prompt caching only lowers the cost of repeated input", text)
        self.assertIn("saving: $0.0576 over 1 day ($0.0576/day) (assumed hit ratio 0.8)", text)

    @covers("BR-CACHE-4")
    def test_a_tier_estimate_counts_only_that_family_and_cache_creation(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING_OPUS": "1"})
        box.calls(2, "claude-opus-5-5", 10000, out=500)
        box.calls(1, "claude-sonnet-5-5", 10000, out=500)
        self.assertIn("saving: $0.0576 over 1 day", box.doctor("--days", "1").row("bedrock-cache")[1])
        box.calls(1, "claude-opus-5-5", 0, 5000, 0)  # cache_creation counts: 25000 x 0.8 x 3.6 = 0.0720
        self.assertIn("saving: $0.0720 over 1 day", box.doctor("--days", "1").row("bedrock-cache")[1])

    @covers("BR-CACHE-4", "BR-ROW-2")
    def test_no_affected_priced_call_is_zero_and_unpriced_are_counted(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING_HAIKU": "1"})
        box.calls(1, "claude-opus-5-5", 10000)
        self.assertIn("saving: $0.0000 over 1 day", box.doctor("--days", "1").row("bedrock-cache")[1])
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"})
        box.calls(1, "claude-opus-5-5", 10000)
        box.calls(2, "claude-mystery-9", 10000)
        self.assertIn("(2 unpriced call(s) excluded)", box.doctor("--days", "1").row("bedrock-cache")[1])

    @covers("BR-ROW-2")
    def test_an_empty_window_is_not_estimable_and_rows_still_appear(self):
        res = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"}).doctor()
        self.assertIn("saving: not estimable (no calls in the last 7 days)", res.row("bedrock-cache")[1])
        self.assertIn("saving: not estimable (no calls in the last 1 day)", bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"}).doctor("--days", "1").row("bedrock-cache")[1])
        self.assertTrue(res.rows("bedrock-main-model"))


class PriceRowsTest(unittest.TestCase):
    @covers("BR-PRICE-5")
    def test_the_unverified_notice_appears_exactly_once(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"})
        box.calls(2, "claude-opus-5-5", 10000)
        res = box.doctor()
        self.assertEqual(res.out.count("prices unverified (as_of 2026-01-01"), 1, res.out)
        self.assertIn(box.prices_path, res.out)
        data = copy.deepcopy(PRICES)
        for m in data["models"].values():
            m["verified"] = True
        box.set_prices(data)
        self.assertNotIn("prices unverified", box.doctor().out)

    @covers("BR-PRICE-6", "INV-21")
    def test_the_shipped_file_is_used_when_the_env_is_unset(self):
        res = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"}).doctor(USAGE_GUARD_PRICES=None)
        self.assertIn("prices unverified", res.out)
        self.assertIn("bedrock-prices.json", res.out)

    @covers("BR-PRICE-4", "BR-ROW-1")
    def test_an_unusable_price_file(self):
        for kind, reason in (("schema", "schema"), ("routing", "routing"), ("source", "source"), ("input", "input"),
                             ("output", "output"), ("canonical", "canonical"), ("main_fallback family", "main_fallback family"),
                             ("haiku", "haiku")):
            with self.subTest(kind=kind):
                box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"}, prices=defective_prices(kind))
                res = box.doctor()
                status, text = res.row("bedrock-prices")
                self.assertEqual(status, "WARN")
                self.assertIn(box.prices_path, text)
                self.assertIn(reason, text)
                self.assertIn(f"fix: repair or restore the price file {box.prices_path}", text)
                self.assertIn("risk: none - estimates only", text)
                self.assertIn("saving: none claimed", text)
                self.assertIn("saving: not estimable (price file unusable)", res.row("bedrock-cache")[1])
                self.assertNotIn("no calls", res.out)
                self.assertNotIn("prices unverified", res.out)
                self.assertEqual(res.code, 1)

    @covers("BR-PRICE-4")
    def test_not_valid_json_and_a_missing_file(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1"})
        write(box.prices_path, "{broken")
        self.assertIn("not valid JSON", box.doctor().row("bedrock-prices")[1])
        os.remove(box.prices_path)
        self.assertIn("unreadable", box.doctor().row("bedrock-prices")[1])

    @covers("BR-PRICE-4", "BR-MODEL-7")
    def test_a_bad_file_never_yields_a_fix_naming_a_bad_routing_id(self):
        box = bedrock_box(self, model="fable", prices=defective_prices("main_fallback family"))
        box.calls(3, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        res = box.doctor("--days", "30")
        self.assertNotIn("--main-model us.anthropic.claude-sonnet-5-5", res.out)
        status, text = res.row("bedrock-main-model")
        self.assertEqual(status, "WARN")
        self.assertIn("fix: set a main model that the account serves (no routing id available)", text)
        self.assertNotIn("preferred", text)
        for check in ("bedrock-subagent-model", "bedrock-small-model"):
            status, text = res.row(check)
            self.assertEqual(status, "INFO")
            self.assertIn("routing unavailable (price file unusable)", text)
            self.assertFalse(has_fix_line(text))
        self.assertTrue(res.rows("bedrock-autocompact"))  # checks that need neither prices nor routing still run

    @covers("BR-PRICE-1", "BR-PRICE-6", "INV-21")
    def test_every_figure_and_id_comes_from_the_file_in_force(self):
        env = {"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_SUBAGENT_MODEL": "opus", "ANTHROPIC_DEFAULT_HAIKU_MODEL": "us.anthropic.claude-haiku-5-5"}
        box = bedrock_box(self, env, prices=PRICES_ALT, model="fable")
        box.calls(3, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        box.calls(2, "claude-opus-5-5", 10000, out=500)
        box.calls(2, "claude-opus-5-5", 1000, out=500, sub=True)
        res = box.doctor("--days", "1")
        self.assertIn("saving: $0.1584 over 1 day ($0.1584/day)", res.row("bedrock-cache")[1])
        self.assertIn("3 unpriced call(s) excluded", res.row("bedrock-cache")[1])
        status, text = res.row("bedrock-main-model")
        self.assertIn("--main-model eu.anthropic.claude-opus-4-8", text)
        self.assertIn("preferred claude-fable-5-1", text)
        _, text = res.row("bedrock-subagent-model")
        self.assertIn("saving: $0.0490 over 1 day ($0.0490/day)", text)
        self.assertIn("--subagent-model global.anthropic.claude-sonnet-4-6", text)
        status, text = res.row("bedrock-small-model")
        self.assertEqual(status, "WARN")
        self.assertIn(f"--haiku-model {HAIKU45}", text)
        self.assertIn("prices unverified (as_of 2026-02-02, file", res.out)
        self.assertIn(box.prices_path, res.out)


class MainModelRowTest(unittest.TestCase):
    def row(self, case, calls=(), env=None, proc=None, **top):
        box = bedrock_box(case, env, **top)
        for n, model, kw in calls:
            box.calls(n, model, 100, **kw)
        return box.doctor("--days", "30", **(proc or {})).row("bedrock-main-model")

    @covers("BR-MODEL-1", "BR-MODEL-3")
    def test_the_main_model_row_by_setup(self):
        swapped = [(3, "claude-sonnet-5-5", FABLE_SWAP)]
        opus2 = [(2, "claude-opus-5-5", {})]
        cases = [
            ("no model", {}, [], "INFO", "unset", False),
            ("sonnet", {"model": "sonnet"}, [], "INFO", "below Opus-tier: not changed", False),
            ("opusplan", {"model": "opusplan"}, [], "INFO", "family unknown: not classified", False),
            ("opus ok", {"model": "opus"}, opus2, "PASS", "", False),
            ("opus[1m]", {"model": "opus[1m]"}, [(2, "claude-opus-4-8", {"requested": "claude-opus-4-8[1m]"})], "PASS", "", False),
            ("fable no calls", {"model": "fable"}, [], "INFO", "availability not verified", False),
            ("fable swapped", {"model": "fable"}, swapped, "WARN", "3 of 3 calls", True),
            ("fable id swapped", {"model": "us.anthropic.claude-fable-5-2"}, swapped, "WARN", "3 of 3 calls", True),
            ("arn", {"model": ARN}, [], "INFO", "family unknown: not classified", False),
        ]
        for name, top, calls, status, text, fix in cases:
            with self.subTest(name):
                got, body = self.row(self, calls, **top)
                self.assertEqual(got, status, body)
                self.assertIn(text, body)
                self.assertEqual(has_fix_line(body), fix, body)

    @covers("BR-MODEL-1")
    def test_the_env_main_model_wins_over_the_setting(self):
        status, body = self.row(self, [(2, "claude-opus-5-5", {})], env={"ANTHROPIC_MODEL": "opus"}, model="fable")
        self.assertEqual(status, "PASS", body)
        status, body = self.row(self, [(2, "claude-opus-5-5", {})], proc={"ANTHROPIC_MODEL": "opus"}, model="fable")
        self.assertEqual(status, "PASS", body)

    @covers("BR-MODEL-1", "BR-MODEL-2")
    def test_several_swapped_pairs_make_one_row_with_the_most_frequent_pair(self):
        calls = [(2, "claude-sonnet-5-5", FABLE_SWAP), (1, "claude-haiku-5-5", FABLE_SWAP), (1, "claude-fable-5-2", {})]
        box = bedrock_box(self, model="fable")
        for n, model, kw in calls:
            box.calls(n, model, 100, **kw)
        res = box.doctor("--days", "30")
        self.assertEqual(len(res.rows("bedrock-main-model")), 1)
        text = res.row("bedrock-main-model")[1]
        self.assertEqual(res.row("bedrock-main-model")[0], "WARN")
        self.assertIn("served claude-sonnet-5-5 (2 of 4 calls", text)
        self.assertIn("+ 1 more swapped call(s)", text)

    @covers("BR-MODEL-2", "BR-MODEL-7")
    def test_swap_row_content_and_the_fix(self):
        status, text = self.row(self, [(3, "claude-sonnet-5-5", FABLE_SWAP)], model="fable")
        self.assertIn("requested claude-fable-5-2, served claude-sonnet-5-5 (3 of 3 calls, preferred claude-fable-5-2)", text)
        self.assertIn("risk: none - the requested model is not what answers", text)
        self.assertIn("saving: none claimed", text)
        self.assertIn("fix: --fix main-model --main-model us.anthropic.claude-opus-5-5", text)

    @covers("BR-MODEL-2")
    def test_the_fallback_is_not_offered_when_it_is_the_swapped_model(self):
        res = bedrock_box(self, model="opus")
        res.calls(2, "claude-sonnet-5-5", 100, requested="claude-opus-5-5")
        out = res.doctor("--days", "30")
        status, text = out.row("bedrock-main-model")
        self.assertEqual(status, "WARN")
        self.assertIn("none: the account does not serve claude-opus-5-5 either", text)
        self.assertNotIn("--main-model us.anthropic.claude-opus-5-5", out.out)

    @covers("BR-SWAP-1", "BR-SWAP-2", "INV-18")
    def test_calls_that_are_not_swaps(self):
        cases = [("us.anthropic.claude-opus-5-5", "claude-opus-5-5", False), ("claude-opus-5-5", "claude-sonnet-5-5", True),
                 ("claude-opus-5-5", "<synthetic>", False), (None, "claude-sonnet-5-5", False)]
        for req, served, sub in cases:
            with self.subTest(req=req, served=served, sub=sub):
                box = bedrock_box(self, model="opus")
                box.calls(1, served, 100, requested=req, sub=sub)
                out = box.doctor("--days", "30").out
                self.assertNotIn("WARN bedrock-main-model", out)

    @covers("BR-MODEL-1")
    def test_occasional_swaps_are_info_without_a_fix(self):
        box = bedrock_box(self, model="fable")
        box.calls(1, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        box.calls(9, "claude-fable-5-2", 100)
        status, text = box.doctor("--days", "30").row("bedrock-main-model")
        self.assertEqual(status, "INFO")
        self.assertIn("occasional swaps: 1 of 10 calls", text)
        self.assertFalse(has_fix_line(text))

    @covers("BR-MODEL-1")
    def test_exactly_half_swapped_is_a_warning(self):
        box = bedrock_box(self, model="fable")
        box.calls(1, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        box.calls(1, "claude-fable-5-2", 100)
        self.assertEqual(box.doctor("--days", "30").row("bedrock-main-model")[0], "WARN")

    @covers("BR-MODEL-7")
    def test_no_row_recommends_a_model_below_the_opus_tier(self):
        box = bedrock_box(self, {"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_SUBAGENT_MODEL": "opus"}, model="fable")
        box.calls(3, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        out = box.doctor("--days", "30").out
        for line in out.splitlines():
            if "--main-model" in line:
                self.assertNotIn("sonnet", line)
                self.assertNotIn("haiku", line)
        self.assertNotIn("move away", out.lower())


class SubagentRowTest(unittest.TestCase):
    def doctor(self, value, **kw):
        env = {"CLAUDE_CODE_SUBAGENT_MODEL": value} if value else {}
        box = bedrock_box(self, env)
        box.calls(2, "claude-opus-5-5", 1000, out=500, sub=True)
        return box.doctor("--days", "1", **kw)

    @covers("BR-MODEL-4")
    def test_the_subagent_row_by_value(self):
        table = [("", "INFO", "unset"), ("opus", "WARN", "risk: low"), ("fable", "WARN", "risk: low"),
                 ("mythos", "WARN", "risk: low"), ("sonnet", "PASS", ""), ("us.anthropic.claude-sonnet-5", "PASS", ""),
                 ("haiku", "INFO", "cheaper tier"), (ARN, "INFO", "family unknown: not classified"),
                 ("opus[1m]", "WARN", "risk: low")]
        for value, status, text in table:
            with self.subTest(value=value):
                got, body = self.doctor(value).row("bedrock-subagent-model")
                self.assertEqual(got, status, body)
                self.assertIn(text, body)
                self.assertEqual(has_fix_line(body), status == "WARN")

    @covers("BR-MODEL-4", "INV-16")
    def test_the_subagent_saving_and_fix(self):
        _, text = self.doctor("opus").row("bedrock-subagent-model")
        self.assertIn("risk: low - subagents answer with a smaller model", text)
        self.assertIn("saving: $0.0140 over 1 day ($0.0140/day)", text)
        self.assertIn("--fix subagent-model --subagent-model us.anthropic.claude-sonnet-5-5", text)

    @covers("BR-MODEL-4")
    def test_only_subagent_kind_opus_tier_calls_with_prices_count(self):
        box = bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "opus"})
        box.calls(2, "claude-opus-5-5", 1000, out=500, sub=True)
        box.calls(5, "claude-opus-5-5", 1000, out=500)  # main-kind: not counted
        box.calls(1, "claude-sonnet-5-5", 1000, out=500, sub=True)  # not Opus tier
        box.calls(3, "claude-opus-9-9", 1000, out=500, sub=True)  # unpriced
        _, text = box.doctor("--days", "1").row("bedrock-subagent-model")
        self.assertIn("saving: $0.0140 over 1 day", text)
        self.assertIn("(3 unpriced call(s) excluded)", text)

    @covers("BR-ROW-2")
    def test_no_calls_is_not_estimable(self):
        _, text = bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "opus"}).doctor("--days", "1").row("bedrock-subagent-model")
        self.assertIn("saving: not estimable (no calls in the last 1 day)", text)


class HaikuRowTest(unittest.TestCase):
    @covers("BR-MODEL-5", "BR-ROW-1")
    def test_the_haiku_slot_by_variables(self):
        h5, h45 = "us.anthropic.claude-haiku-5-5", HAIKU45
        table = [
            ({}, "INFO", "unset"),
            ({"ANTHROPIC_DEFAULT_HAIKU_MODEL": h5}, "PASS", ""),
            ({"ANTHROPIC_DEFAULT_HAIKU_MODEL": "claude-haiku-5-5"}, "PASS", ""),
            ({"ANTHROPIC_DEFAULT_HAIKU_MODEL": h45}, "WARN", "risk: low"),
            ({"ANTHROPIC_SMALL_FAST_MODEL": h5}, "WARN", "deprecated"),
            ({"ANTHROPIC_SMALL_FAST_MODEL": h45}, "WARN", "deprecated"),
            ({"ANTHROPIC_DEFAULT_HAIKU_MODEL": h5, "ANTHROPIC_SMALL_FAST_MODEL": "claude-haiku-4-5"}, "PASS",
             "ANTHROPIC_SMALL_FAST_MODEL is deprecated"),
            ({"ANTHROPIC_DEFAULT_HAIKU_MODEL": "us.anthropic.claude-sonnet-5-5"}, "INFO", "not a Haiku id"),
            ({"ANTHROPIC_SMALL_FAST_MODEL": "us.anthropic.claude-sonnet-5-5"}, "INFO", "not a Haiku id"),
        ]
        for env, status, text in table:
            with self.subTest(env=env):
                got, body = bedrock_box(self, env).doctor().row("bedrock-small-model")
                self.assertEqual(got, status, body)
                self.assertIn(text, body)
                self.assertEqual(has_fix_line(body), status == "WARN")

    @covers("BR-MODEL-5")
    def test_the_warn_content(self):
        _, text = bedrock_box(self, {"ANTHROPIC_DEFAULT_HAIKU_MODEL": HAIKU45}).doctor().row("bedrock-small-model")
        self.assertIn("risk: low - another Haiku generation may behave differently", text)
        self.assertIn("saving: none claimed", text)
        self.assertIn("--fix haiku-model --haiku-model us.anthropic.claude-haiku-5-5", text)
        _, text = bedrock_box(self, {"ANTHROPIC_SMALL_FAST_MODEL": HAIKU45}).doctor().row("bedrock-small-model")
        self.assertIn("risk: low - same slot, newer key", text)


class AliasAndKnobRowsTest(unittest.TestCase):
    @covers("BR-MODEL-6")
    def test_an_alias_without_a_pinned_id(self):
        res = bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "sonnet"}).doctor()
        status, text = res.row("bedrock-alias")
        self.assertEqual(status, "INFO")
        self.assertIn("sonnet", text)
        self.assertIn("does not check", text)
        self.assertFalse(has_fix_line(text))
        pinned = bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL": "us.anthropic.claude-sonnet-5-5"})
        self.assertEqual(pinned.doctor().rows("bedrock-alias"), [])

    @covers("BR-MODEL-6")
    def test_one_row_names_every_alias_and_mythos_is_not_covered(self):
        box = bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "haiku[1m]"}, model="fable")
        status, text = box.doctor().row("bedrock-alias")
        self.assertIn("haiku", text)
        self.assertIn("fable", text)
        box = bedrock_box(self, {}, model="mythos")
        self.assertEqual(box.doctor().rows("bedrock-alias"), [])
        self.assertEqual(bedrock_box(self, {"CLAUDE_CODE_SUBAGENT_MODEL": "us.anthropic.claude-sonnet-5-5"}).doctor().rows("bedrock-alias"), [])

    @covers("BR-OUT-1", "BR-THINK-1", "BR-THINK-2")
    def test_quality_sensitive_knobs_are_reported_never_fixed(self):
        table = [({"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000"}, {}, "bedrock-output-cap", 1),
                 ({"MAX_THINKING_TOKENS": "0"}, {}, "bedrock-thinking", 1),
                 ({}, {"alwaysThinkingEnabled": False}, "bedrock-thinking", 1),
                 ({"MAX_THINKING_TOKENS": "8000"}, {}, "bedrock-thinking", 1),
                 ({"MAX_THINKING_TOKENS": "8000"}, {"alwaysThinkingEnabled": False}, "bedrock-thinking", 2)]
        for env, top, check, rows in table:
            with self.subTest(env=env, top=top):
                res = bedrock_box(self, env, **top).doctor()
                found = res.rows(check)
                self.assertEqual(len(found), rows, res.out)
                for status, text in found:
                    self.assertEqual(status, "INFO")
                    self.assertFalse(has_fix_line(text))
        self.assertEqual(bedrock_box(self, {"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000"}).doctor().row("bedrock-output-cap")[1].count("8000"), 1)
        self.assertIn("a lower cap can truncate answers; usage-guard does not change it",
                      bedrock_box(self, {"CLAUDE_CODE_MAX_OUTPUT_TOKENS": "8000"}).doctor().row("bedrock-output-cap")[1])
        self.assertIn("thinking is off: cheaper, lower quality, not touched",
                      bedrock_box(self, {"MAX_THINKING_TOKENS": "0"}).doctor().row("bedrock-thinking")[1])
        self.assertIn("adaptive-reasoning models ignore nonzero budgets",
                      bedrock_box(self, {"MAX_THINKING_TOKENS": "8000"}).doctor().row("bedrock-thinking")[1])
        quiet = bedrock_box(self, {}).doctor()
        self.assertEqual(quiet.rows("bedrock-output-cap") + quiet.rows("bedrock-thinking"), [])

    @covers("BR-COMPACT-1", "INV-23")
    def test_the_autocompact_row(self):
        table = [(None, "WARN"), ("300000", "PASS"), ("300k", "PASS"), ("200000", "PASS"), ("400000", "WARN"),
                 ("1M", "WARN"), ("50000", "WARN"), ("abc", "WARN"), ("100000", "PASS"), ("100k", "PASS")]
        for value, status in table:
            with self.subTest(value=value):
                res = bedrock_box(self, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": value} if value else {}).doctor(CLAUDE_CODE_AUTO_COMPACT_WINDOW=None)
                self.assertEqual(res.row("bedrock-autocompact")[0], status, res.out)
                self.assertEqual(res.rows("autocompact"), [])

    @covers("BR-COMPACT-1")
    def test_the_autocompact_warn_content_and_the_target_from_the_file(self):
        res = bedrock_box(self, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"}).doctor()
        _, text = res.row("bedrock-autocompact")
        self.assertIn("--fix autocompact --autocompact-window 300000", text)
        self.assertIn("risk: low - earlier compaction loses detail from long sessions", text)
        self.assertIn("saving: none claimed", text)
        self.assertNotIn("200000", res.out)
        data = copy.deepcopy(PRICES)
        data["routing"]["autocompact_window"] = 250000
        res = bedrock_box(self, {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "280000"}, prices=data).doctor()
        _, text = res.row("bedrock-autocompact")
        self.assertEqual(res.row("bedrock-autocompact")[0], "WARN")
        self.assertIn("--autocompact-window 250000", text)

    @covers("BR-COMPACT-1", "BR-DET-2")
    def test_outside_bedrock_the_existing_autocompact_row_is_unchanged(self):
        box = Box(self)
        box.settings(env={"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "400000"}, bedrock=False)
        res = box.doctor(CLAUDE_CODE_AUTO_COMPACT_WINDOW=None)
        self.assertEqual(res.row("autocompact")[0], "WARN")
        self.assertEqual([c for c in res.checks() if c.startswith("bedrock")], [])


class TranscriptRowTest(unittest.TestCase):
    @covers("BR-ROW-3", "BR-SWAP-4")
    def test_malformed_and_synthetic_lines_are_counted(self):
        box = bedrock_box(self)
        box.calls(2, "claude-opus-5-5", 100)
        box.raw('{"truncated')
        box.calls(2, "<synthetic>", 0)
        status, text = box.doctor().row("bedrock-transcripts")
        self.assertEqual(status, "INFO")
        self.assertIn("skipped 1 malformed line(s)", text)
        self.assertIn("excluded 2 synthetic line(s)", text)
        self.assertFalse(has_fix_line(text))
        box = bedrock_box(self)
        box.calls(1, "claude-opus-5-5", 100)
        box.raw('{"truncated')
        _, text = box.doctor().row("bedrock-transcripts")
        self.assertNotIn("synthetic", text)
        self.assertEqual(bedrock_box(self).doctor().rows("bedrock-transcripts"), [])

    @covers("BR-LOCAL-3", "INV-15")
    def test_identifiers_and_secrets_are_never_printed(self):
        env = {"AWS_BEARER_TOKEN_BEDROCK": "SECRET-SENTINEL-1", "ANTHROPIC_BEDROCK_BASE_URL": "https://gateway-sentinel.example/x",
               "AWS_PROFILE": "PROFILE-SENTINEL-1", "AWS_REGION": "REGION-SENTINEL-1", "CLAUDE_CODE_OTHER_KNOB": "OTHER-SENTINEL-1",
               "DISABLE_PROMPT_CACHING": "1"}
        box = bedrock_box(self, env, model="fable")
        box.calls(2, "claude-sonnet-5-5", 100, **FABLE_SWAP)
        out = box.doctor("--days", "30", AWS_PROFILE="PROFILE-SENTINEL-1").out
        for sentinel in ("SECRET-SENTINEL-1", "gateway-sentinel", "PROFILE-SENTINEL-1", "REGION-SENTINEL-1", "OTHER-SENTINEL-1"):
            self.assertNotIn(sentinel, out)

    @covers("BR-DET-4")
    def test_the_exit_code_counts_the_new_rows(self):
        quiet = {"CLAUDE_CODE_SUBAGENT_MODEL": "sonnet", "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "300000",
                 "ANTHROPIC_DEFAULT_SONNET_MODEL": "us.anthropic.claude-sonnet-5-5", "ANTHROPIC_DEFAULT_HAIKU_MODEL": "us.anthropic.claude-haiku-5-5"}
        res = bedrock_box(self, quiet, effortLevel="medium").doctor()
        self.assertEqual(res.code, 0, res.out)
        legacy = {k: v for k, v in quiet.items() if k != "ANTHROPIC_DEFAULT_HAIKU_MODEL"}
        legacy["ANTHROPIC_SMALL_FAST_MODEL"] = HAIKU45
        self.assertEqual(bedrock_box(self, legacy, effortLevel="medium").doctor().code, 1)


if __name__ == "__main__":
    unittest.main()
