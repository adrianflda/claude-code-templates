"""Acceptance harness: every Scenario of ``features/usage_guard_bedrock.feature`` (the Gherkin of the contract,
section 5 of docs/bedrock/spec.md) is one parametrized case that runs the tests executing that scenario.

Limit, stated plainly: no Gherkin parser (behave, gherkin-official) is installed and the plugin is standard library
only, so the feature file is not parsed into steps. Scenario titles are read with one line pattern, and the
steps live in the mapped tests, which run the real entry points (doctor.main, report.main, apply.main) in
process against a temporary HOME. Nothing here reimplements Gherkin: a title with no mapped test, or a mapped test
that does not exist or fails, fails this suite. The contract-id coverage test prints the id -> test mapping."""
import os
import re
import sys
import unittest

from bedrock_helpers import PLUGIN, covers

FEATURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "features", "usage_guard_bedrock.feature")
SPEC = os.path.join(PLUGIN, "docs", "bedrock", "spec.md")
D, R, X, A, P, L = ("test_bedrock_detect", "test_bedrock_report", "test_bedrock_doctor", "test_bedrock_apply",
                    "test_bedrock_parity", "test_bedrock_locality")

SCENARIOS = {
    "Bedrock detection by source, value and conflict": [f"{D}.DetectionTest.test_detection_by_source_value_and_conflict"],
    "Detection source and directory are named": [f"{D}.DetectionTest.test_source_and_directory_are_named"],
    "Non-Bedrock parity whatever the other knobs hold": [f"{P}.ParityTest.test_doctor_report_and_applier_equal_the_baseline_without_bedrock",
                                                          f"{D}.DetectionTest.test_no_bedrock_row_whatever_the_other_knobs_hold"],
    "Two profiles stay separate": [f"{A}.ArgumentErrorTest.test_two_profiles_stay_separate"],
    "Bad config dir": [f"{D}.ConfigDirTest.test_a_bad_config_dir_exits_2_and_creates_nothing"],
    "Caching-disable variables": [f"{X}.CacheRowTest.test_caching_disable_variables"],
    "Several tier variables make one row": [f"{X}.CacheRowTest.test_several_tier_variables_make_one_row_naming_each"],
    "The process env overrides settings.env": [f"{X}.CacheRowTest.test_the_process_env_overrides_settings_env"],
    "Global caching-disable estimate": [f"{X}.CacheRowTest.test_global_estimate"],
    "Per-tier estimate counts only that tier": [f"{X}.CacheRowTest.test_a_tier_estimate_counts_only_that_family_and_cache_creation"],
    "Canonical model id": [f"{R}.CanonicalAndPriceTest.test_every_raw_shape_is_keyed_by_its_canonical_id"],
    "Exact key match, no prefix pricing": [f"{R}.CanonicalAndPriceTest.test_exact_key_match_no_prefix_pricing"],
    "Unknown or missing model is unpriced, not free": [f"{R}.CanonicalAndPriceTest.test_an_unknown_model_is_unpriced_not_free_and_synthetic_is_not_a_call"],
    "Main model row": [f"{X}.MainModelRowTest.test_the_main_model_row_by_setup", f"{X}.MainModelRowTest.test_the_env_main_model_wins_over_the_setting"],
    "Several swapped pairs, one row": [f"{X}.MainModelRowTest.test_several_swapped_pairs_make_one_row_with_the_most_frequent_pair"],
    "The fallback is not offered when it is the swapped model": [f"{X}.MainModelRowTest.test_the_fallback_is_not_offered_when_it_is_the_swapped_model"],
    "Swap row content": [f"{X}.MainModelRowTest.test_swap_row_content_and_the_fix"],
    "Calls that are not swaps": [f"{X}.MainModelRowTest.test_calls_that_are_not_swaps"],
    "Report lists swaps per window": [f"{R}.SwapTableTest.test_swaps_are_listed_with_their_share_of_comparable_main_calls"],
    "No swaps": [f"{R}.SwapTableTest.test_no_swaps"],
    "Subagent model row": [f"{X}.SubagentRowTest.test_the_subagent_row_by_value"],
    "Subagent saving": [f"{X}.SubagentRowTest.test_the_subagent_saving_and_fix"],
    "Haiku slot row": [f"{X}.HaikuRowTest.test_the_haiku_slot_by_variables"],
    "Haiku slot WARN content": [f"{X}.HaikuRowTest.test_the_warn_content"],
    "Alias without a pinned id": [f"{X}.AliasAndKnobRowsTest.test_an_alias_without_a_pinned_id"],
    "Quality-sensitive knobs are reported, never fixed": [f"{X}.AliasAndKnobRowsTest.test_quality_sensitive_knobs_are_reported_never_fixed"],
    "Empty window": [f"{X}.CacheRowTest.test_an_empty_window_is_not_estimable_and_rows_still_appear"],
    "Prices unverified notice": [f"{X}.PriceRowsTest.test_the_unverified_notice_appears_exactly_once"],
    "Unusable price file": [f"{X}.PriceRowsTest.test_an_unusable_price_file", f"{X}.PriceRowsTest.test_not_valid_json_and_a_missing_file"],
    "An unusable price file never yields a fix naming a bad routing id": [f"{X}.PriceRowsTest.test_a_bad_file_never_yields_a_fix_naming_a_bad_routing_id"],
    "The values come from the price file in force (alternate file)": [f"{X}.PriceRowsTest.test_every_figure_and_id_comes_from_the_file_in_force"],
    "The shipped price file is used when USAGE_GUARD_PRICES is unset": [f"{X}.PriceRowsTest.test_the_shipped_file_is_used_when_the_env_is_unset",
                                                                        "test_bedrock_prices.PriceFileTest.test_unset_or_empty_env_reads_the_shipped_file_inside_the_plugin"],
    "Malformed transcript lines are skipped and counted": [f"{X}.TranscriptRowTest.test_malformed_and_synthetic_lines_are_counted"],
    "Dry run writes nothing": [f"{A}.DryRunTest.test_the_default_prints_each_change_and_writes_nothing"],
    "No selection changes no Bedrock fix key": [f"{A}.ApplyCacheTest.test_apply_without_fix_is_the_baseline_with_the_bedrock_compact_target"],
    "--fix runs only the named fixes": [f"{A}.ApplyCacheTest.test_fix_runs_only_the_named_fixes"],
    "Argument errors change nothing": [f"{A}.ArgumentErrorTest.test_argument_errors_change_nothing"],
    "The cache fix removes all five variables only": [f"{A}.ApplyCacheTest.test_the_cache_fix_removes_all_five_variables_only"],
    "Apply, backup, idempotence": [f"{A}.ApplyCacheTest.test_apply_backup_record_idempotence"],
    "Main model guard": [f"{A}.ArgumentErrorTest.test_the_main_model_never_goes_below_the_opus_tier"],
    "A selected fix without its value is refused": [f"{A}.ArgumentErrorTest.test_argument_errors_change_nothing"],
    "Subagent fix": [f"{A}.FixValuesTest.test_subagent_and_autocompact_fixes"],
    "Haiku fix": [f"{A}.FixValuesTest.test_the_haiku_fix_leaves_the_deprecated_key_alone"],
    "A fix that another source overrides is not claimed": [f"{A}.FixValuesTest.test_a_fix_that_another_source_overrides_is_not_claimed"],
    "Bedrock fix refused outside Bedrock": [f"{A}.ArgumentErrorTest.test_a_bedrock_fix_outside_bedrock_is_refused"],
    "Missing settings.json is created and revert deletes it": [f"{A}.RevertTest.test_a_missing_file_is_created_and_revert_deletes_it"],
    "Revert undoes only the newest apply": [f"{A}.RevertTest.test_revert_undoes_only_the_newest_entry"],
    "Revert respects later user edits": [f"{A}.RevertTest.test_revert_respects_later_user_edits"],
    "Crash after the backup": [f"{A}.SafetyTest.test_a_crash_after_the_backup_leaves_the_file_and_a_rerun_converges"],
    "Concurrent modification aborts": [f"{A}.SafetyTest.test_a_concurrent_modification_aborts_with_exit_4"],
    "Broken settings file is never overwritten": [f"{A}.SafetyTest.test_unusable_settings_are_never_overwritten"],
    "Writes stay inside the config dir": [f"{A}.SafetyTest.test_writes_stay_inside_the_config_dir_and_quality_knobs_are_untouched"],
    "Quality knobs are never written": [f"{A}.SafetyTest.test_writes_stay_inside_the_config_dir_and_quality_knobs_are_untouched"],
    "Cache hit ratio per window": [f"{R}.WindowTest.test_hit_ratio_cost_and_deltas", f"{R}.WindowTest.test_an_empty_window_is_no_data_with_na_deltas"],
    "Cost by model and before/after delta": [f"{R}.WindowTest.test_hit_ratio_cost_and_deltas"],
    "1h and 5m cache writes are priced apart": [f"{R}.WindowTest.test_cache_writes_are_shown_apart_and_priced_apart"],
    "Two config dirs, one call counted once": [f"{R}.CallsTest.test_two_config_dirs_count_one_request_once_and_bedrock_in_any"],
    "Bad windows": [f"{R}.WindowTest.test_bad_windows_exit_2_and_print_nothing"],
    "Empty window deltas": [f"{R}.WindowTest.test_an_empty_window_is_no_data_with_na_deltas"],
    "Malformed lines in the report": [f"{R}.CallsTest.test_malformed_and_timestamp_less_lines_are_skipped_and_counted"],
    "Report does not touch its inputs": [f"{R}.CallsTest.test_the_report_does_not_touch_its_inputs"],
    "Backup names never clash": [f"{A}.SafetyTest.test_backup_names_never_clash"],
    "Revert aborts on a concurrent edit": [f"{A}.RevertTest.test_revert_aborts_on_a_concurrent_edit"],
    "Settings that are not an object": [f"{A}.SafetyTest.test_unusable_settings_are_never_overwritten"],
    "Backup cannot be written": [f"{A}.SafetyTest.test_a_backup_that_cannot_be_written_exits_5"],
    "Auto-compact row": [f"{X}.AliasAndKnobRowsTest.test_the_autocompact_row"],
    "Auto-compact row content and non-Bedrock parity": [f"{X}.AliasAndKnobRowsTest.test_the_autocompact_warn_content_and_the_target_from_the_file",
                                                         f"{X}.AliasAndKnobRowsTest.test_outside_bedrock_the_existing_autocompact_row_is_unchanged"],
    "Auto-compact fix": [f"{A}.FixValuesTest.test_the_autocompact_window_flag"],
    "Baseline apply in Bedrock uses the same target": [f"{A}.ApplyCacheTest.test_apply_without_fix_is_the_baseline_with_the_bedrock_compact_target"],
    "Report with an unusable price file and detection lines": [f"{R}.CanonicalAndPriceTest.test_an_unusable_price_file_gives_na_for_every_cost"],
    "Occasional swaps are not a recommendation": [f"{X}.MainModelRowTest.test_occasional_swaps_are_info_without_a_fix"],
    "Symlinked settings.json is refused": [f"{A}.SafetyTest.test_a_symlinked_settings_file_is_refused"],
    "Malformed revert record": [f"{A}.RevertTest.test_a_malformed_revert_record_stops_everything"],
    "Crash after the settings write, before the record is trimmed": [f"{A}.RevertTest.test_revert_undoes_only_the_newest_entry",
                                                                      f"{A}.RevertTest.test_a_key_that_did_not_exist_is_removed_again_and_one_already_restored_counts"],
    "The doctor writes nothing": [f"{D}.ConfigDirTest.test_the_doctor_writes_nothing"],
    "Unreadable settings in the doctor": [f"{D}.UnreadableSettingsTest.test_unreadable_settings_fall_back_to_the_process_env"],
    "Bad --days": [f"{D}.ConfigDirTest.test_days_must_be_a_positive_integer"],
    "Duplicate request lines keep the one with the most output": [f"{R}.CallsTest.test_duplicate_request_lines_keep_the_one_with_the_most_output"],
    "Lines without a timestamp are skipped": [f"{R}.CallsTest.test_malformed_and_timestamp_less_lines_are_skipped_and_counted"],
    "Synthetic lines are excluded and counted": [f"{R}.CanonicalAndPriceTest.test_an_unknown_model_is_unpriced_not_free_and_synthetic_is_not_a_call",
                                                 f"{X}.TranscriptRowTest.test_malformed_and_synthetic_lines_are_counted"],
    "No network attempt, no process spawn, no AWS call": [f"{L}.RecorderTest.test_the_recorder_can_fail", f"{L}.RunsAreLocalTest.test_the_report_and_the_applier_open_no_socket_and_start_no_process",
                                                          f"{L}.RunsAreLocalTest.test_the_doctor_starts_at_most_the_one_git_config_call"],
    "Bedrock sources import no network or process modules": [f"{L}.SourceScanTest.test_the_bedrock_sources_import_no_network_or_process_module",
                                                              f"{L}.SourceScanTest.test_only_the_existing_helpers_use_a_process"],
    "Identifiers and secrets are not printed": [f"{X}.TranscriptRowTest.test_identifiers_and_secrets_are_never_printed"],
}


