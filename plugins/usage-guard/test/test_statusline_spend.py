"""Status line on a provider without plan limits (Bedrock): spend instead of 5h / 7d.

Every test uses its own ledger file in a temporary folder; the real one is never touched.
"""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import statusline  # noqa: E402

NOON = time.mktime((2026, 12, 1, 12, 0, 0, 0, 0, -1))  # local noon, 1 December 2026


def bedrock(session="s1", cost=1.0):
    return {"session_id": session, "model": {"display_name": "Opus 5.5"},
            "workspace": {"current_dir": "/tmp"}, "context_window": {"used_percentage": 10},
            "cost": {"total_cost_usd": cost}}


def subscription():
    data = bedrock()
    data["rate_limits"] = {"five_hour": {"used_percentage": 20, "resets_at": NOON + 3600},
                           "seven_day": {"used_percentage": 30, "resets_at": NOON + 86400}}
    return data


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = os.path.join(self.dir.name, "spend.json")
        self.old_budget = os.environ.pop("USAGE_GUARD_MONTHLY_BUDGET", None)

    def tearDown(self):
        self.dir.cleanup()
        if self.old_budget is not None:
            os.environ["USAGE_GUARD_MONTHLY_BUDGET"] = self.old_budget
        else:
            os.environ.pop("USAGE_GUARD_MONTHLY_BUDGET", None)

    def line(self, data, style="minimal", now=NOON):
        return statusline.render(data, style, False, now, ledger_path=self.ledger)


class Display(Base):
    def test_no_plan_fields_on_bedrock(self):
        text = self.line(bedrock(cost=1.84))
        self.assertNotIn("5h", text)
        self.assertNotIn("7d", text)
        self.assertNotIn("--%", text)
        self.assertIn("$1.84 session", text)
        self.assertIn("$1.84 today", text)
        self.assertIn("$1.84 month", text)
        self.assertIn("Opus 5.5", text)
        self.assertIn("ctx 10%", text)

    def test_subscription_line_is_unchanged_and_writes_nothing(self):
        text = self.line(subscription())
        self.assertIn("5h 20%", text)
        self.assertIn("7d 30%", text)
        self.assertNotIn("session", text)
        self.assertFalse(os.path.exists(self.ledger))

    def test_every_style_shows_spend_without_plan(self):
        for style in statusline.STYLES:
            text = self.line(bedrock(session="s-" + style, cost=2.5), style=style)
            self.assertIn("$2.50 session", text, style)
            self.assertNotIn("5h", text, style)

    def test_budget_is_shown_and_colors_the_month(self):
        os.environ["USAGE_GUARD_MONTHLY_BUDGET"] = "100"
        plain = self.line(bedrock(cost=80))
        self.assertIn("$80.00 month/$100.00", plain)
        colored = statusline.render(bedrock(session="s2", cost=10), "minimal", True, NOON,
                                    ledger_path=self.ledger)
        self.assertIn(statusline.FG["yellow"], colored)  # 90 of 100 spent: warning, not yet over
        over = statusline.render(bedrock(session="s3", cost=15), "minimal", True, NOON,
                                 ledger_path=self.ledger)
        self.assertIn(statusline.FG["red"], over)  # 105 of 100 spent

    def test_no_cost_in_the_json_shows_no_spend_and_writes_nothing(self):
        data = bedrock()
        del data["cost"]
        text = self.line(data)
        self.assertNotIn("session", text)
        self.assertFalse(os.path.exists(self.ledger))

    def test_preview_writes_nothing(self):
        statusline.render(statusline.SAMPLE_BEDROCK, "minimal", False, NOON,
                          ledger_path=self.ledger, spend=(1.0, 2.0))
        self.assertFalse(os.path.exists(self.ledger))


class Ledger(Base):
    def test_only_the_increase_is_added(self):
        self.line(bedrock("a", 1.0))
        self.line(bedrock("a", 1.5))
        self.line(bedrock("a", 1.5))
        text = self.line(bedrock("b", 2.0))
        self.assertIn("$3.50 today", text)

    def test_a_new_day_starts_at_zero_but_the_month_keeps_counting(self):
        self.line(bedrock("a", 4.0))
        text = self.line(bedrock("a", 5.0), now=NOON + 86400)
        self.assertIn("$1.00 today", text)
        self.assertIn("$5.00 month", text)

    def test_a_new_month_starts_at_zero(self):
        self.line(bedrock("a", 4.0), now=NOON - 2 * 86400)  # 29 November
        text = self.line(bedrock("a", 5.0))
        self.assertIn("$1.00 month", text)

    def test_a_cost_that_goes_down_adds_nothing(self):
        self.line(bedrock("a", 3.0))
        text = self.line(bedrock("a", 1.0))
        self.assertIn("$3.00 today", text)

    def test_a_broken_ledger_is_started_again(self):
        with open(self.ledger, "w") as fh:
            fh.write("{not json")
        text = self.line(bedrock("a", 1.0))
        self.assertIn("$1.00 today", text)
        with open(self.ledger) as fh:
            self.assertEqual(json.load(fh)["sessions"]["a"]["cost"], 1.0)

    def test_a_ledger_that_is_json_but_not_an_object_is_started_again(self):
        for shape in ("[]", "null", "3"):
            with open(self.ledger, "w") as fh:
                fh.write(shape)
            text = self.line(bedrock("s-" + shape, 1.0))
            self.assertIn("today", text, shape)
            with open(self.ledger) as fh:
                self.assertIsInstance(json.load(fh), dict, shape)

    def test_a_ledger_with_bytes_that_are_not_utf8_is_started_again(self):
        with open(self.ledger, "wb") as fh:
            fh.write(b'{"days": "\xff\xfe"}')
        text = self.line(bedrock("a", 1.0))
        self.assertIn("$1.00 today", text)
        with open(self.ledger) as fh:
            self.assertEqual(json.load(fh)["sessions"]["a"]["cost"], 1.0)

    def test_the_ledger_is_replaced_whole_and_no_temp_file_is_left(self):
        self.line(bedrock("a", 1.0))
        self.line(bedrock("a", 2.0))
        left = [n for n in os.listdir(os.path.dirname(self.ledger)) if n.endswith(".tmp")]
        self.assertEqual(left, [])
        with open(self.ledger) as fh:
            self.assertEqual(json.load(fh)["days"], {time.strftime("%Y-%m-%d", time.localtime(NOON)): 2.0})

    def test_an_unwritable_ledger_still_prints_the_session(self):
        text = statusline.render(bedrock(cost=1.0), "minimal", False, NOON,
                                 ledger_path="/dev/null/nope/spend.json")
        self.assertIn("$1.00 session", text)
        self.assertNotIn("today", text)

    def test_old_sessions_are_forgotten(self):
        self.line(bedrock("old", 1.0), now=NOON - 60 * 86400)
        self.line(bedrock("new", 1.0))
        with open(self.ledger) as fh:
            self.assertEqual(sorted(json.load(fh)["sessions"]), ["new"])

    def test_the_ledger_holds_only_numbers(self):
        self.line(bedrock("a", 1.0))
        with open(self.ledger) as fh:
            ledger = json.load(fh)
        self.assertEqual(set(ledger), {"sessions", "days"})
        self.assertEqual(set(ledger["sessions"]["a"]), {"cost", "seen"})


if __name__ == "__main__":
    unittest.main()
