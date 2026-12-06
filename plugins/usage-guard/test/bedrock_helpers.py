"""Fixtures shared by the Bedrock tests: a temporary HOME with config dirs, price files,
transcript lines and an in-process runner for the three tools.

Nothing here touches the real HOME or ~/.claude: every run gets a cleared process
environment (plus HOME, the clock and the price file) and patched path constants.
"""
import copy
import io
import json
import os
import re
import shutil
import sys
import tempfile
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(os.path.join(HERE, "..", "scripts"))
PLUGIN = os.path.abspath(os.path.join(HERE, ".."))
sys.path.insert(0, SCRIPTS)

import apply as apply_mod  # noqa: E402
import doctor  # noqa: E402
import report  # noqa: E402

NOW = "2026-12-01T00:00:00Z"


def entry(i, w5, w1, cr, o):
    return {"verified": False, "input": i, "cache_write_5m": w5, "cache_write_1h": w1, "cache_read": cr, "output": o}


PRICES = {
    "schema": 1, "as_of": "2026-01-01", "source": "test",
    "models": {
        "claude-fable-5-2": entry(8, 10, 16, 0.8, 40),
        "claude-opus-5-5": entry(4, 5, 8, 0.4, 20),
        "claude-sonnet-5-5": entry(2, 2.5, 4, 0.2, 10),
        "claude-sonnet-5": entry(3, 3.75, 6, 0.3, 15),
        "claude-haiku-5-5": entry(1, 1.25, 2, 0.1, 5),
    },
    "routing": {"main_preferred": "us.anthropic.claude-fable-5-2", "main_fallback": "us.anthropic.claude-opus-5-5",
                "subagent": "us.anthropic.claude-sonnet-5-5", "haiku": "us.anthropic.claude-haiku-5-5"},
}
PRICES_ALT = {
    "schema": 1, "as_of": "2026-02-02", "source": "test-alt",
    "models": {
        "claude-opus-5-5": entry(10, 12.5, 20, 1, 50),
        "claude-opus-4-8": entry(5, 6.25, 10, 0.5, 25),
        "claude-sonnet-4-6": entry(3, 3.75, 6, 0.3, 15),
        "claude-haiku-4-5": entry(1, 1.25, 2, 0.1, 5),
    },
    "routing": {"main_preferred": "us.anthropic.claude-fable-5-1", "main_fallback": "eu.anthropic.claude-opus-4-8",
                "subagent": "global.anthropic.claude-sonnet-4-6",
                "haiku": "us.anthropic.claude-haiku-4-5-20251001-v1:0"},
}
HAIKU45 = "us.anthropic.claude-haiku-4-5-20251001-v1:0"
ARN = "arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/x"
ROW_RE = re.compile(r"^(PASS|WARN|INFO)\s+(\S+)(\s|$)")


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def read_bytes(path):
    with open(path, "rb") as f:
        return f.read()


def tree(path):
    """{relative file: bytes} of every file under path (symlinks not followed)."""
    out = {}
    for base, _, files in os.walk(path):
        for name in files:
            p = os.path.join(base, name)
            out[os.path.relpath(p, path)] = read_bytes(p)
    return out


class Result:
    def __init__(self, code, out, err):
        self.code, self.out, self.err = code, out, err

    def rows(self, check):
        """Doctor rows named ``check``: [(status, text)] where text holds the row line and its continuation lines."""
        found, cur = [], None
        for line in self.out.splitlines():
            m = ROW_RE.match(line)
            if m:
                cur = [m.group(1), m.group(2), [line]]
                found.append(cur)
            elif line.startswith("     ") and cur:
                cur[2].append(line)
            else:
                cur = None
        return [(s, "\n".join(ls)) for s, c, ls in found if c == check]

    def row(self, check):
        r = self.rows(check)
        assert len(r) == 1, f"expected exactly one {check} row, got {len(r)}:\n{self.out}"
        return r[0]

    def checks(self):
        return [m.group(2) for m in (ROW_RE.match(l) for l in self.out.splitlines()) if m]


