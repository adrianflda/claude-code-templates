"""Bedrock support for usage-guard, shared by the doctor, the report and the applier.

Pure local logic: knob lookup (process env first, then ``settings.json`` env), Bedrock
detection, model-id canonicalization and families, the price file, transcript parsing
and cost arithmetic. Standard library only: no network, no subprocess, no AWS call
(BR-LOCAL-1, BR-LOCAL-5). Money is computed in ``Decimal`` so the printed figures are
exact and rounded half away from zero.
"""
import datetime as dt
import glob
import json
import os
import re
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Optional

TRUTHY = ("1", "true")
OPUS_TIER = ("opus", "fable", "mythos")
ALIASES = ("opus", "fable", "mythos", "sonnet", "haiku")
SETTINGS_NAME = "settings.json"
PROCESS_ENV = "process env"
SETTINGS_ENV = "settings.env"


def truthy(value):
    return value is not None and str(value).lower() in TRUTHY


class Settings:
    """``settings.json`` of one config dir. ``error`` is set when the file is unreadable,
    not a JSON object, or has an ``env`` that is not an object; ``data`` is then empty."""

    def __init__(self, config):
        self.path = os.path.join(config, SETTINGS_NAME)
        self.data, self.error = {}, None
        try:
            with open(self.path, "rb") as f:
                raw = f.read()
        except FileNotFoundError:
            return
        except OSError as e:
            self.error = f"unreadable: {e.strerror or e}"
            return
        try:
            # Decoding here, not in open(): bytes that are not UTF-8 raise UnicodeDecodeError
            # (a ValueError), so they become the same WARN row as any other invalid JSON.
            data = json.loads(raw.decode("utf-8"))
        except ValueError:
            self.error = "not valid JSON"
            return
        if not isinstance(data, dict):
            self.error = "not a JSON object"
        elif data.get("env") is not None and not isinstance(data.get("env"), dict):
            self.error = "env is not an object"
        else:
            self.data = data

    @property
    def env(self):
        return self.data.get("env") or {}


class Knobs:
    """The knob source rule: a non-empty process env value wins over the settings ``env`` block."""

    def __init__(self, settings, environ=None):
        self.settings = settings
        self.environ = os.environ if environ is None else environ

    def lookup(self, name):
        """``(value as str, source)`` or ``(None, None)`` when unset or empty."""
        v = self.environ.get(name)
        if v:
            return v, PROCESS_ENV
        v = self.settings.env.get(name)
        if v is not None and str(v) != "":
            return str(v), SETTINGS_ENV
        return None, None

    def get(self, name):
        return self.lookup(name)[0]

    def truthy(self, name):
        return truthy(self.get(name))


class Session:
    """What is known about one config dir: where it is, its settings and knobs, and whether it is Bedrock."""

    def __init__(self, config, environ=None):
        self.config = config
        self.settings = Settings(config)
        self.knobs = Knobs(self.settings, environ)
        value, source = self.knobs.lookup("CLAUDE_CODE_USE_BEDROCK")
        self.source = source if truthy(value) else None

    @property
    def is_bedrock(self):
        return self.source is not None


# ---- model ids ---------------------------------------------------------------------------------

REGION_PREFIXES = ("us.", "eu.", "apac.", "global.", "us-gov.")


def canonical(model):
    """Canonical model id (glossary): lowercase, no ``[...]`` suffix, no region or ``anthropic.``
    prefix, no ``-vN:N`` and no ``-YYYYMMDD``. None for ``<synthetic>``, empty or non-string."""
    if not isinstance(model, str):
        return None
    s = model.lower()
    if s.strip() in ("", "<synthetic>"):
        return None
    s = re.sub(r"\[[^\]]*\]$", "", s)
    for prefix in REGION_PREFIXES:
        if s.startswith(prefix):
            s = s[len(prefix):]
            break
    if s.startswith("anthropic."):
        s = s[len("anthropic."):]
    s = re.sub(r"-v\d+:\d+$", "", s)
    s = re.sub(r"-\d{8}$", "", s)
    return s or None


def family(model):
    """Family of a model string: the word after ``claude-`` (must start with a letter), the alias
    itself for a bare alias, else ``unknown``."""
    canon = canonical(model)
    if canon is None:
        return "unknown"
    if canon in ALIASES:
        return canon
    m = re.match(r"claude-([a-z][^-]*)(-|$)", canon)
    return m.group(1) if m else "unknown"


def is_opus_tier(model):
    return family(model) in OPUS_TIER


