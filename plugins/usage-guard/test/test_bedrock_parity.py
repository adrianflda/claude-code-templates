"""Non-Bedrock parity against the baseline revision (BR-DET-2, BR-DET-4, INV-14): the merge-base of HEAD with main is
extracted with ``git archive`` and its scripts run next to the new ones on the same input, in a clean temporary HOME."""
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

from bedrock_helpers import PLUGIN, Box, covers, write

REPO = os.path.abspath(os.path.join(PLUGIN, "..", ".."))


def baseline_scripts(case):
    """The pre-change ``scripts`` directory, or a skip when the history is not available."""
    try:
        base = subprocess.run(["git", "-C", REPO, "merge-base", "HEAD", "main"], capture_output=True, text=True, check=True).stdout.strip()
        data = subprocess.run(["git", "-C", REPO, "archive", base, "plugins/usage-guard/scripts"], capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        case.skipTest("no merge-base with main available")
    root = tempfile.mkdtemp()
    case.addCleanup(shutil.rmtree, root, True)
    archive = os.path.join(root, "base.tar")
    with open(archive, "wb") as f:
        f.write(data)
    with tarfile.open(archive) as t:
        t.extractall(root)
    return os.path.join(root, "plugins", "usage-guard", "scripts")


def run(script, argv, home, extra=None):
    env = {"HOME": home, "PATH": os.environ.get("PATH", ""), "USAGE_GUARD_NOW": "2026-12-01T00:00:00Z"}
    env.update(extra or {})
    r = subprocess.run([sys.executable, "-I", script] + argv, capture_output=True, text=True, env=env, cwd=home)
    return r.returncode, r.stdout, r.stderr


class ParityTest(unittest.TestCase):
    @covers("BR-DET-2", "BR-DET-4", "INV-14")
    def test_doctor_report_and_applier_equal_the_baseline_without_bedrock(self):
        old = baseline_scripts(self)
        new = os.path.join(PLUGIN, "scripts")
        for var, value in (("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "8000"), ("MAX_THINKING_TOKENS", "0"), ("DISABLE_PROMPT_CACHING", "1")):
            with self.subTest(var=var):
                box = Box(self)
                home = os.path.join(box.root, "plain")
                cfg = os.path.join(home, ".claude")
                write(os.path.join(cfg, "settings.json"), '{"effortLevel": "high", "env": {"%s": "%s"}}' % (var, value))
                box.calls(3, "claude-opus-5-5", 1000, ts="2026-12-01T00:00:00Z", cfg=cfg)
                for name, argv in (("doctor.py", ["--cwd", home]), ("report.py", ["--days", "30"]), ("apply.py", ["--no-claude-mem", "--style", "keep"])):
                    want = run(os.path.join(old, name), argv, home)
                    self.assertEqual(run(os.path.join(new, name), argv, home), want, name)
                    flagged = ["--config-dir", cfg] + argv
                    self.assertEqual(run(os.path.join(new, name), flagged, home), want, name + " --config-dir")


if __name__ == "__main__":
    unittest.main()
