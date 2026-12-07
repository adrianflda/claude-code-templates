"""Slice b: model ids and the price file (BR-PRICE-1..6, glossary of canonical id and family)."""
import copy
import json
import os
import tempfile
import unittest
from decimal import Decimal

from bedrock_helpers import PLUGIN, PRICES, covers, defective_prices, write

import bedrock


def load(data=None, text=None, env_path=True):
    d = tempfile.mkdtemp()
    path = os.path.join(d, "p.json")
    write(path, text if text is not None else json.dumps(data))
    return bedrock.load_prices({"USAGE_GUARD_PRICES": path} if env_path else {}), path


class CanonicalTest(unittest.TestCase):
    @covers("BR-PRICE-3")
    def test_canonical_ids(self):
        table = {
            "claude-opus-5-5": "claude-opus-5-5", "us.anthropic.claude-opus-5-5": "claude-opus-5-5",
            "US.Anthropic.Claude-Opus-5-5": "claude-opus-5-5", "global.anthropic.claude-sonnet-5-5": "claude-sonnet-5-5",
            "anthropic.claude-sonnet-5-5-v1:0": "claude-sonnet-5-5", "eu.anthropic.claude-sonnet-5": "claude-sonnet-5",
            "us.anthropic.claude-haiku-4-5-20251001-v1:0": "claude-haiku-4-5", "claude-opus-4-8[1m]": "claude-opus-4-8",
            "us.anthropic.claude-3-5-haiku-20241022-v1:0": "claude-3-5-haiku", "us-gov.anthropic.claude-opus-5-5": "claude-opus-5-5",
            "apac.claude-opus-5-5": "claude-opus-5-5", "opus[1m]": "opus", "Fable": "fable",
        }
        for raw, want in table.items():
            self.assertEqual(bedrock.canonical(raw), want, raw)
        for empty in ("", "<synthetic>", None, 7):
            self.assertIsNone(bedrock.canonical(empty), repr(empty))

    @covers("BR-PRICE-3")
    def test_families_and_the_opus_tier(self):
        table = {"claude-opus-5-5": "opus", "us.anthropic.claude-fable-5-2": "fable", "claude-3-5-haiku-20241022": "unknown",
                 "sonnet": "sonnet", "opus[1m]": "opus", "opusplan": "unknown", ARN: "unknown", "": "unknown",
                 "claude-mythos-1": "mythos", "claude-haiku-5-5": "haiku"}
        for raw, want in table.items():
            self.assertEqual(bedrock.family(raw), want, raw)
        for raw, want in {"opus": True, "claude-fable-5-2": True, "mythos": True, "sonnet": False, "haiku": False,
                          "opusplan": False, ARN: False, "mystery": False}.items():
            self.assertEqual(bedrock.is_opus_tier(raw), want, raw)


ARN = "arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/x"


