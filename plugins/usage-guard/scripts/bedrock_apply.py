"""The applier's Bedrock fixes and ``--revert``. Dry run by default; every write goes to the chosen config
dir only (``settings.json``, its backups and the revert record). Standard library only: no network, no
subprocess, no AWS call (BR-LOCAL-1, BR-APPLY-14)."""
import copy
import json
import os
import sys
import tempfile
import time

import bedrock

FIXES = ("cache", "main-model", "subagent-model", "haiku-model", "autocompact")
CACHE_KEYS = ("DISABLE_PROMPT_CACHING",) + tuple(f"DISABLE_PROMPT_CACHING_{t}" for t in ("OPUS", "SONNET", "HAIKU", "FABLE"))
RECORD_NAME = "usage-guard-bedrock-revert.json"
REMOVE = object()
EXIT_USAGE, EXIT_CONFLICT, EXIT_WRITE, EXIT_TEST = 2, 4, 5, 99


class Stop(Exception):
    """Ends the run with ``code`` after printing ``message`` to stderr."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


# ---- arguments -----------------------------------------------------------------------------------

def parse_fixes(args):
    """The validated fix names and the values they write: ``{fix: value}``. Raises ``Stop`` (exit 2)."""
    names = args.fix.split(",")
    for name in names:
        if name not in FIXES:
            raise Stop(EXIT_USAGE, f"--fix {name!r}: unknown fix (one of {', '.join(FIXES)})")
    if len(set(names)) != len(names):
        raise Stop(EXIT_USAGE, "--fix names a fix twice")
    flags = {"main-model": ("--main-model", args.main_model), "subagent-model": ("--subagent-model", args.subagent_model),
             "haiku-model": ("--haiku-model", args.haiku_model), "autocompact": ("--autocompact-window", args.autocompact_window)}
    for fix, (flag, value) in flags.items():
        if value is not None and fix not in names:
            raise Stop(EXIT_USAGE, f"{flag} needs --fix {fix}")
    values = {}
    if "main-model" in names:
        values["main-model"] = _need(args.main_model, "--main-model", lambda v: bedrock.is_opus_tier(v),
                                     "must be an Opus-tier model (opus, fable, mythos or an id of those families)")
    if "subagent-model" in names:
        values["subagent-model"] = _need(args.subagent_model, "--subagent-model",
                                         lambda v: v != "" and bedrock.family(v) != "unknown", "must be a known model family")
    if "haiku-model" in names:
        values["haiku-model"] = _need(args.haiku_model, "--haiku-model", lambda v: bedrock.family(v) == "haiku",
                                      "must be a Haiku model")
    if "autocompact" in names:
        values["autocompact"] = _window(args.autocompact_window)
    return names, values


def _need(value, flag, ok, rule):
    if value is None:
        raise Stop(EXIT_USAGE, f"{flag} is required by the selected fix")
    if not ok(value):
        raise Stop(EXIT_USAGE, f"{flag} {value!r} {rule}")
    return value


def _window(text):
    if text is None:
        return bedrock.load_prices().autocompact_target()
    try:
        value = int(text)
    except ValueError:
        raise Stop(EXIT_USAGE, f"--autocompact-window {text!r} is not an integer") from None
    if not bedrock.MIN_WINDOW <= value <= bedrock.MAX_WINDOW:
        raise Stop(EXIT_USAGE, f"--autocompact-window must be between {bedrock.MIN_WINDOW} and {bedrock.MAX_WINDOW}")
    return value


# ---- files ---------------------------------------------------------------------------------------

def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def parse_settings(raw, path):
    """The settings object of ``raw`` (None: the file does not exist yet). Raises ``Stop`` for a file that must not be touched."""
    if raw is None:
        return {}
    try:
        data = json.loads(raw.decode("utf-8"))
    except ValueError:
        raise Stop(EXIT_USAGE, f"{path} is not valid JSON; fix it by hand first") from None
    if not isinstance(data, dict) or ("env" in data and not isinstance(data["env"], dict)):
        raise Stop(EXIT_USAGE, f"{path} is not a JSON object with an object env; fix it by hand first")
    return data


def dump(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def write_atomic(path, payload, mode=0o644):
    """Replace ``path`` with ``payload``: old bytes or new bytes, never partial."""
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".usage-guard-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def load_record(path):
    """The revert record's entries, validated. A missing file is an empty record."""
    raw = read_bytes(path)
    if raw is None:
        return []
    try:
        doc = json.loads(raw.decode("utf-8"))
        entries = doc["entries"]
        assert isinstance(entries, list)
        for entry in entries:
            assert isinstance(entry["created_file"], bool)
            for key in entry["keys"]:
                assert isinstance(key["path"], str) and isinstance(key["had_before"], bool) and isinstance(key["removed"], bool)
                key["before"], key["wrote"]  # noqa: B018 - both must be present
    except (ValueError, KeyError, TypeError, AssertionError):
        raise Stop(EXIT_USAGE, f"{path} is not a valid revert record; nothing was changed") from None
    return entries


