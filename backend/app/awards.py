"""Mini-league season awards and "did you know?" facts.

Pure functions over data the router fetches from the public FPL API: each
member's history, transfers and per-GW picks, plus every GW's live points.
Awards are computed up to a gameweek, so the router can compare this GW's
holders with last GW's to show who took an award from whom.
"""

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

CHIP_NAMES = {
    "bboost": "Bench Boost",
    "3xc": "Triple Captain",
    "freehit": "Free Hit",
    "wildcard": "Wildcard",
    "manager": "Assistant Manager",
}


@dataclass
class Member:
    entry: int
    entry_name: str
    player_name: str
    history: dict[str, Any]
    transfers: list[dict[str, Any]] = field(default_factory=list)
    picks: dict[int, dict[str, Any]] = field(default_factory=dict)  # gw -> picks payload


def _pts(live: dict[int, dict[int, dict]], gw: int, element: int) -> int:
    return (live.get(gw, {}).get(element) or {}).get("total_points", 0) or 0


def _mins(live: dict[int, dict[int, dict]], gw: int, element: int) -> int:
    return (live.get(gw, {}).get(element) or {}).get("minutes", 0) or 0


def captain_return(picks: dict, live: dict, gw: int) -> tuple[int, int, int] | None:
    """(element, points incl. multiplier, multiplier) for a GW's captain; the
    vice stands in when the captain didn't play."""
    ps = picks.get("picks", [])
    cap = next((p for p in ps if p.get("is_captain")), None)
    if cap is None:
        return None
    mult = max(cap.get("multiplier") or 2, 2)
    vice = next((p for p in ps if p.get("is_vice_captain")), None)
    chosen = cap
    if live.get(gw) and _mins(live, gw, cap["element"]) == 0 and vice:
        if _mins(live, gw, vice["element"]) > 0:
            chosen = vice
    return chosen["element"], _pts(live, gw, chosen["element"]) * mult, mult


@dataclass
class _Stats:
    """One member's season numbers up to a gameweek."""

    m: Member
    gws: list[int]
    net: dict[int, int]
    total: dict[int, int]
    chip: dict[int, str]
    captains: dict[int, tuple[int, int, int]]
    bench_total: int
    benched: list[tuple[int, int, int]]  # (points, element, gw)
    hits: int
    autosubs: int
    swaps: list[tuple[int, int, int, int, int, int]]  # (gain, in, out, in pts, out pts, gw)


def _stats(m: Member, live: dict, upto: int) -> _Stats:
    rows = {g["event"]: g for g in m.history.get("current", []) if g["event"] <= upto}
    gws = sorted(rows)
    chip = {c["event"]: c["name"] for c in m.history.get("chips", []) if c["event"] <= upto}
    captains, benched, autosubs = {}, [], 0
    for gw in gws:
        pk = m.picks.get(gw)
        if not pk:
            continue
        if (c := captain_return(pk, live, gw)) is not None:
            captains[gw] = c
        subbed_in = {s["element_in"] for s in pk.get("automatic_subs", [])}
        autosubs += len(subbed_in)
        for p in pk.get("picks", []):
            if p.get("multiplier") == 0 and p["element"] not in subbed_in:
                benched.append((_pts(live, gw, p["element"]), p["element"], gw))
    swaps = []
    for t in m.transfers:
        gw = t.get("event")
        if gw is None or gw > upto or gw not in live:
            continue
        pin, pout = _pts(live, gw, t["element_in"]), _pts(live, gw, t["element_out"])
        swaps.append((pin - pout, t["element_in"], t["element_out"], pin, pout, gw))
    return _Stats(
        m=m,
        gws=gws,
        net={g: r["points"] - (r.get("event_transfers_cost") or 0) for g, r in rows.items()},
        total={g: r["total_points"] for g, r in rows.items()},
        chip=chip,
        captains=captains,
        bench_total=sum(r.get("points_on_bench") or 0 for r in rows.values()),
        benched=benched,
        hits=sum(r.get("event_transfers_cost") or 0 for r in rows.values()),
        autosubs=autosubs,
        swaps=swaps,
    )


def _best(
    stats: list[_Stats],
    score: Callable[[_Stats], Any],
    *,
    lowest: bool = False,
) -> tuple[Any, list[_Stats]]:
    """Best value of score() and every member sharing it (None scores skipped)."""
    scored = [(score(s), s) for s in stats]
    scored = [(v, s) for v, s in scored if v is not None]
    if not scored:
        return None, []
    key = (lambda v: v[0]) if isinstance(scored[0][0], tuple) else (lambda v: v)
    vals = [key(v) for v, _ in scored]
    target = min(vals) if lowest else max(vals)
    winners = [(v, s) for v, s in scored if key(v) == target]
    return winners[0][0], [s for _, s in winners]


