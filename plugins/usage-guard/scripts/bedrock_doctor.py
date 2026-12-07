"""Doctor rows for a Bedrock session. Added to the doctor's report only while Bedrock is detected
(BR-DET-2). Read-only: it never creates, edits or deletes a file (BR-DOC-RO). Standard library only:
no network, no subprocess, no AWS call (BR-LOCAL-1)."""
import collections
import datetime as dt
import re
from decimal import Decimal

import bedrock

TIERS = {"OPUS": "opus", "SONNET": "sonnet", "HAIKU": "haiku", "FABLE": "fable"}
HIT_RATIO = Decimal("0.8")
SWAP_FIX_NO_ROUTING = "set a main model that the account serves (no routing id available)"
ROUTING_UNAVAILABLE = "routing unavailable (price file unusable)"
ALIAS_SLOTS = {"sonnet": "ANTHROPIC_DEFAULT_SONNET_MODEL", "haiku": "ANTHROPIC_DEFAULT_HAIKU_MODEL",
               "opus": "ANTHROPIC_DEFAULT_OPUS_MODEL", "fable": "ANTHROPIC_DEFAULT_FABLE_MODEL"}


def day_text(days):
    return "1 day" if days == 1 else f"{days} days"


class Context:
    """What every row needs: the session, the knobs, the price file and the calls of the window."""

    def __init__(self, session, days):
        self.session, self.knobs, self.days = session, session.knobs, days
        self.prices = bedrock.load_prices()
        self.logs = bedrock.SessionLogs([session.config])
        end = bedrock.now()
        self.calls = bedrock.window_calls(self.logs.calls, end - dt.timedelta(days=days), end, True)

    def saving(self, compute, note=""):
        """The ``saving:`` text: ``compute(calls)`` returns (dollars, unpriced call count)."""
        if not self.prices.usable:
            return "not estimable (price file unusable)"
        if not self.calls:
            return f"not estimable (no calls in the last {day_text(self.days)})"
        dollars, unpriced = compute(self.calls)
        text = f"{bedrock.money(dollars)} over {day_text(self.days)} ({bedrock.money(dollars / self.days)}/day){note}"
        return text + (f" ({unpriced} unpriced call(s) excluded)" if unpriced else "")


def _cache_row(rep, ctx):
    knobs = ctx.knobs
    if knobs.truthy("DISABLE_PROMPT_CACHING"):
        detail, families = f"DISABLE_PROMPT_CACHING={knobs.get('DISABLE_PROMPT_CACHING')} (all models)", None
    else:
        tiers = [(name, tier) for name, tier in TIERS.items() if knobs.truthy(f"DISABLE_PROMPT_CACHING_{name}")]
        if not tiers:
            rep.add("PASS", "bedrock-cache", "prompt caching is not disabled")
            return
        detail = ", ".join(f"DISABLE_PROMPT_CACHING_{n}={knobs.get('DISABLE_PROMPT_CACHING_' + n)}" for n, _ in tiers)
        families = {tier for _, tier in tiers}
        detail += f" (tiers: {', '.join(sorted(families))})"

    def estimate(calls):
        total, unpriced = Decimal(0), 0
        for c in calls:
            if families is not None and c.family not in families:
                continue
            entry = ctx.prices.entry(c.canon)
            if entry is None:
                unpriced += 1
                continue
            total += (c.input + c.cc) * HIT_RATIO * (entry["input"] - entry["cache_read"]) / bedrock.MILLION
        return total, unpriced
    rep.add("WARN", "bedrock-cache", detail, "unset it, or run apply.py --fix cache",
            risk="none - prompt caching only lowers the cost of repeated input",
            saving=ctx.saving(estimate, f" (assumed hit ratio {HIT_RATIO})"))


def _resolved_main(ctx):
    value = ctx.knobs.get("ANTHROPIC_MODEL")
    if value:
        return value
    model = ctx.session.settings.data.get("model")
    return model if isinstance(model, str) and model else None


