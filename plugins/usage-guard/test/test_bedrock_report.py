"""Slice c: the report's Bedrock section (BR-REP-*, BR-SWAP-3/4, BR-CLI-3, BR-PRICE-5/6, INV-16/17/19)."""
import hashlib
import os
import unittest

from bedrock_helpers import PRICES_ALT, Box, covers, write

BEFORE = "2026-11-03T12:00:00.000Z"
AFTER = "2026-11-17T12:00:00.000Z"
WINDOWS = ["--before", "2026-11-01..2026-11-08", "--after", "2026-11-15..2026-11-22"]


def line_with(out, *words):
    """First line of the Bedrock section (the old tables are not searched) holding every word."""
    out = out[out.index("== bedrock =="):] if "== bedrock ==" in out else out
    hits = [l for l in out.splitlines() if all(w in l for w in words)]
    assert hits, f"no line with {words} in:\n{out}"
    return hits[0]


class CanonicalAndPriceTest(unittest.TestCase):
    @covers("BR-PRICE-3", "BR-REP-2")
    def test_every_raw_shape_is_keyed_by_its_canonical_id(self):
        table = {"claude-opus-5-5": "claude-opus-5-5", "us.anthropic.claude-opus-5-5": "claude-opus-5-5",
                 "US.Anthropic.Claude-Opus-5-5": "claude-opus-5-5", "global.anthropic.claude-sonnet-5-5": "claude-sonnet-5-5",
                 "anthropic.claude-sonnet-5-5-v1:0": "claude-sonnet-5-5", "eu.anthropic.claude-sonnet-5": "claude-sonnet-5",
                 "us.anthropic.claude-haiku-4-5-20251001-v1:0": "claude-haiku-4-5", "claude-opus-4-8[1m]": "claude-opus-4-8",
                 "us.anthropic.claude-3-5-haiku-20241022-v1:0": "claude-3-5-haiku"}
        for raw, canon in table.items():
            with self.subTest(raw=raw):
                box = Box(self)
                box.calls(1, raw, 1000, out=500)
                res = box.report("--bedrock")
                self.assertEqual(res.code, 0, res.err)
                self.assertRegex(res.out, rf"(?m)^{canon}\s")

    @covers("BR-PRICE-3", "INV-16")
    def test_exact_key_match_no_prefix_pricing(self):
        box = Box(self)
        box.calls(1, "claude-sonnet-5-5", 1000, out=500)
        box.calls(1, "claude-sonnet-5", 1000, out=500)
        out = box.report("--bedrock").out
        self.assertIn("$0.0070", line_with(out, "claude-sonnet-5-5", "$"))
        self.assertIn("$0.0105", line_with(out, "claude-sonnet-5 ", "$"))

    @covers("BR-REP-3", "INV-17")
    def test_an_unknown_model_is_unpriced_not_free_and_synthetic_is_not_a_call(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 1000, out=500)
        base = box.report("--bedrock").out
        box.calls(3, "claude-mystery-9", 1000, out=500)
        box.calls(2, "<synthetic>", 0, out=0)
        out = box.report("--bedrock").out
        self.assertRegex(line_with(out, "claude-mystery-9", "3 call(s)"), "claude-mystery-9")
        self.assertIn("excluded 3 unpriced call(s)", out)
        self.assertIn("excluded 2 synthetic line(s)", out)  # BR-SWAP-4
        self.assertEqual(line_with(out, "cost (priced)"), line_with(base, "cost (priced)"))
        self.assertIn("$0.0140", line_with(out, "cost (priced)"))
        self.assertRegex(line_with(out, "calls "), r"\b4\b")

    @covers("BR-REP-3")
    def test_a_call_with_an_empty_model_is_listed_as_none(self):
        box = Box(self)
        box.calls(1, "", 1000, out=500, requested=None)
        self.assertIn("<none>", box.report("--bedrock").out)

    @covers("BR-PRICE-5", "BR-PRICE-6", "INV-21")
    def test_the_price_notice_names_the_file_in_force_once(self):
        box = Box(self)
        out = box.report("--bedrock").out
        self.assertEqual(out.count("prices unverified (as_of 2026-01-01"), 1)
        self.assertIn(box.prices_path, out)
        box.set_prices(PRICES_ALT)
        box.calls(2, "claude-opus-5-5", 10000, out=500)
        out = box.report("--bedrock").out
        self.assertIn("prices unverified (as_of 2026-02-02", out)
        self.assertIn("$0.2500", line_with(out, "claude-opus-5-5", "$"))  # 2 x (10000 x 10 + 500 x 50) / 1e6
        shipped = box.report("--bedrock", cfg_flag=True, USAGE_GUARD_PRICES="").out
        self.assertIn("prices unverified", shipped)
        self.assertIn("bedrock-prices.json", shipped)

    @covers("BR-PRICE-4")
    def test_an_unusable_price_file_gives_na_for_every_cost(self):
        box = Box(self)
        box.settings()
        work = os.path.join(box.home, "work")
        write(os.path.join(work, "settings.json"), "{}")
        box.calls(2, "claude-opus-5-5", 1000, out=500)
        write(box.prices_path, "{broken")
        res = box.report("--config-dir", work)
        self.assertEqual(res.code, 0)
        self.assertIn("prices: unusable (not valid JSON)", res.out)
        self.assertRegex(res.out, rf"bedrock: (process env|settings\.env) {box.cfg}")
        self.assertIn(f"bedrock: not detected {work}", res.out)
        self.assertIn("n/a", line_with(res.out, "cost (priced)"))
        self.assertNotIn("$", line_with(res.out, "cost (priced)"))
        self.assertNotIn("prices unverified", res.out)