def test_hook(path):
    """``USAGE_GUARD_TEST_AFTER_BACKUP``: a deterministic crash (``exit``) or concurrent edit (``modify``) probe."""
    mode = os.environ.get("USAGE_GUARD_TEST_AFTER_BACKUP")
    if mode == "exit":
        raise Stop(EXIT_TEST, "USAGE_GUARD_TEST_AFTER_BACKUP=exit")
    if mode == "modify":
        raw = read_bytes(path)
        data = json.loads(raw.decode("utf-8")) if raw else {}
        data["x-test"] = 1
        with open(path, "wb") as f:
            f.write(dump(data))


def write_backup(settings_path, raw):
    """``settings.json.<stamp>.bak`` holding ``raw``, never overwriting a file. Returns its path."""
    stamp = os.environ.get("USAGE_GUARD_TEST_STAMP") or time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    n = 0
    while True:
        path = f"{settings_path}.{stamp}{'-' + str(n) if n else ''}.bak"
        try:
            with open(path, "xb") as f:
                f.write(raw)
            return path
        except FileExistsError:
            n += 1
        except OSError as e:
            raise Stop(EXIT_WRITE, f"cannot write the backup {path}: {e.strerror or e}") from None


# ---- planning ------------------------------------------------------------------------------------

def lookup(data, path):
    """``(present, value)`` of a dotted path (``model`` or ``env.KEY``)."""
    node = data
    for part in path.split("."):
        if not isinstance(node, dict) or part not in node:
            return False, None
        node = node[part]
    return True, node


def assign(data, path, value):
    if value is REMOVE:
        parent = data["env"] if path.startswith("env.") else data
        parent.pop(path.split(".")[-1], None)
    elif path.startswith("env."):
        data.setdefault("env", {})[path[4:]] = value
    else:
        data[path] = value


def wanted(names, values):
    """``[(path, new value or REMOVE)]`` for the selected fixes."""
    out = []
    for fix in names:
        if fix == "cache":
            out += [(f"env.{k}", REMOVE) for k in CACHE_KEYS]
        elif fix == "main-model":
            out.append(("model", values[fix]))
        elif fix == "subagent-model":
            out.append(("env.CLAUDE_CODE_SUBAGENT_MODEL", values[fix]))
        elif fix == "haiku-model":
            out.append(("env.ANTHROPIC_DEFAULT_HAIKU_MODEL", values[fix]))
        else:
            out.append(("env.CLAUDE_CODE_AUTO_COMPACT_WINDOW", str(values[fix])))
    return out


def plan(data, names, values):
    """The keys that would change, as record keys."""
    changes = []
    for path, new in wanted(names, values):
        had, old = lookup(data, path)
        if new is REMOVE and not had:
            continue
        if new is not REMOVE and had and old == new:
            continue
        changes.append({"path": path, "had_before": had, "before": old, "wrote": None if new is REMOVE else new,
                        "removed": new is REMOVE})
    return changes


def show(value):
    return value if isinstance(value, str) else json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def describe(change):
    old = show(change["before"]) if change["had_before"] else "(absent)"
    new = "(removed)" if change["removed"] else show(change["wrote"])
    return f"{change['path']}: {old} -> {new}"