def _main_row(rep, ctx):
    model = _resolved_main(ctx)
    if model is None:
        rep.add("INFO", "bedrock-main-model", "unset (no main model chosen; nothing to check)")
        return
    canon, fam = bedrock.canonical(model), bedrock.family(model)
    alias = canon if canon in bedrock.ALIASES else None
    matching = [c for c in ctx.calls if c.comparable and (c.req_canon == canon or (alias and bedrock.family(c.req_canon) == alias))]
    swapped = [c for c in matching if c.swapped]
    if swapped and len(swapped) * 2 >= len(matching):
        pairs = collections.Counter((c.req_canon, c.canon) for c in swapped)
        (requested, served), k = sorted(pairs.items(), key=lambda kv: (-kv[1], kv[0][1], kv[0][0]))[0]
        routing = ctx.prices.routing
        detail = f"requested {requested}, served {served} ({k} of {len(matching)} calls"
        if ctx.prices.usable:
            detail += f", preferred {bedrock.canonical(routing['main_preferred'])}"
            fallback = routing["main_fallback"]
            fix = (f"none: the account does not serve {requested} either" if bedrock.canonical(fallback) == requested
                   else f"--fix main-model --main-model {fallback}")
        else:
            fix = SWAP_FIX_NO_ROUTING
        detail += ")"
        if len(swapped) > k:
            detail += f" + {len(swapped) - k} more swapped call(s)"
        rep.add("WARN", "bedrock-main-model", detail, fix, risk="none - the requested model is not what answers",
                saving="none claimed")
    elif swapped:
        rep.add("INFO", "bedrock-main-model", f"occasional swaps: {len(swapped)} of {len(matching)} calls ({model})")
    elif fam == "unknown":
        rep.add("INFO", "bedrock-main-model", f"{model}: family unknown: not classified")
    elif fam not in bedrock.OPUS_TIER:
        rep.add("INFO", "bedrock-main-model", f"{model}: below Opus-tier: not changed")
    elif fam == "fable" and not matching:
        rep.add("INFO", "bedrock-main-model", f"{model}: availability not verified: no comparable calls in the window")
    else:
        rep.add("PASS", "bedrock-main-model", f"{model}: requested model answers ({len(matching)} comparable call(s), no swap)")


def _subagent_row(rep, ctx):
    value = ctx.knobs.get("CLAUDE_CODE_SUBAGENT_MODEL")
    if not ctx.prices.usable:
        rep.add("INFO", "bedrock-subagent-model", ROUTING_UNAVAILABLE)
        return
    fam = bedrock.family(value) if value else None
    target = ctx.prices.routing["subagent"]
    if value is None:
        rep.add("INFO", "bedrock-subagent-model", "unset")
    elif fam == "unknown":
        rep.add("INFO", "bedrock-subagent-model", f"{value}: family unknown: not classified")
    elif fam == bedrock.family(target):
        rep.add("PASS", "bedrock-subagent-model", f"{value}: same family as the routing subagent model")
    elif fam == "haiku":
        rep.add("INFO", "bedrock-subagent-model", f"{value}: cheaper tier than routing.subagent")
    elif fam in bedrock.OPUS_TIER:
        goal = ctx.prices.entry(target)

        def estimate(calls):
            total, unpriced = Decimal(0), 0
            for c in calls:
                if not c.sub or c.family not in bedrock.OPUS_TIER:
                    continue
                own = ctx.prices.entry(c.canon)
                if own is None or goal is None:
                    unpriced += 1
                    continue
                total += bedrock.call_cost(c, own) - bedrock.call_cost(c, goal)
            return total, unpriced
        rep.add("WARN", "bedrock-subagent-model", f"{value}: subagents run on the {fam} tier",
                f"--fix subagent-model --subagent-model {target}", risk="low - subagents answer with a smaller model",
                saving=ctx.saving(estimate))
    else:
        rep.add("INFO", "bedrock-subagent-model", f"{value}: family {fam}")


def _small_row(rep, ctx):
    primary, legacy = ctx.knobs.get("ANTHROPIC_DEFAULT_HAIKU_MODEL"), ctx.knobs.get("ANTHROPIC_SMALL_FAST_MODEL")
    if not ctx.prices.usable:
        rep.add("INFO", "bedrock-small-model", ROUTING_UNAVAILABLE)
        return
    value = primary or legacy
    note = f"; ANTHROPIC_SMALL_FAST_MODEL is deprecated (set to {legacy})" if legacy and primary else ""
    wanted = ctx.prices.routing["haiku"]
    fix = f"--fix haiku-model --haiku-model {wanted}"
    if value is None:
        rep.add("INFO", "bedrock-small-model", "unset (background functionality uses the Haiku slot; "
                "which model serves it while unset is not verified)")
    elif bedrock.family(value) != "haiku":
        rep.add("INFO", "bedrock-small-model", f"{value}: not a Haiku id{note}")
    elif not primary:
        rep.add("WARN", "bedrock-small-model", f"ANTHROPIC_SMALL_FAST_MODEL={legacy}: deprecated key", fix,
                risk="low - same slot, newer key", saving="none claimed")
    elif bedrock.canonical(value) == bedrock.canonical(wanted):
        rep.add("PASS", "bedrock-small-model", f"{value}{note}")
    else:
        rep.add("WARN", "bedrock-small-model", f"{value}: not the routing Haiku model{note}", fix,
                risk="low - another Haiku generation may behave differently", saving="none claimed")