class TimeTest(unittest.TestCase):
    @covers("BR-REP-7")
    def test_only_a_full_instant_with_an_offset_is_a_timestamp(self):
        import bedrock
        for good in ("2026-11-15T21:31:03.730Z", "2026-11-15T21:31:03Z", "2026-11-15T21:31:03+02:00",
                     "2026-11-15T21:31:03.5-0300"):
            self.assertIsNotNone(bedrock.parse_time(good), good)
        for bad in ("2026-11-15", "2026-11-15T21:31:03", "yesterday", "", None, 5, "2026-13-15T00:00:00Z"):
            self.assertIsNone(bedrock.parse_time(bad), repr(bad))
        self.assertEqual(bedrock.parse_time("2026-11-15T23:00:00+02:00"), bedrock.parse_time("2026-11-15T21:00:00Z"))


class SectionGatingTest(unittest.TestCase):
    @covers("BR-REP-1", "BR-DET-2", "BR-DET-3")
    def test_the_section_shows_for_a_bedrock_dir_or_the_flag_only(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 100)
        box.settings(bedrock=False)
        self.assertNotIn("bedrock", box.report().out.lower())
        out = box.report("--bedrock").out
        self.assertIn(f"bedrock: not detected {box.cfg}", out)
        box.settings()
        out = box.report().out
        self.assertIn(f"bedrock: settings.env {box.cfg}", out)
        self.assertIn("cost (priced)", out)
        out = box.report(CLAUDE_CODE_USE_BEDROCK="1").out
        self.assertIn(f"bedrock: process env {box.cfg}", out)

    @covers("BR-DET-2", "BR-DET-4")
    def test_without_bedrock_the_output_equals_the_old_report(self):
        box = Box(self)
        box.settings(env={"DISABLE_PROMPT_CACHING": "1", "MAX_THINKING_TOKENS": "0"}, bedrock=False)
        box.calls(2, "claude-opus-5-5", 1000)
        new = box.report("--days", "30").out
        old = box.report("--days", "30", cfg_flag=False, CLAUDE_CONFIG_DIR=box.cfg).out
        self.assertEqual(new, old)
        self.assertNotIn("bedrock", new)

    @covers("BR-DET-5")
    def test_unreadable_settings_are_named(self):
        box = Box(self)
        write(box.settings_path, "{nope")
        self.assertIn(f"settings unreadable: {box.settings_path}", box.report("--bedrock").out)

    @covers("BR-REP-1")
    def test_the_section_shows_even_when_the_old_tables_have_no_data(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 100, ts="2020-01-01T00:00:00Z")
        out = box.report("--bedrock", "--before", "2020-01-01..2020-01-02", "--after", "2020-02-01..2020-02-02").out
        self.assertIn("no assistant messages", out)
        self.assertIn("cost (priced)", out)


