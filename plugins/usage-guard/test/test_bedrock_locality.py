"""Slice g: no network, no AWS call, no process spawn, no ~/.aws read (BR-LOCAL-1..5, INV-1..4, INV-22).

The recorders are test-only (errata E2): an audit hook that logs every connect, name lookup, socket creation,
process creation and ~/.aws open while a flag is on. Production code has no recorder and no switch for one."""
import ast
import io
import os
import socket
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

from bedrock_helpers import PRICES, SCRIPTS, Box, apply_mod, covers, doctor, report, write

WATCHED = {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr", "socket.__new__",
           "subprocess.Popen", "os.system", "os.posix_spawn", "os.spawn", "os.exec", "os.fork", "os.forkpty"}
EVENTS = []
RECORDING = [False]


def _hook(event, args):
    if not RECORDING[0]:
        return
    if event in WATCHED:
        EVENTS.append((event, tuple(str(a)[:80] for a in args)))
    elif event == "open" and ".aws" in str(args[0]):
        EVENTS.append((event, (str(args[0]),)))


sys.addaudithook(_hook)


class Recording:
    def __enter__(self):
        EVENTS.clear()
        RECORDING[0] = True
        return EVENTS

    def __exit__(self, *exc):
        RECORDING[0] = False


class RecorderTest(unittest.TestCase):
    @covers("BR-LOCAL-1")
    def test_the_recorder_can_fail(self):
        """Positive control: a socket, a name lookup and a process creation are all recorded."""
        with Recording() as events:
            s = socket.socket()
            s.close()
            try:
                socket.getaddrinfo("localhost.invalid", 80)
            except OSError:
                pass
            subprocess.run([sys.executable, "-c", "pass"], check=False)
        kinds = {e for e, _ in events}
        self.assertTrue({"socket.__new__", "socket.getaddrinfo", "subprocess.Popen"} <= kinds, kinds)


class RunsAreLocalTest(unittest.TestCase):
    def box(self):
        box = Box(self)
        box.settings(env={"DISABLE_PROMPT_CACHING": "1", "CLAUDE_CODE_SUBAGENT_MODEL": "opus", "AWS_PROFILE": "p"}, model="fable")
        box.calls(3, "claude-sonnet-5-5", 1000, requested="claude-fable-5-2")
        write(os.path.join(box.home, ".aws", "config"), "[default]\n")
        return box

    @covers("BR-LOCAL-1", "BR-LOCAL-2", "INV-1", "INV-2", "INV-3", "INV-4")
    def test_the_report_and_the_applier_open_no_socket_and_start_no_process(self):
        box = self.box()
        with Recording() as events:
            self.assertEqual(box.report("--bedrock", "--days", "30").code, 0)
            self.assertEqual(box.apply("--fix", "cache,main-model", "--main-model", "opus").code, 3)
            self.assertEqual(box.apply("--apply", "--fix", "cache").code, 0)
            self.assertEqual(box.apply("--revert").code, 0)
            self.assertEqual(box.apply("--apply", "--no-claude-mem", "--style", "keep").code, 0)
        self.assertEqual(events, [])

    @covers("BR-LOCAL-1", "INV-1", "INV-3")
    def test_the_doctor_starts_at_most_the_one_git_config_call(self):
        box = self.box()
        with Recording() as events:
            res = box.doctor("--days", "30")  # the git helper is replaced by the fixture here
        self.assertEqual(events, [])
        self.assertTrue(res.rows("bedrock-cache"))
        env = dict(box.env(), GIT_CONFIG_GLOBAL=os.path.join(box.root, "gitconfig"))
        out = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(doctor, "HOME", box.home):
            with Recording() as events, redirect_stdout(out), redirect_stderr(io.StringIO()):
                doctor.main(["--config-dir", box.cfg, "--cwd", box.root, "--days", "30"])
        spawned = [a for e, a in events if e == "subprocess.Popen"]
        self.assertEqual(len(spawned), len(events), events)
        for args in spawned:
            self.assertIn("git", args[0])
            self.assertIn("hook.ai-review.command", args[1])
        self.assertLessEqual(len(spawned), 1)

    @covers("BR-LOCAL-3")
    def test_the_aws_directory_is_never_opened(self):
        box = self.box()
        with Recording() as events:
            box.doctor("--days", "30")
            box.report("--bedrock")
        self.assertEqual([e for e in events if e[0] == "open"], [])


FORBIDDEN_MODULES = {"socket", "ssl", "urllib", "http", "requests", "boto3", "botocore", "ftplib", "smtplib", "subprocess"}
FORBIDDEN_CALLS = ("system", "popen")
FORBIDDEN_PREFIXES = ("exec", "spawn")


def violations(source):
    """Forbidden imports and ``os.system``/``os.popen``/``os.exec*``/``os.spawn*`` calls in ``source``, with the enclosing function."""
    found = []

    def walk(node, func):
        for child in ast.iter_child_nodes(node):
            inner = child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else func
            if isinstance(child, ast.Import):
                found.extend((a.name, inner) for a in child.names if a.name.split(".")[0] in FORBIDDEN_MODULES)
            elif isinstance(child, ast.ImportFrom) and child.module and child.module.split(".")[0] in FORBIDDEN_MODULES:
                found.append((child.module, inner))
            elif isinstance(child, ast.Attribute) and isinstance(child.value, ast.Name) and child.value.id == "os" \
                    and (child.attr in FORBIDDEN_CALLS or child.attr.startswith(FORBIDDEN_PREFIXES)):
                found.append((f"os.{child.attr}", inner))
            elif isinstance(child, ast.Attribute) and isinstance(child.value, ast.Name) and child.value.id == "subprocess":
                found.append((f"subprocess.{child.attr}", inner))
            walk(child, inner)
    walk(ast.parse(source), None)
    return found


def scan(name):
    with open(os.path.join(SCRIPTS, name), encoding="utf-8") as f:
        return violations(f.read())


class SourceScanTest(unittest.TestCase):
    @covers("BR-LOCAL-5", "INV-22")
    def test_the_scan_detects_a_violation(self):
        bad = "import os\nimport socket\nfrom urllib.request import urlopen\nimport subprocess\n\ndef f():\n    os.system('x')\n    os.execv('a', [])\n    subprocess.run([])\n"
        names = {n for n, _ in violations(bad)}
        self.assertTrue({"socket", "urllib.request", "subprocess", "os.system", "os.execv", "subprocess.run"} <= names, names)
        self.assertEqual(violations("import os\nimport json\nx = os.path.join('a')\n"), [])

    @covers("BR-LOCAL-5", "INV-22")
    def test_the_bedrock_sources_import_no_network_or_process_module(self):
        for name in ("bedrock.py", "bedrock_doctor.py", "bedrock_report.py", "bedrock_apply.py", "claude_config.py", "report.py"):
            with self.subTest(source=name):
                self.assertEqual(scan(name), [])

    @covers("BR-LOCAL-5")
    def test_only_the_existing_helpers_use_a_process(self):
        self.assertEqual({f for _, f in scan("doctor.py")}, {None, "git_hook_command"})
        self.assertEqual({f for _, f in scan("apply.py")}, {None, "restart_claude_mem_worker"})
        for _, func in scan("doctor.py") + scan("apply.py"):
            self.assertIn(func, (None, "git_hook_command", "restart_claude_mem_worker"))
        self.assertTrue(all(n == "subprocess" for n, f in scan("doctor.py") + scan("apply.py") if f is None))


if __name__ == "__main__":
    unittest.main()