def feature_titles():
    with open(FEATURE, encoding="utf-8") as f:
        return re.findall(r"^\s*Scenario(?: Outline)?: (.*?)\s*$", f.read(), re.M)


def run_test(case, test_id):
    suite = unittest.defaultTestLoader.loadTestsFromName(test_id)
    result = unittest.TestResult()
    suite.run(result)
    case.assertEqual(result.testsRun, 1, f"{test_id} did not load as one test")
    problems = result.failures + result.errors
    case.assertFalse(problems, "\n".join(tb for _, tb in problems))
    case.assertFalse(result.skipped and not result.wasSuccessful())


class FeatureTest(unittest.TestCase):
    def test_every_scenario_of_the_feature_is_mapped_and_nothing_else(self):
        titles = feature_titles()
        self.assertEqual(len(titles), len(set(titles)))
        self.assertEqual(sorted(titles), sorted(SCENARIOS))

    def test_the_feature_file_is_the_contract_text(self):
        with open(SPEC, encoding="utf-8") as f:
            block = re.search(r"```gherkin\n(.*?)\n```", f.read(), re.S).group(1)
        with open(FEATURE, encoding="utf-8") as f:
            self.assertEqual(f.read().rstrip("\n"), block)


class ScenarioTest(unittest.TestCase):
    def test_scenarios(self):
        for title, ids in SCENARIOS.items():
            for test_id in ids:
                with self.subTest(scenario=title, test=test_id):
                    run_test(self, test_id)