class WindowTest(unittest.TestCase):
    def two_windows(self):
        box = Box(self)
        box.calls(4, "claude-opus-5-5", 10000, 0, 0, 500, ts=BEFORE)
        box.calls(4, "claude-opus-5-5", 100, 900, 9000, 500, ts=AFTER, cc5=900)
        return box

    @covers("BR-REP-1", "BR-REP-2", "BR-REP-4", "INV-16")
    def test_hit_ratio_cost_and_deltas(self):
        out = self.two_windows().report("--bedrock", *WINDOWS).out
        header = line_with(out, "before", "after", "delta")
        self.assertLess(header.index("before"), header.index("after"))
        ratio = line_with(out, "hit ratio")
        self.assertRegex(ratio, r"0\.0%.*90\.0%.*\+90\.0 pp")
        self.assertRegex(line_with(out, "claude-opus-5-5", "$0.2000"), r"\$0\.2000.*\$0\.0740")
        self.assertRegex(line_with(out, "cost (priced)"), r"\$0\.2000.*\$0\.0740.*-\$0\.1260")
        self.assertRegex(line_with(out, "per priced call"), r"\$0\.0500.*\$0\.0185.*-\$0\.0315")

    @covers("BR-REP-1")
    def test_cache_writes_are_shown_apart_and_priced_apart(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 0, 1000, 0, 0, cc5=600, cc1=400)
        out = box.report("--bedrock").out
        self.assertRegex(line_with(out, "cache_creation 5m"), r"\b600\b")
        self.assertRegex(line_with(out, "cache_creation 1h"), r"\b400\b")
        self.assertIn("$0.0062", line_with(out, "claude-opus-5-5", "$"))
        self.assertRegex(line_with(out, "window"), r"window")  # single window column header

    @covers("BR-REP-1")
    def test_cache_creation_without_a_split_counts_as_5m(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 0, 1000, 0, 0)
        self.assertIn("$0.0050", line_with(box.report("--bedrock").out, "claude-opus-5-5", "$"))

    @covers("BR-REP-1", "BR-REP-5")
    def test_an_empty_window_is_no_data_with_na_deltas(self):
        box = Box(self)
        box.calls(4, "claude-opus-5-5", 10000, 0, 0, 500, ts=BEFORE)
        out = box.report("--bedrock", *WINDOWS).out
        self.assertRegex(line_with(out, "no data"), r"4\s+no data")
        self.assertRegex(line_with(out, "hit ratio"), r"0\.0%.*n/a.*n/a")
        self.assertRegex(line_with(out, "cost (priced)"), r"\$0\.2000.*no data.*n/a")
        self.assertRegex(line_with(out, "per priced call"), r"n/a\s*$")

    @covers("BR-REP-6")
    def test_bad_windows_exit_2_and_print_nothing(self):
        box = Box(self)
        for flags in (["--before", "2026-11-01..2026-11-08"], ["--after", "2026-11-15..2026-11-22"],
                      ["--before", "2026-11-08..2026-11-01", "--after", "2026-11-15..2026-11-22"],
                      ["--before", "2026-11-01", "--after", "2026-11-15..2026-11-22"],
                      ["--before", "2026-11-01..2026-11-01", "--after", "2026-11-15..2026-11-22"],
                      ["--before", "2026-13-01..2026-13-02", "--after", "2026-11-15..2026-11-22"]):
            with self.subTest(flags=flags):
                res = box.report("--bedrock", *flags)
                self.assertEqual(res.code, 2)
                self.assertEqual(res.out, "")

    @covers("BR-REP-1")
    def test_window_edges_start_inclusive_end_exclusive(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 100, ts="2026-11-01T00:00:00Z")
        box.calls(1, "claude-opus-5-5", 100, ts="2026-11-08T00:00:00Z")
        box.calls(1, "claude-opus-5-5", 100, ts="2026-11-07T23:59:59Z")
        out = box.report("--bedrock", *WINDOWS).out
        self.assertRegex(line_with(out, "calls "), r"\b2\b")

    @covers("BR-REP-1")
    def test_default_window_is_days_before_the_frozen_clock(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 100, ts="2026-11-30T12:00:00Z")
        box.calls(1, "claude-opus-5-5", 100, ts="2026-11-20T12:00:00Z")
        self.assertRegex(line_with(box.report("--bedrock", "--days", "2").out, "calls "), r"\b1\b")
        self.assertRegex(line_with(box.report("--bedrock", "--days", "30").out, "calls "), r"\b2\b")

    @covers("INV-19")
    def test_a_rerun_with_the_clock_frozen_is_identical(self):
        box = self.two_windows()
        self.assertEqual(box.report("--bedrock", *WINDOWS).out, box.report("--bedrock", *WINDOWS).out)