def build_awards(
    members: list[Member],
    live: dict[int, dict[int, dict]],
    names: dict[int, str],
    upto: int,
    gw_averages: dict[int, int] | None = None,
    prices: "Prices | None" = None,  # noqa: UP037 (defined below)
) -> list[dict[str, Any]]:
    """Season awards up to gameweek `upto`. Each award lists every tied
    winner, with a per-winner detail line. Awards nobody qualifies for
    (e.g. no one took a hit) are left out."""
    stats = [s for s in (_stats(m, live, upto) for m in members) if s.gws]
    if not stats:
        return []
    name = lambda el: names.get(el) or f"#{el}"  # noqa: E731
    gws = sorted({g for s in stats for g in s.gws})
    awards: list[dict[str, Any]] = []

    def add(key, emoji, title, blurb, value, winners, detail):
        if not winners:
            return
        awards.append(
            {
                "key": key,
                "emoji": emoji,
                "title": title,
                "blurb": blurb,
                "value": value,
                "winners": [
                    {
                        "entry": s.m.entry,
                        "player_name": s.m.player_name,
                        "entry_name": s.m.entry_name,
                        "detail": detail(s),
                    }
                    for s in winners
                ],
            }
        )

    def chip_note(s, gw):
        c = s.chip.get(gw)
        return f" · {CHIP_NAMES.get(c, c)}" if c else ""

    def week(s, pts):
        """'GW{n} · chip' for the first GW this member scored `pts` net."""
        g = next(g for g in s.gws if s.net[g] == pts)
        return f"GW{g}{chip_note(s, g)}"

    # --- big weeks ----------------------------------------------------------
    v, w = _best(stats, lambda s: max(s.net.values()))
    add(
        "season_high", "🔥", "Season High", "Biggest gameweek score",
        f"{v} pts", w, lambda s: week(s, v),
    )  # fmt: skip
    v, w = _best(stats, lambda s: min(s.net.values()), lowest=True)
    add(
        "rock_bottom", "🧊", "Rock Bottom", "Lowest gameweek score",
        f"{v} pts", w, lambda s: week(s, v),
    )  # fmt: skip

    per_gw = {g: [s for s in stats if g in s.net] for g in gws}
    wins = Counter()
    lows = Counter()
    for g, ss in per_gw.items():
        if len(ss) < 2:
            continue
        hi, lo = max(s.net[g] for s in ss), min(s.net[g] for s in ss)
        wins.update(s.m.entry for s in ss if s.net[g] == hi)
        lows.update(s.m.entry for s in ss if s.net[g] == lo)
    played = sum(1 for ss in per_gw.values() if len(ss) >= 2)
    v, w = _best(stats, lambda s: wins[s.m.entry] or None)
    add(
        "weekly_winner", "👑", "Weekly Winner", "Most gameweeks as the league's top scorer",
        f"{v}× top", w, lambda s: f"Top score in {v} of {played} GWs",
    )  # fmt: skip
    v, w = _best(stats, lambda s: lows[s.m.entry] or None)
    add(
        "wooden_spoon", "🥄", "Wooden Spoon", "Most gameweeks as the league's lowest scorer",
        f"{v}× bottom", w, lambda s: f"Lowest score in {v} of {played} GWs",
    )  # fmt: skip

    # --- captaincy ----------------------------------------------------------
    v, w = _best(stats, lambda s: max((c[1] for c in s.captains.values()), default=None))
    add(
        "captain_fantastic", "🎯", "Captain Fantastic", "Best single captain return",
        f"{v} pts", w,
        lambda s: next(
            f"{name(c[0])}{' (TC)' if c[2] == 3 else ''} · GW{g}"
            for g, c in sorted(s.captains.items())
            if c[1] == v
        ),
    )  # fmt: skip
    v, w = _best(stats, lambda s: sum(c[1] for c in s.captains.values()) if s.captains else None)
    add(
        "armband_ace", "🧢", "Armband Ace", "Most captain points this season",
        f"{v} pts", w,
        lambda s: _favourite(s, name),
    )  # fmt: skip

    # --- bench ----------------------------------------------------------------
    v, w = _best(stats, lambda s: s.bench_total or None)
    add(
        "bench_warmer", "🪑", "Bench Warmer", "Most points left on the bench",
        f"{v} pts", w,
        lambda s: "Worst: {1} pts in GW{0}".format(*_worst_bench(s)),
    )  # fmt: skip
    v, w = _best(stats, lambda s: max(s.benched, default=None))
    if v is not None and v[0] > 0:
        add(
            "should_have_started", "😩", "Should've Started", "Biggest haul left on the bench",
            f"{v[0]} pts", w,
            lambda s: next(f"{name(el)} · GW{g}" for p, el, g in sorted(s.benched, key=lambda b: b[2]) if p == v[0]),
        )  # fmt: skip

    # --- transfers ------------------------------------------------------------
    v, w = _best(stats, lambda s: min(s.swaps, default=None), lowest=True)
    if v is not None and v[0] < 0:
        add(
            "sellers_remorse", "💸", "Seller's Remorse", "Transfer that backfired hardest that week",
            f"−{-v[0]} pts", w,
            lambda s: next(
                f"Sold {name(o)} ({po}) for {name(i)} ({pi}) · GW{g}"
                for d, i, o, pi, po, g in s.swaps if d == v[0]
            ),
        )  # fmt: skip
    v, w = _best(stats, lambda s: max(s.swaps, default=None))
    if v is not None and v[0] > 0:
        add(
            "transfer_guru", "🧠", "Transfer Guru", "Transfer that paid off most that week",
            f"+{v[0]} pts", w,
            lambda s: next(
                f"{name(i)} ({pi}) in for {name(o)} ({po}) · GW{g}"
                for d, i, o, pi, po, g in s.swaps if d == v[0]
            ),
        )  # fmt: skip
    v, w = _best(stats, lambda s: s.hits or None)
    add(
        "hit_taker", "🩸", "Hit Taker", "Most points spent on transfer hits",
        f"−{v} pts", w, lambda s: f"{s.hits // 4} hit{'s' if s.hits > 4 else ''} taken",
    )  # fmt: skip

    # --- consistency ----------------------------------------------------------
    def streak(s: _Stats) -> int | None:
        run = best = 0
        for g in gws:
            ss = per_gw[g]
            avg = sum(x.net[g] for x in ss) / len(ss)
            run = run + 1 if g in s.net and s.net[g] > avg else 0
            best = max(best, run)
        return best if best >= 2 else None

    v, w = _best(stats, streak)
    add(
        "hot_streak", "📈", "Hot Streak", "Longest run above the league average",
        f"{v} GWs", w, lambda s: "In a row, beating the league average",
    )  # fmt: skip
    if gw_averages:

        def beat(s):
            n = sum(1 for g in s.gws if g in gw_averages and _raw(s, g) > gw_averages[g])
            return n or None

        v, w = _best(stats, beat)
        n_avg = sum(1 for g in gws if g in gw_averages)
        add(
            "beat_the_world", "🌍", "Beat the World", "Most gameweeks above FPL's global average",
            f"{v} of {n_avg}", w, lambda s: "Gameweeks above the global average",
        )  # fmt: skip
    v, w = _best(stats, lambda s: s.autosubs or None)
    add(
        "autosub_addict", "🔄", "Autosub Addict", "Most automatic substitutions",
        f"{v} subs", w, lambda s: "Bench players auto-subbed in",
    )  # fmt: skip

    # --- price rises ----------------------------------------------------------
    if prices:
        v, w = _best(stats, lambda s: _early_bird(s.m, prices, upto))
        add(
            "early_bird", "🐣", "Early Bird", "Most price rises caught by buying early",
            f"+{_money(v[0])}", w,
            lambda s: (lambda b: f"Best: {name(b[1])} {_money(b[2])} → {_money(b[3])} · GW{b[4]}")(
                _early_bird(s.m, prices, upto)
            ),
        )  # fmt: skip
        v, w = _best(stats, lambda s: _late_buys(s.m, live, prices, upto))
        add(
            "late_to_the_party", "🐌", "Late to the Party",
            "Most players bought after their haul and price rise",
            f"{v[0]} buy{'s' if v[0] != 1 else ''}", w,
            lambda s: (lambda b: f"e.g. {name(b[1])} at {_money(b[2])} (was {_money(b[3])}) · GW{b[4]}")(
                _late_buys(s.m, live, prices, upto)
            ),
        )  # fmt: skip
    return awards