class TraceabilityTest(unittest.TestCase):
    """Every BR-* and INV-* id of the contract is claimed by at least one test through ``@covers``."""
    NOT_AUTOMATED = {"INV-20": "post-deploy probe on the real config dirs; run by hand (spec section 6 QA)"}

    def test_every_contract_id_has_a_test(self):
        with open(SPEC, encoding="utf-8") as f:
            text = f.read()
        ids = set(re.findall(r"^- (BR-[A-Z]+-[A-Z0-9]+):", text, re.M)) | set(re.findall(r"^\| (INV-\d+) \|", text, re.M))
        claimed = {}
        here = os.path.dirname(os.path.abspath(__file__))
        for name in sorted(os.listdir(here)):
            if name.startswith("test_bedrock_") and name.endswith(".py"):
                module = __import__(name[:-3])
                for cls in vars(module).values():
                    if isinstance(cls, type) and issubclass(cls, unittest.TestCase):
                        for attr, fn in vars(cls).items():
                            for cid in getattr(fn, "covers", ()):
                                claimed.setdefault(cid, []).append(f"{name[:-3]}.{cls.__name__}.{attr}")
        for cid in sorted(ids, key=lambda c: (c.split("-")[0], c)):
            print(f"{cid}: {', '.join(claimed.get(cid, [])) or 'NO TEST'}", file=sys.stderr)
        missing = sorted(i for i in ids if i not in claimed and i not in self.NOT_AUTOMATED)
        self.assertEqual(missing, [], "ids with no test")
        self.assertEqual(sorted(set(claimed) - ids), [], "tests claim ids the contract does not define")


if __name__ == "__main__":
    unittest.main()