class Box:
    """A temporary HOME with a config dir ``cfg`` and the test price file."""

    def __init__(self, case, prices=PRICES):
        self.root = tempfile.mkdtemp()
        case.addCleanup(shutil.rmtree, self.root, True)
        self.home = os.path.join(self.root, "home")
        self.cfg = os.path.join(self.home, "cfg")
        os.makedirs(self.cfg)
        self.prices_path = os.path.join(self.root, "prices.json")
        self.set_prices(prices)
        self.n = 0

    def set_prices(self, data):
        write(self.prices_path, json.dumps(data))

    def settings(self, env=None, bedrock=True, cfg=None, **top):
        """Write cfg/settings.json: env block (plus the Bedrock flag) and top-level keys."""
        e = dict(env or {})
        if bedrock:
            e.setdefault("CLAUDE_CODE_USE_BEDROCK", "1")
        data = dict(top)
        data["env"] = e
        path = os.path.join(cfg or self.cfg, "settings.json")
        write(path, json.dumps(data))
        return path

    @property
    def settings_path(self):
        return os.path.join(self.cfg, "settings.json")

    def line(self, model, i=0, cc=0, cr=0, out=500, sub=False, requested="same", ts="2026-11-30T12:00:00.000Z",
             rid=None, cc5=None, cc1=None, mid=None):
        self.n += 1
        usage = {"input_tokens": i, "cache_creation_input_tokens": cc, "cache_read_input_tokens": cr, "output_tokens": out}
        if cc5 is not None or cc1 is not None:
            usage["cache_creation"] = {"ephemeral_5m_input_tokens": cc5 or 0, "ephemeral_1h_input_tokens": cc1 or 0}
        d = {"type": "assistant", "sessionId": "s1", "isSidechain": sub,
             "message": {"model": model, "usage": usage}}
        if ts is not None:
            d["timestamp"] = ts
        rid = rid if rid is not None else f"req-{self.n}"
        if rid:
            d["requestId"] = rid
        if mid:
            d["message"]["id"] = mid
        req = model if requested == "same" else requested
        if req is not None:
            d["requestedModel"] = req
        return json.dumps(d)

    def calls(self, n, model, *a, cfg=None, file="p/t.jsonl", **kw):
        """Append n call lines to a transcript under cfg/projects."""
        path = os.path.join(cfg or self.cfg, "projects", file)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            for _ in range(n):
                f.write(self.line(model, *a, **kw) + "\n")

    def raw(self, text, cfg=None, file="p/t.jsonl"):
        path = os.path.join(cfg or self.cfg, "projects", file)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")

    def env(self, **extra):
        e = {"HOME": self.home, "USAGE_GUARD_NOW": NOW, "USAGE_GUARD_PRICES": self.prices_path,
             "PATH": os.environ.get("PATH", "")}
        e.update(extra)
        return {k: v for k, v in e.items() if v is not None}

    def run(self, module, argv, git_hook=None, cfg_flag=True, **proc_env):
        """Run module.main(argv) in-process with a cleared env. ``--config-dir cfg`` is prepended unless cfg_flag is False."""
        args = (["--config-dir", self.cfg] if cfg_flag else []) + list(argv)
        out, err = io.StringIO(), io.StringIO()
        patches = [mock.patch.dict(os.environ, self.env(**proc_env), clear=True)]
        if module is doctor:
            patches += [mock.patch.object(doctor, "HOME", self.home),
                        mock.patch.object(doctor, "git_hook_command", lambda: git_hook)]
            if "--cwd" not in args:
                args += ["--cwd", self.root]
        for p in patches:
            p.start()
        code = None
        try:
            with redirect_stdout(out), redirect_stderr(err):
                try:
                    code = module.main(args)
                except SystemExit as e:
                    code = e.code if isinstance(e.code, int) else 1
        finally:
            for p in reversed(patches):
                p.stop()
        return Result(code, out.getvalue(), err.getvalue())

    def doctor(self, *argv, **kw):
        return self.run(doctor, argv, **kw)

    def report(self, *argv, **kw):
        return self.run(report, argv, **kw)

    def apply(self, *argv, **kw):
        return self.run(apply_mod, argv, **kw)


def covers(*ids):
    """Marks a test with the contract ids it anchors to; the traceability test reads these."""
    def deco(fn):
        fn.covers = ids
        return fn
    return deco


def defective_prices(kind):
    """A copy of the default price file with one defect, for the 'unusable price file' outline."""
    d = copy.deepcopy(PRICES)
    if kind == "schema":
        d["schema"] = 2
    elif kind == "routing":
        del d["routing"]
    elif kind == "source":
        del d["source"]
    elif kind == "input":
        d["models"]["claude-fable-5-2"]["input"] = -1
    elif kind == "output":
        d["models"]["claude-fable-5-2"]["output"] = "free"
    elif kind == "canonical":
        d["models"]["us.anthropic.claude-opus-5-5"] = d["models"].pop("claude-opus-5-5")
    elif kind == "main_fallback family":
        d["routing"]["main_fallback"] = "us.anthropic.claude-sonnet-5-5"
    elif kind == "haiku":
        del d["routing"]["haiku"]
    return d