# element -> (current price, start-of-season price), in tenths of £m
Prices = dict[int, tuple[int, int]]
HAUL = 10  # points in a gameweek
LATE_RISE = 3  # a buy is "late" once the player is £0.3m+ above his start price


def _money(tenths: int) -> str:
    return f"£{tenths / 10:.1f}m"


def _cheapest_buys(m: Member, upto: int) -> dict[int, tuple[int, int]]:
    """element -> (lowest price this member paid, that GW), up to `upto`."""
    out: dict[int, tuple[int, int]] = {}
    for t in m.transfers:
        gw, cost = t.get("event"), t.get("element_in_cost")
        if gw is None or cost is None or gw > upto:
            continue
        el = t["element_in"]
        if el not in out or cost < out[el][0]:
            out[el] = (cost, gw)
    return out


def _early_bird(m: Member, prices: Prices, upto: int) -> tuple[int, int, int, int, int] | None:
    """(total rise since buying, then the biggest one: element, paid, now, GW)."""
    gains = [
        (prices[el][0] - cost, el, cost, prices[el][0], gw)
        for el, (cost, gw) in _cheapest_buys(m, upto).items()
        if el in prices and prices[el][0] > cost
    ]
    if not gains:
        return None
    best = max(gains)
    return (sum(g[0] for g in gains), *best[1:])