class CallsTest(unittest.TestCase):
    @covers("BR-CLI-3")
    def test_two_config_dirs_count_one_request_once_and_bedrock_in_any(self):
        box = Box(self)
        work = os.path.join(box.home, "work")
        write(os.path.join(work, "settings.json"), "{}")
        box.settings(bedrock=False)
        box.calls(1, "claude-opus-5-5", 1000, rid="req-1")
        box.calls(1, "claude-opus-5-5", 1000, rid="req-1", cfg=work)
        box.calls(1, "claude-sonnet-5-5", 1000, rid="req-2", cfg=work)
        box.settings(cfg=work)
        out = box.report("--config-dir", work).out
        self.assertRegex(line_with(out, "calls "), r"\b2\b")
        self.assertIn(f"bedrock: settings.env {work}", out)
        self.assertIn(f"bedrock: not detected {box.cfg}", out)

    @covers("BR-REP-1")
    def test_duplicate_request_lines_keep_the_one_with_the_most_output(self):
        box = Box(self)
        box.raw(box.line("claude-opus-5-5", 1000, out=100, rid="r1"))
        box.raw(box.line("claude-opus-5-5", 1000, out=500, rid="r1"))
        box.raw(box.line("claude-opus-5-5", 1000, out=300, rid="r1"))
        out = box.report("--bedrock").out
        self.assertRegex(line_with(out, "calls "), r"\b1\b")
        self.assertIn("$0.0140", line_with(out, "claude-opus-5-5", "$"))

    @covers("BR-REP-1")
    def test_an_id_less_line_is_its_own_call_and_message_id_is_the_fallback(self):
        box = Box(self)
        box.raw(box.line("claude-opus-5-5", 10, rid=""))
        box.raw(box.line("claude-opus-5-5", 10, rid=""))
        box.raw(box.line("claude-opus-5-5", 10, rid="", mid="m1"))
        box.raw(box.line("claude-opus-5-5", 10, rid="", mid="m1"))
        self.assertRegex(line_with(box.report("--bedrock").out, "calls "), r"\b3\b")

    @covers("BR-REP-7")
    def test_malformed_and_timestamp_less_lines_are_skipped_and_counted(self):
        box = Box(self)
        box.calls(2, "claude-opus-5-5", 1000)
        box.raw('{"type": "assistant", "message": {"mod')
        box.raw(box.line("claude-opus-5-5", 1000, ts=None))
        box.raw(box.line("claude-opus-5-5", 1000, ts="yesterday"))
        box.raw('{"type": "user", "message": {"role": "user"}}')
        out = box.report("--bedrock").out
        self.assertIn("skipped 3 malformed line(s)", out)
        self.assertRegex(line_with(out, "calls "), r"\b2\b")

    @covers("BR-REP-7")
    def test_an_unreadable_transcript_is_skipped_and_named(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 1000)
        bad = os.path.join(box.cfg, "projects", "p", "bad.jsonl")
        os.makedirs(bad)  # a directory named like a transcript cannot be read as one
        os.rmdir(bad)
        write(bad, "x")
        os.chmod(bad, 0)
        self.addCleanup(os.chmod, bad, 0o600)
        if os.access(bad, os.R_OK):
            self.skipTest("running with privileges that ignore file modes")
        res = box.report("--bedrock")
        self.assertEqual(res.code, 0)
        self.assertIn("unreadable: ", res.out)
        self.assertIn("bad.jsonl", res.out)

    @covers("BR-REP-8", "INV-5")
    def test_the_report_does_not_touch_its_inputs(self):
        box = Box(self)
        box.settings()
        box.calls(2, "claude-opus-5-5", 1000)
        paths = [box.settings_path, box.prices_path, os.path.join(box.cfg, "projects", "p", "t.jsonl")]

        def state():
            return [(hashlib.sha256(open(p, "rb").read()).hexdigest(), os.stat(p).st_mtime_ns) for p in paths]
        before = state()
        files = sorted(os.listdir(box.cfg))
        box.report("--bedrock")
        self.assertEqual(state(), before)
        self.assertEqual(sorted(os.listdir(box.cfg)), files)