def _alias_row(rep, ctx):
    used = set()
    for value in (ctx.knobs.get("CLAUDE_CODE_SUBAGENT_MODEL"), _resolved_main(ctx)):
        alias = bedrock.canonical(value) if value else None
        if alias in ALIAS_SLOTS and not ctx.knobs.get(ALIAS_SLOTS[alias]):
            used.add(alias)
    if used:
        rep.add("INFO", "bedrock-alias", f"alias {', '.join(sorted(used))} resolves to the built-in model: access must be "
                "enabled in the AWS account, usage-guard does not check it (pin an id with "
                + ", ".join(ALIAS_SLOTS[a] for a in sorted(used)) + ")")


def _int(text):
    try:
        return int(str(text).strip())
    except ValueError:
        return None


def parse_window(text):
    """``300000``, ``300k`` or ``1M`` as an integer, else None."""
    m = re.fullmatch(r"(\d+)([km]?)", str(text).strip().lower())
    return int(m.group(1)) * {"": 1, "k": 1000, "m": 1000000}[m.group(2)] if m else None


def _compact_row(rep, ctx):
    raw = ctx.knobs.get("CLAUDE_CODE_AUTO_COMPACT_WINDOW")
    target = ctx.prices.autocompact_target()
    value = parse_window(raw) if raw else None
    shown = f"CLAUDE_CODE_AUTO_COMPACT_WINDOW={raw}" if raw else "CLAUDE_CODE_AUTO_COMPACT_WINDOW unset"
    if value is not None and bedrock.MIN_WINDOW <= value <= target:
        rep.add("PASS", "bedrock-autocompact", f"{shown} (target at most {target})")
    else:
        rep.add("WARN", "bedrock-autocompact", f"{shown}: outside {bedrock.MIN_WINDOW} to {target}",
                f"--fix autocompact --autocompact-window {target}",
                risk="low - earlier compaction loses detail from long sessions", saving="none claimed")


def _knob_rows(rep, ctx):
    cap = ctx.knobs.get("CLAUDE_CODE_MAX_OUTPUT_TOKENS")
    if cap:
        rep.add("INFO", "bedrock-output-cap", f"CLAUDE_CODE_MAX_OUTPUT_TOKENS={cap}: a lower cap can truncate answers; "
                "usage-guard does not change it")
    budget = ctx.knobs.get("MAX_THINKING_TOKENS")
    if budget == "0" or ctx.session.settings.data.get("alwaysThinkingEnabled") is False:
        rep.add("INFO", "bedrock-thinking", "thinking is off: cheaper, lower quality, not touched")
    if budget and (_int(budget) or 0) > 0:
        rep.add("INFO", "bedrock-thinking", f"MAX_THINKING_TOKENS={budget}: adaptive-reasoning models ignore nonzero "
                "budgets; effort is the control")


def add_rows(rep, session, days):
    """Append the ``bedrock-*`` rows for ``session`` (a ``bedrock.Session``) to the doctor's ``rep``."""
    rep.add("INFO", "bedrock", f"Bedrock session detected via {session.source} (config dir {session.config})")
    if session.settings.error:
        rep.add("WARN", "bedrock-settings", f"{session.settings.path}: {session.settings.error}", "repair the file",
                risk="none - checks are incomplete", saving="none claimed")
    ctx = Context(session, days)
    prices = ctx.prices
    if not prices.usable:
        rep.add("WARN", "bedrock-prices", f"{prices.path}: {prices.reason}", f"repair or restore the price file {prices.path}",
                risk="none - estimates only", saving="none claimed")
    elif prices.unverified:
        rep.add("INFO", "bedrock-prices", f"prices unverified (as_of {prices.as_of}, file {prices.path})")
    _cache_row(rep, ctx)
    _main_row(rep, ctx)
    _subagent_row(rep, ctx)
    _small_row(rep, ctx)
    _alias_row(rep, ctx)
    _knob_rows(rep, ctx)
    _compact_row(rep, ctx)
    parts = []
    if ctx.logs.malformed:
        parts.append(f"skipped {ctx.logs.malformed} malformed line(s)")
    if ctx.logs.synthetic:
        parts.append(f"excluded {ctx.logs.synthetic} synthetic line(s)")
    if parts:
        rep.add("INFO", "bedrock-transcripts", ", ".join(parts))