def _late_buys(
    m: Member, live: dict, prices: Prices, upto: int
) -> tuple[int, int, int, int, int] | None:
    """(count of buys made after a haul in the 3 GWs before and a £0.3m+ rise
    on the start price, then the priciest: element, paid, start price, GW)."""
    late = []
    for t in m.transfers:
        gw, cost, el = t.get("event"), t.get("element_in_cost"), t["element_in"]
        if gw is None or cost is None or gw > upto or el not in prices:
            continue
        start = prices[el][1]
        hauled = any(_pts(live, g, el) >= HAUL for g in range(gw - 3, gw))
        if hauled and cost - start >= LATE_RISE:
            late.append((cost - start, el, cost, start, gw))
    if not late:
        return None
    best = max(late)
    return (len(late), *best[1:])


def _favourite(s: _Stats, name: Callable[[int], str]) -> str:
    el, n = Counter(c[0] for c in s.captains.values()).most_common(1)[0]
    return f"Favourite: {name(el)} ×{n}"


def _worst_bench(s: _Stats) -> tuple[int, int]:
    """(gw, points) of the member's biggest bench total."""
    rows = [g for g in s.m.history["current"] if g["event"] in s.net]
    worst = max(rows, key=lambda g: g.get("points_on_bench") or 0)
    return worst["event"], worst.get("points_on_bench") or 0


def _raw(s: _Stats, gw: int) -> int:
    return next(g["points"] for g in s.m.history["current"] if g["event"] == gw)


def with_changes(current: list[dict], previous: list[dict]) -> list[dict]:
    """Marks awards that changed hands since last GW with `previous` (the
    holders who lost it; someone merely tying doesn't count). Awards nobody
    held last GW get `is_new`."""
    before = {a["key"]: a["winners"] for a in previous}
    out = []
    for a in current:
        prev = before.get(a["key"])
        now_ids = {w["entry"] for w in a["winners"]}
        lost = [
            {"entry": w["entry"], "player_name": w["player_name"]}
            for w in prev or []
            if w["entry"] not in now_ids
        ]
        out.append({**a, "previous": lost or None, "is_new": prev is None and bool(previous)})
    return out


