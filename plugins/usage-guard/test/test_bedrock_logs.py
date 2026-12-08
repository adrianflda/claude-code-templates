"""SessionLogs must split transcripts on newline only (JSON strings may hold U+2028, VT, FF, FS ...)."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts")))
import bedrock  # noqa: E402


class SplitTest(unittest.TestCase):
    def test_unicode_line_separators_inside_a_record_do_not_split_it(self):
        row = {"type": "assistant", "timestamp": "2026-12-01T00:00:00Z", "requestId": "r1",
               "message": {"id": "m1", "model": "claude-opus-5-5", "usage": {"input_tokens": 1, "output_tokens": 2},
                           "content": [{"type": "text", "text": "a b\x0bc\x0cd\x1ce\x85f"}]}}
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "projects", "p"))
            with open(os.path.join(d, "projects", "p", "s.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            logs = bedrock.SessionLogs([d])
        self.assertEqual(logs.malformed, 0)
        self.assertEqual(len(logs.calls), 1)


if __name__ == "__main__":
    unittest.main()