def overrides(names, session):
    """Warnings for fixes that another source overrides (BR-APPLY-8)."""
    out = []

    def warn(key, source):
        out.append(f"warning: {key} is overridden by {source}; this change has no effect until that is removed")
    environ = os.environ
    for fix in names:
        if fix == "cache":
            for k in CACHE_KEYS:
                if bedrock.truthy(environ.get(k)):
                    warn(f"env.{k}", f"{k} in the process env")
        elif fix == "main-model":
            value, source = session.knobs.lookup("ANTHROPIC_MODEL")
            if value:
                warn("model", f"ANTHROPIC_MODEL in {source}")
        else:
            key = {"subagent-model": "CLAUDE_CODE_SUBAGENT_MODEL", "haiku-model": "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                   "autocompact": "CLAUDE_CODE_AUTO_COMPACT_WINDOW"}[fix]
            if environ.get(key):
                warn(f"env.{key}", f"{key} in the process env")
    return out


# ---- the two commands ----------------------------------------------------------------------------

def run(args):
    """``--fix`` or ``--revert``: returns the exit code. ``bedrock.Session``/paths come from the config dir in force."""
    config = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    settings_path = os.path.join(config, bedrock.SETTINGS_NAME)
    record_path = os.path.join(config, RECORD_NAME)
    try:
        if args.revert:
            return revert(settings_path, record_path)
        names, values = parse_fixes(args)
        session = bedrock.Session(config)
        if not session.is_bedrock:
            raise Stop(EXIT_USAGE, f"{config} is not a Bedrock config dir: Bedrock fixes are refused (CLAUDE_CODE_USE_BEDROCK is not set)")
        return fix(args, names, values, session, settings_path, record_path)
    except Stop as stop:
        if stop.args and stop.code != EXIT_TEST:
            print(stop.args[0], file=sys.stderr)
        return stop.code


def refuse_symlink(path):
    if os.path.islink(path):
        raise Stop(EXIT_USAGE, f"{path} is a symlink: refused")


def fix(args, names, values, session, settings_path, record_path):
    refuse_symlink(settings_path)
    raw = read_bytes(settings_path)
    data = parse_settings(raw, settings_path)
    changes = plan(data, names, values)
    if raw is None:
        print(f"{settings_path}: missing, will be created")
    print(f"{settings_path}: {len(changes)} change(s)")
    for change in changes:
        print("  " + describe(change))
    for line in overrides(names, session):
        print(line)
    if "haiku-model" in names and "ANTHROPIC_SMALL_FAST_MODEL" in data.get("env", {}):
        print("note: ANTHROPIC_SMALL_FAST_MODEL is present and left untouched")
    if not changes:
        return 0
    if not args.apply:
        print(f"\n{len(changes)} pending change(s). Re-run with --apply to write them.")
        return 3
    entries = load_record(record_path)
    updated = copy.deepcopy(data)
    for change in changes:
        assign(updated, change["path"], REMOVE if change["removed"] else change["wrote"])
    mode = os.stat(settings_path).st_mode & 0o777 if raw is not None else 0o644
    if raw is not None:
        print(f"backup: {write_backup(settings_path, raw)}")
    test_hook(settings_path)
    if read_bytes(settings_path) != raw:
        raise Stop(EXIT_CONFLICT, f"{settings_path} changed while it was being updated: nothing was written")
    entries.append({"created_file": raw is None, "keys": changes})
    try:
        write_atomic(record_path, dump({"entries": entries}))
        write_atomic(settings_path, dump(updated), mode)
    except OSError as e:
        raise Stop(EXIT_WRITE, f"cannot write: {e.strerror or e}") from None
    print("\nApplied. Restart Claude Code sessions for env changes to take effect; run doctor.py to confirm.")
    return 0


def revert(settings_path, record_path):
    entries = load_record(record_path)
    if not entries:
        print("nothing to revert")
        return 0
    refuse_symlink(settings_path)
    raw = read_bytes(settings_path)
    data = parse_settings(raw, settings_path)
    test_hook(settings_path)
    entry = entries[-1]
    restored, left = [], []
    for key in entry["keys"]:
        present, current = lookup(data, key["path"])
        was_before = (present and key["had_before"] and current == key["before"]) or (not present and not key["had_before"])
        matches_wrote = (not present) if key["removed"] else (present and current == key["wrote"])
        if not (was_before or matches_wrote):
            left.append(key["path"])
            continue
        restored.append(key["path"])
        if not was_before:
            assign(data, key["path"], key["before"] if key["had_before"] else REMOVE)
    if data.get("env") == {} and any(p.startswith("env.") and p in restored for p in (k["path"] for k in entry["keys"])):
        del data["env"]
    if read_bytes(settings_path) != raw:
        raise Stop(EXIT_CONFLICT, f"{settings_path} changed during the revert: nothing was written")
    try:
        if entry["created_file"] and not left and not data:
            if raw is not None:
                os.remove(settings_path)
            print(f"deleted {settings_path} (usage-guard had created it)")
        else:
            write_atomic(settings_path, dump(data), os.stat(settings_path).st_mode & 0o777 if raw is not None else 0o644)
        write_atomic(record_path, dump({"entries": entries[:-1]}))
    except OSError as e:
        raise Stop(EXIT_WRITE, f"cannot write: {e.strerror or e}") from None
    for path in restored:
        print(f"restored: {path}")
    for path in left:
        print(f"left alone: {path} (its value changed since usage-guard wrote it)")
    print(f"{len(restored)} restored, {len(left)} left alone")
    return 0