# ---- price file ----------------------------------------------------------------------------------

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHIPPED_PRICES = os.path.join(PLUGIN_ROOT, "bedrock-prices.json")
PRICE_FIELDS = ("input", "cache_write_5m", "cache_write_1h", "cache_read", "output")
ROUTING_FAMILIES = {"main_preferred": OPUS_TIER, "main_fallback": OPUS_TIER, "subagent": ("sonnet",), "haiku": ("haiku",)}
DEFAULT_AUTOCOMPACT = 300000
MIN_WINDOW, MAX_WINDOW = 100000, 1000000
MILLION = Decimal(1000000)


def _number(value):
    """A non-negative JSON number as ``Decimal``, else None (a boolean is not a number)."""
    if isinstance(value, bool) or not isinstance(value, (int, Decimal)):
        return None
    return Decimal(value) if value >= 0 else None


def _validate(doc):
    """The first defect of a parsed price file as text, or None. The whole file is checked (BR-PRICE-4)."""
    if not isinstance(doc, dict):
        return "not a JSON object"
    if doc.get("schema") != 1 or isinstance(doc.get("schema"), bool):
        return "schema is not 1"
    for key in ("as_of", "source"):
        if not isinstance(doc.get(key), str) or not doc[key]:
            return f"{key} missing"
    models, routing = doc.get("models"), doc.get("routing")
    if not isinstance(models, dict):
        return "models missing"
    if not isinstance(routing, dict):
        return "routing missing"
    for key, entry in models.items():
        if canonical(key) != key:
            return f"models key {key} is not canonical"
        if not isinstance(entry, dict):
            return f"models.{key} is not an object"
        if not isinstance(entry.get("verified"), bool):
            return f"models.{key}.verified is not a boolean"
        for field in PRICE_FIELDS:
            if _number(entry.get(field)) is None:
                return f"models.{key}.{field} is missing, not a number or negative"
    for key, families in ROUTING_FAMILIES.items():
        if not isinstance(routing.get(key), str) or not routing[key]:
            return f"routing.{key} missing"
        if family(routing[key]) not in families:
            return f"routing.{key} family is {family(routing[key])}, expected {' or '.join(families)}"
    window = routing.get("autocompact_window", DEFAULT_AUTOCOMPACT)
    if isinstance(window, bool) or not isinstance(window, int) or not MIN_WINDOW <= window <= MAX_WINDOW:
        return f"routing.autocompact_window must be an integer from {MIN_WINDOW} to {MAX_WINDOW}"
    return None


class Prices:
    """The price file in force. When it is unusable (``usable`` False, ``reason`` set) every lookup is empty."""

    def __init__(self, path, doc=None, reason=None):
        self.path, self.reason = path, reason
        self.usable = reason is None
        self.as_of = doc["as_of"] if self.usable else None
        self.routing = dict(doc["routing"]) if self.usable else {}
        self._models = ({k: {f: _number(v[f]) for f in PRICE_FIELDS} for k, v in doc["models"].items()}
                        if self.usable else {})
        self.unverified = self.usable and any(not v["verified"] for v in doc["models"].values())

    def entry(self, model):
        """Prices of the entry whose key equals the canonical id of ``model`` exactly, else None."""
        canon = canonical(model)
        return self._models.get(canon) if canon else None

    def autocompact_target(self):
        return self.routing.get("autocompact_window", DEFAULT_AUTOCOMPACT)


def load_prices(environ=None):
    """Load and validate the price file named by ``USAGE_GUARD_PRICES`` (shipped file when unset or empty)."""
    environ = os.environ if environ is None else environ
    path = environ.get("USAGE_GUARD_PRICES") or SHIPPED_PRICES
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.loads(f.read(), parse_float=Decimal)
    except OSError as e:
        return Prices(path, reason=f"unreadable: {e.strerror or e}")
    except ValueError:
        return Prices(path, reason="not valid JSON")
    reason = _validate(doc)
    return Prices(path, doc if reason is None else None, reason)


# ---- calls read from the local session logs ------------------------------------------------------

TIME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$")
SYNTHETIC = "<synthetic>"


def parse_time(text):
    """An ISO 8601 date-time with ``Z`` or a numeric offset (fraction optional) as an aware datetime, else None."""
    m = TIME_RE.match(text) if isinstance(text, str) else None
    if not m:
        return None
    day, clock, frac, zone = m.groups()
    zone = "+00:00" if zone == "Z" else (zone if ":" in zone else zone[:3] + ":" + zone[3:])
    try:
        return dt.datetime.fromisoformat(f"{day}T{clock}.{(frac or '0')[:6].ljust(6, '0')}{zone}")
    except ValueError:
        return None


