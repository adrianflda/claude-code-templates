"""The report's Bedrock section: cache hit ratio, cost by model, before/after deltas and silent swaps.
Read-only and local (BR-REP-8, BR-LOCAL-1). Standard library only."""
import collections
import datetime as dt
import re
from decimal import Decimal

import bedrock

WINDOW_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$")
NO_DATA, NA = "no data", "n/a"
LABEL_W, CELL_W = 24, 16


def parse_window(text):
    """``YYYY-MM-DD..YYYY-MM-DD`` as (start, end) UTC datetimes (end exclusive), else None."""
    m = WINDOW_RE.match(text)
    if not m:
        return None
    try:
        start, end = (dt.datetime.fromisoformat(d).replace(tzinfo=dt.timezone.utc) for d in m.groups())
    except ValueError:
        return None
    return (start, end) if end > start else None


class Stats:
    """Everything the section prints about the calls of one window."""

    def __init__(self, calls, prices):
        self.n = len(calls)
        self.tokens = {k: sum(getattr(c, k) for c in calls) for k in ("input", "cc5", "cc1", "cr", "out")}
        self.hit = bedrock.hit_ratio(calls)
        self.by_model = {}
        self.unpriced = collections.Counter()
        self.priced_n = 0
        self.cost = Decimal(0) if prices.usable else None
        for c in calls:
            key = c.canon or "<none>"
            m = self.by_model.setdefault(key, {"n": 0, "cost": Decimal(0), "priced": True,
                                               "tokens": collections.Counter()})
            m["n"] += 1
            for k in self.tokens:
                m["tokens"][k] += getattr(c, k)
            entry = prices.entry(c.canon)
            if entry is None:
                m["priced"] = False
                if prices.usable:
                    self.unpriced[key] += 1
                continue
            spent = bedrock.call_cost(c, entry)
            m["cost"] += spent
            self.cost += spent
            self.priced_n += 1
        self.per_call = self.cost / self.priced_n if self.cost is not None and self.priced_n else None
        swaps = collections.Counter((c.req_canon, c.canon) for c in calls if c.swapped)
        self.swaps = sorted(swaps.items(), key=lambda kv: (-kv[1], kv[0]))
        self.comparable = sum(1 for c in calls if c.comparable)


def _row(name, cells, delta=None):
    line = f"{name:{LABEL_W}}" + "".join(f"{c:>{CELL_W}}" for c in cells)
    if delta is not None:
        line += f"{delta:>{CELL_W}}"
    return line.rstrip()


def _delta(a, b, fmt):
    return NA if a is None or b is None else fmt(b - a)


def _metrics(labels, stats):
    two = len(stats) == 2

    def line(name, values, delta_of=None, fmt=None):
        delta = None
        if two:
            delta = NA if delta_of is None else _delta(delta_of[0], delta_of[1], fmt)
        return _row(name, values, delta)

    def cells(f):
        return [f(s) if s.n else NO_DATA for s in stats]
    out = [_row("", labels, "delta" if two else None),
           line("calls", cells(lambda s: str(s.n)), [s.n or None for s in stats], lambda d: f"{d:+d}")]
    for name, key in (("input tokens", "input"), ("cache_creation 5m", "cc5"), ("cache_creation 1h", "cc1"),
                      ("cache_read tokens", "cr"), ("output tokens", "out")):
        out.append(line(name, cells(lambda s, k=key: f"{s.tokens[k]:,}"),
                        [s.tokens[key] if s.n else None for s in stats], lambda d: f"{d:+,}"))
    out.append(line("cache hit ratio", [bedrock.percent(s.hit) if s.hit is not None else NA for s in stats],
                    [s.hit for s in stats], lambda d: f"{(d * 100).quantize(Decimal('0.1')):+} pp"))
    out.append(line("cost (priced)", cells(lambda s: NA if s.cost is None else bedrock.money(s.cost)),
                    [s.cost if s.n else None for s in stats], lambda d: bedrock.money(d, True)))
    out.append(line("cost per priced call",
                    cells(lambda s: bedrock.money(s.per_call) if s.per_call is not None else NA),
                    [s.per_call for s in stats], lambda d: bedrock.money(d, True)))
    return out