def build_facts(
    members: list[Member],
    live: dict[int, dict[int, dict]],
    names: dict[int, str],
    upto: int,
    prices: Prices | None = None,
) -> list[str]:
    """League-wide "did you know?" one-liners that aren't awards."""
    stats = [s for s in (_stats(m, live, upto) for m in members) if s.gws]
    if len(stats) < 2:
        return []
    first = lambda s: s.m.player_name.split()[0] if s.m.player_name else s.m.entry_name  # noqa: E731
    name = lambda el: names.get(el) or f"#{el}"  # noqa: E731
    gws = sorted({g for s in stats for g in s.gws})
    last = gws[-1]
    facts: list[str] = []

    # who led after each GW
    leaders = []
    for g in gws:
        ss = [s for s in stats if g in s.total]
        top = max(s.total[g] for s in ss)
        leaders.append(next(s for s in ss if s.total[g] == top))
    changes = sum(1 for a, b in zip(leaders, leaders[1:], strict=False) if a is not b)
    led = Counter(s.m.entry for s in leaders)
    top_id, top_n = led.most_common(1)[0]
    top = next(s for s in stats if s.m.entry == top_id)
    if changes:
        facts.append(
            f"The lead has changed hands {changes} time{'s' if changes != 1 else ''} — "
            f"{first(top)} has led after {top_n} of {len(gws)} gameweeks."
        )
    elif len(gws) > 1:
        facts.append(f"{first(top)} has led after every gameweek so far.")

    # gap first to last
    def gap(g):
        t = [s.total[g] for s in stats if g in s.total]
        return max(t) - min(t)

    if len(gws) > 1:
        facts.append(f"First to last was {gap(gws[0])} pts after GW{gws[0]}; it's {gap(last)} now.")

    # level on points
    by_total = Counter(s.total.get(last) for s in stats if last in s.total)
    for pts, n in by_total.items():
        if n > 1:
            tied = [first(s) for s in stats if s.total.get(last) == pts]
            facts.append(
                f"{' and '.join([', '.join(tied[:-1]), tied[-1]])} are level on {pts} pts."
            )

    # ownership and captaincy
    squads = [
        {p["element"] for p in s.m.picks[last].get("picks", [])} for s in stats if last in s.m.picks
    ]
    if len(squads) == len(stats):
        everyone = set.intersection(*squads)
        if everyone:
            facts.append(
                f"Every squad in the league has {_join([name(e) for e in sorted(everyone)])}."
            )
    caps = Counter(c[0] for s in stats for c in s.captains.values())
    if caps:
        el, n = caps.most_common(1)[0]
        total = sum(caps.values())
        facts.append(f"{name(el)} has worn the armband {n} times out of {total}.")
        never = [
            first(s) for s in stats if s.captains and el not in {c[0] for c in s.captains.values()}
        ]
        if never and len(never) <= 3:
            facts.append(
                f"{_join(never)} {'has' if len(never) == 1 else 'have'} never captained {name(el)}."
            )

    # where the league's points come from
    contrib = Counter()
    for s in stats:
        for g, pk in s.m.picks.items():
            if g > upto:
                continue
            for p in pk.get("picks", []):
                if p.get("multiplier"):
                    contrib[p["element"]] += _pts(live, g, p["element"]) * p["multiplier"]
    if len(contrib) > 1:
        (a, pa), (b, pb) = contrib.most_common(2)
        facts.append(
            f"{name(a)} has scored {pa} pts for this league — "
            f"{'more than double' if pa > 2 * pb else 'ahead of'} {name(b)} ({pb})."
        )

    # unanimous captain weeks
    for g in gws:
        cs = {s.captains[g][0] for s in stats if g in s.captains}
        if len(cs) == 1 and sum(1 for s in stats if g in s.captains) == len(stats):
            facts.append(f"In GW{g} everyone captained {name(cs.pop())}.")
    if prices:
        facts += _price_facts(stats, live, prices, upto, first, name)
    return facts


def _price_facts(stats, live, prices: Prices, upto: int, first, name) -> list[str]:
    facts = []
    # the same player bought cheapest and dearest in the league
    paid: dict[int, list[tuple[int, _Stats]]] = {}
    for s in stats:
        for el, (cost, _) in _cheapest_buys(s.m, upto).items():
            paid.setdefault(el, []).append((cost, s))
    spreads = sorted(
        (
            (max(c for c, _ in buys) - min(c for c, _ in buys), el, buys)
            for el, buys in paid.items()
            if len(buys) > 1
        ),
        key=lambda x: (-x[0], x[1]),
    )
    for spread, el, buys in spreads[:2]:
        if spread < LATE_RISE:
            break
        lo = min(buys, key=lambda b: b[0])
        hi = max(buys, key=lambda b: b[0])
        facts.append(
            f"{first(lo[1])} bought {name(el)} at {_money(lo[0])}; "
            f"{first(hi[1])} paid {_money(hi[0])}."
        )
    # the best-timed buy: hauls in the buy GW and the one after, and a price rise
    timed = []
    for s in stats:
        for t in s.m.transfers:
            gw, cost, el = t.get("event"), t.get("element_in_cost"), t["element_in"]
            if gw is None or cost is None or gw > upto or el not in prices:
                continue
            hauls = [_pts(live, g, el) for g in (gw, gw + 1) if g <= upto]
            hauls = [p for p in hauls if p >= HAUL]
            if hauls and prices[el][0] > cost:
                timed.append((sum(hauls), -gw, s.m.entry, el, cost, gw, hauls, s))
    if timed:
        *_, el, cost, gw, hauls, s = max(timed, key=lambda x: x[:3])
        what = (
            f"hauls of {' and '.join(map(str, hauls))}"
            if len(hauls) > 1
            else f"a {hauls[0]}-pointer"
        )
        facts.append(
            f"{first(s)} bought {name(el)} at {_money(cost)} in GW{gw}, right before "
            f"{what} — {name(el)} is now {_money(prices[el][0])}."
        )
    return facts


def _join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}"