class PriceFileTest(unittest.TestCase):
    @covers("BR-PRICE-1", "BR-PRICE-6")
    def test_the_file_in_force_is_the_one_named_by_the_env(self):
        p, path = load(PRICES)
        self.assertTrue(p.usable, p.reason)
        self.assertEqual(p.path, path)
        self.assertEqual(p.as_of, "2026-01-01")
        self.assertEqual(p.routing["subagent"], "us.anthropic.claude-sonnet-5-5")
        self.assertEqual(p.entry("us.anthropic.claude-opus-5-5")["input"], Decimal(4))
        self.assertEqual(p.entry("claude-opus-5-5")["cache_read"], Decimal("0.4"))

    @covers("BR-PRICE-6", "BR-PRICE-2", "INV-21")
    def test_unset_or_empty_env_reads_the_shipped_file_inside_the_plugin(self):
        for env in ({}, {"USAGE_GUARD_PRICES": ""}):
            p = bedrock.load_prices(env)
            self.assertTrue(p.usable, p.reason)
            self.assertTrue(os.path.realpath(p.path).startswith(os.path.realpath(PLUGIN) + os.sep), p.path)
            with open(p.path, encoding="utf-8") as f:
                raw = json.load(f)
            self.assertTrue(raw["models"])
            self.assertTrue(all(m["verified"] is False for m in raw["models"].values()))
            self.assertTrue(raw["as_of"] and raw["source"])
            self.assertTrue(p.unverified)

    @covers("BR-PRICE-3")
    def test_a_price_is_matched_by_exact_canonical_key_never_by_prefix(self):
        data = copy.deepcopy(PRICES)
        del data["models"]["claude-sonnet-5-5"]
        p, _ = load(data)
        self.assertIsNone(p.entry("claude-sonnet-5-5"))
        self.assertEqual(p.entry("eu.anthropic.claude-sonnet-5")["input"], Decimal(3))
        self.assertIsNone(p.entry("claude-sonnet-5-5-extra"))
        self.assertIsNone(p.entry("<synthetic>"))
        self.assertIsNone(p.entry(None))

    @covers("BR-PRICE-4")
    def test_a_defect_anywhere_makes_the_whole_file_unusable_with_the_first_reason(self):
        for kind, word in (("schema", "schema"), ("routing", "routing"), ("source", "source"), ("input", "input"),
                           ("output", "output"), ("canonical", "canonical"), ("main_fallback family", "main_fallback family"),
                           ("haiku", "haiku")):
            with self.subTest(kind=kind):
                p, _ = load(defective_prices(kind))
                self.assertFalse(p.usable)
                self.assertIn(word, p.reason)
                self.assertIsNone(p.entry("claude-opus-5-5"))

    @covers("BR-PRICE-4")
    def test_more_defects(self):
        def mutate(fn):
            d = copy.deepcopy(PRICES)
            fn(d)
            return d
        cases = {
            "not valid JSON": None,
            "as_of": mutate(lambda d: d.pop("as_of")),
            "models": mutate(lambda d: d.pop("models")),
            "verified": mutate(lambda d: d["models"]["claude-opus-5-5"].update(verified="no")),
            "cache_read": mutate(lambda d: d["models"]["claude-opus-5-5"].pop("cache_read")),
            "cache_write_1h": mutate(lambda d: d["models"]["claude-opus-5-5"].update(cache_write_1h=True)),
            "main_preferred family": mutate(lambda d: d["routing"].update(main_preferred="us.anthropic.claude-haiku-5-5")),
            "subagent family": mutate(lambda d: d["routing"].update(subagent="us.anthropic.claude-opus-5-5")),
            "haiku family": mutate(lambda d: d["routing"].update(haiku="us.anthropic.claude-sonnet-5-5")),
            "autocompact_window": mutate(lambda d: d["routing"].update(autocompact_window=99999)),
            "not a JSON object": [1],
        }
        for word, data in cases.items():
            with self.subTest(word=word):
                p, _ = load(data, text="{broken" if data is None else None)
                self.assertFalse(p.usable)
                self.assertIn(word, p.reason)

    @covers("BR-PRICE-4")
    def test_a_missing_file_is_unusable(self):
        p = bedrock.load_prices({"USAGE_GUARD_PRICES": "/nonexistent/prices.json"})
        self.assertFalse(p.usable)
        self.assertIn("unreadable", p.reason)

    @covers("BR-PRICE-4")
    def test_the_autocompact_window_is_optional_and_bounded(self):
        p, _ = load(PRICES)
        self.assertEqual(p.autocompact_target(), 300000)
        for value in (100000, 1000000, 250000):
            data = copy.deepcopy(PRICES)
            data["routing"]["autocompact_window"] = value
            p, _ = load(data)
            self.assertTrue(p.usable, value)
            self.assertEqual(p.autocompact_target(), value)
        for value in (1000001, "300000", 300000.5, True):
            data = copy.deepcopy(PRICES)
            data["routing"]["autocompact_window"] = value
            p, _ = load(data)
            self.assertFalse(p.usable, repr(value))
        p, _ = load(defective_prices("schema"))
        self.assertEqual(p.autocompact_target(), 300000)

    @covers("BR-PRICE-5")
    def test_unverified_is_true_when_any_entry_is_not_verified(self):
        data = copy.deepcopy(PRICES)
        for m in data["models"].values():
            m["verified"] = True
        p, _ = load(data)
        self.assertFalse(p.unverified)
        data["models"]["claude-haiku-5-5"]["verified"] = False
        p, _ = load(data)
        self.assertTrue(p.unverified)


if __name__ == "__main__":
    unittest.main()