class SwapTableTest(unittest.TestCase):
    @covers("BR-SWAP-3", "BR-SWAP-1", "INV-18")
    def test_swaps_are_listed_with_their_share_of_comparable_main_calls(self):
        box = Box(self)
        box.calls(3, "claude-sonnet-5-5", 100, requested="claude-fable-5-2")
        box.calls(10, "claude-opus-5-5", 100)
        out = box.report("--bedrock", "--days", "30").out
        self.assertIn("model swaps", out)
        self.assertRegex(line_with(out, "claude-fable-5-2", "claude-sonnet-5-5"), r"claude-fable-5-2\s+claude-sonnet-5-5\s+3\s+23\.1%")

    @covers("BR-SWAP-3")
    def test_no_swaps(self):
        box = Box(self)
        box.calls(2, "claude-opus-5-5", 100)
        self.assertIn("no swaps", box.report("--bedrock").out)

    @covers("BR-SWAP-2", "INV-18")
    def test_what_is_not_a_swap(self):
        box = Box(self)
        box.calls(1, "claude-opus-5-5", 100, requested="us.anthropic.claude-opus-5-5")
        box.calls(1, "claude-sonnet-5-5", 100, requested="claude-opus-5-5", sub=True)
        box.calls(1, "<synthetic>", 100, requested="claude-opus-5-5")
        box.calls(1, "claude-sonnet-5-5", 100, requested=None)
        box.calls(1, "", 100, requested="claude-opus-5-5")
        self.assertIn("no swaps", box.report("--bedrock").out)

    @covers("BR-SWAP-3")
    def test_swaps_are_listed_per_window(self):
        box = Box(self)
        box.calls(2, "claude-sonnet-5-5", 100, requested="claude-fable-5-2", ts=AFTER)
        box.calls(2, "claude-opus-5-5", 100, ts=BEFORE)
        out = box.report("--bedrock", *WINDOWS).out
        after = out[out.index("model swaps"):]
        self.assertIn("no swaps", after.split("after")[0])
        self.assertRegex(after, r"claude-fable-5-2\s+claude-sonnet-5-5\s+2\s+100\.0%")


if __name__ == "__main__":
    unittest.main()