def _swaps(labels, stats):
    out = ["", "== model swaps (requested vs served, main calls) =="]
    for label, s in zip(labels, stats):
        prefix = f"{label}: " if len(stats) > 1 else ""
        if not s.swaps:
            out.append(f"{prefix}no swaps")
            continue
        if prefix:
            out.append(prefix.rstrip())
        out.append(f"  {'requested':26}{'served':26}{'calls':>6}{'share':>8}")
        for (req, served), n in s.swaps:
            out.append(f"  {req:26}{served:26}{n:6d}{bedrock.percent(Decimal(n) / s.comparable):>8}")
    return out


def _by_model(labels, stats):
    out = ["", "== tokens by model =="]
    for label, s in zip(labels, stats):
        if len(stats) > 1:
            out.append(f"{label}:")
        out.append(f"  {'model':26}{'calls':>6}{'input':>12}{'cc 5m':>10}{'cc 1h':>10}{'cache_read':>12}{'output':>10}")
        for model, m in sorted(s.by_model.items()):
            t = m["tokens"]
            out.append(f"  {model:26}{m['n']:6d}{t['input']:12,}{t['cc5']:10,}{t['cc1']:10,}{t['cr']:12,}{t['out']:10,}")
    out += ["", "== cost by model (calls, cost, share of the priced total) =="]
    out.append(f"{'model':{LABEL_W}}" + "".join(f"{label:>{CELL_W + 8}}" for label in labels))
    for model in sorted({k for s in stats for k in s.by_model}):
        cells = []
        for s in stats:
            m = s.by_model.get(model)
            if m is None:
                cells.append("-")
            elif s.cost is None or not m["priced"]:
                cells.append(f"{m['n']} unpriced")
            else:
                cells.append(f"{m['n']} {bedrock.money(m['cost'])} {bedrock.percent(m['cost'] / s.cost) if s.cost else NA}")
        out.append(f"{model:{LABEL_W}}" + "".join(f"{c:>{CELL_W + 8}}" for c in cells))
    return out


def _unpriced(labels, stats):
    models = sorted({k for s in stats for k in s.unpriced})
    if not models:
        return []
    many = len(stats) > 1
    out = ["", "== unpriced (not in the price file, excluded from every cost total) =="]
    for model in models:
        out.append(f"{model}  " + ", ".join((f"{label} " if many else "") + f"{s.unpriced[model]} call(s)"
                                            for label, s in zip(labels, stats)))
    out.append("excluded " + ", ".join((f"{label} " if many else "") + f"{sum(s.unpriced.values())} unpriced call(s)"
                                       for label, s in zip(labels, stats)) + " from the cost totals")
    return out


def render(sessions, logs, prices, windows):
    """Lines of the section. ``sessions`` are the given ``bedrock.Session``s, ``windows`` is
    ``[(label, calls)]``: one ``window``, or ``before`` and ``after``."""
    out = ["", "== bedrock =="]
    for s in sessions:
        out.append(f"bedrock: {s.source} {s.config}" if s.is_bedrock else f"bedrock: not detected {s.config}")
        if s.settings.error:
            out.append(f"settings unreadable: {s.settings.path}")
    if not prices.usable:
        out.append(f"prices: unusable ({prices.reason})")
    elif prices.unverified:
        out.append(f"prices unverified (as_of {prices.as_of}, file {prices.path})")
    if logs.malformed:
        out.append(f"skipped {logs.malformed} malformed line(s)")
    if logs.synthetic:
        out.append(f"excluded {logs.synthetic} synthetic line(s)")
    out += [f"unreadable: {path} (skipped)" for path in logs.unreadable]
    labels = [label for label, _ in windows]
    stats = [Stats(calls, prices) for _, calls in windows]
    return out + [""] + _metrics(labels, stats) + _swaps(labels, stats) + _by_model(labels, stats) + _unpriced(labels, stats)