def now(environ=None):
    """The clock: ``USAGE_GUARD_NOW`` when it parses, else the wall clock (UTC)."""
    environ = os.environ if environ is None else environ
    return parse_time(environ.get("USAGE_GUARD_NOW", "")) or dt.datetime.now(dt.timezone.utc)


def _count(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


@dataclass(frozen=True)
class Call:
    """One deduplicated API call. ``canon``/``req_canon`` are canonical ids (None when absent)."""
    time: dt.datetime
    canon: Optional[str]
    family: str
    req_canon: Optional[str]
    sub: bool
    input: int
    cc: int
    cc5: int
    cc1: int
    cr: int
    out: int

    @property
    def comparable(self):
        return not self.sub and self.canon is not None and self.req_canon is not None

    @property
    def swapped(self):
        return self.comparable and self.canon != self.req_canon


def _call_from(d, when):
    m, u = d["message"], d["message"]["usage"]
    cc = _count(u.get("cache_creation_input_tokens"))
    split = u.get("cache_creation")
    if isinstance(split, dict) and ("ephemeral_5m_input_tokens" in split or "ephemeral_1h_input_tokens" in split):
        cc5, cc1 = _count(split.get("ephemeral_5m_input_tokens")), _count(split.get("ephemeral_1h_input_tokens"))
        cc = cc or cc5 + cc1
    else:
        cc5, cc1 = cc, 0
    return Call(when, canonical(m.get("model")), family(m.get("model")), canonical(d.get("requestedModel")),
                d.get("isSidechain") is True, _count(u.get("input_tokens")), cc, cc5, cc1,
                _count(u.get("cache_read_input_tokens")), _count(u.get("output_tokens")))


class SessionLogs:
    """Every call under the ``projects/`` of the given config dirs, deduplicated across all of them.
    ``malformed`` and ``synthetic`` count lines (not calls); ``unreadable`` lists the files skipped."""

    def __init__(self, configs):
        self.malformed, self.synthetic, self.unreadable = 0, 0, []
        kept, order, solo = {}, [], 0
        for config in configs:
            for path in sorted(glob.glob(os.path.join(config, "projects", "**", "*.jsonl"), recursive=True)):
                try:
                    with open(path, encoding="utf-8", errors="replace") as f:
                        lines = f.read().split("\n")  # not splitlines(): it also splits on U+2028, VT, FF, FS ...
                except OSError:
                    self.unreadable.append(path)
                    continue
                for text in lines:
                    if not text.strip():
                        continue
                    try:
                        d = json.loads(text)
                    except ValueError:
                        self.malformed += 1
                        continue
                    msg = d.get("message") if isinstance(d, dict) else None
                    if not isinstance(msg, dict) or d.get("type") != "assistant" or not isinstance(msg.get("usage"), dict):
                        continue
                    if msg.get("model") == SYNTHETIC:
                        self.synthetic += 1
                        continue
                    when = parse_time(d.get("timestamp"))
                    if when is None:
                        self.malformed += 1
                        continue
                    call = _call_from(d, when)
                    key = d.get("requestId") or msg.get("id")
                    if not key:
                        solo += 1
                        key = ("solo", solo)
                    if key not in kept:
                        order.append(key)
                    if key not in kept or call.out >= kept[key].out:
                        kept[key] = call
        self.calls = [kept[k] for k in order]


def window_calls(calls, start, end, inclusive_end):
    return [c for c in calls if start <= c.time and (c.time <= end if inclusive_end else c.time < end)]


# ---- money ---------------------------------------------------------------------------------------

def call_cost(call, entry):
    """Dollars for one call at ``entry`` (a price dict of Decimals), or None when there is no entry."""
    if entry is None:
        return None
    return (call.input * entry["input"] + call.cc5 * entry["cache_write_5m"] + call.cc1 * entry["cache_write_1h"]
            + call.cr * entry["cache_read"] + call.out * entry["output"]) / MILLION


def money(value, signed=False):
    """``$1.2346`` with 4 decimals, half away from zero; ``signed`` adds ``+`` or ``-``."""
    q = abs(value).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    sign = "-" if value < 0 and q else "+" if signed else ""
    return f"{sign}${q}"


def percent(ratio):
    return f"{(ratio * 100).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP)}%"


def hit_ratio(calls):
    """cache_read / (cache_read + cache_creation + input) over the calls, or None when the denominator is 0."""
    den = sum(c.cr + c.cc + c.input for c in calls)
    return Decimal(sum(c.cr for c in calls)) / Decimal(den) if den else None
