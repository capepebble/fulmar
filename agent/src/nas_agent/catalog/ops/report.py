"""Le bilan du mois (conception 2026-11-26-bilan-du-mois, section 2).

Ce que l'agent sait d'un mois, sans rien demander à DSM : les incidents (journal des verdicts),
la part du mois où il a lu le NAS, les volumes et les constantes (historique), et ce qu'il a
fait lui-même (son journal), actions menées à bien sur le NAS comprises. Jamais un compte ni une
adresse. Le mois se compte en UTC.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from nas_agent.catalog.model import OpContext, Operation
from nas_agent.verdicts import month_of

BAD = ("warning", "failed")
# Ce que Fulmar change chez lui (jamais dans DSM) : les téléphones appairés.
WRITES = {"devices.pair", "devices.revoke"}


class MonthParams(BaseModel):
    model_config = ConfigDict(extra="forbid")
    month: str | None = Field(
        None,
        pattern=r"^\d{4}-(0[1-9]|1[0-2])$",
        description="AAAA-MM ; the current month if left out.",
    )


class Failing(BaseModel):
    id: str
    title: str
    status: Literal["warning", "failed"]
    aside: Literal["ignored", "later"] | None = Field(
        default=None, description="Set aside by the user in the console: listed, not counted."
    )


class EndState(BaseModel):
    source: Literal["frozen", "current", "none"] = Field(
        description='"frozen": state kept at the end of that month; "current": the month is still '
        'going; "none": nothing recorded.'
    )
    ok: int
    warning: int
    failed: int
    aside: int = Field(default=0, description="Failing checks set aside by the user.")
    failing: list[Failing]


class Incident(BaseModel):
    check_id: str
    title: str
    status: Literal["warning", "failed"] = Field(description="The worst state reached.")
    at: str = Field(description="When it went wrong (UTC); before the month if already open.")
    recovered_at: str | None = Field(description="When it came back to ok (UTC).")


class Availability(BaseModel):
    read_pct: float | None = Field(description="Share of the month the agent read the NAS.")
    since: str | None = Field(description="First reading counted (start of month or history).")


class Vitals(BaseModel):
    cpu_avg: float | None
    cpu_max: float | None
    memory_avg: float | None
    memory_max: float | None
    temperature_max: float | None


class VolumeMonth(BaseModel):
    volume: str
    start_pct: float | None
    end_pct: float | None
    grown_bytes: float | None


class WriteCount(BaseModel):
    op: str
    count: int


class Restarted(BaseModel):
    at: str = Field(description="When the NAS started again (UTC), a few minutes at most off.")
    last_read_at: str = Field(description="Last reading before that (UTC).")


class FulmarMonth(BaseModel):
    calls: int
    denied: int
    writes: list[WriteCount] = Field(description="Changes in Fulmar itself, never in DSM.")
    orders: list[WriteCount] = Field(
        default_factory=list,
        description="Signed actions this NAS carried out, by name.",
    )


class MonthReport(BaseModel):
    month: str
    start: str
    end: str
    in_progress: bool
    end_state: EndState
    incidents: list[Incident]
    availability: Availability
    restarts: list[Restarted] = Field(
        default_factory=list, description="Times the NAS restarted, wanted or not."
    )
    vitals: Vitals | None = Field(description="Null when the history is off.")
    volumes: list[VolumeMonth]
    fulmar: FulmarMonth


def _bounds(month: str) -> tuple[datetime, datetime]:
    year, mon = (int(x) for x in month.split("-"))
    start = datetime(year, mon, 1, tzinfo=UTC)
    end = datetime(year + (mon == 12), 1 if mon == 12 else mon + 1, 1, tzinfo=UTC)
    return start, end


def _titles(ctx: OpContext) -> dict[str, str]:
    from nas_agent.catalog.ops.checks import check_titles

    return check_titles(ctx.lang)


def _ignored(ctx: OpContext) -> frozenset[str]:
    return ctx.settings.aside.here | ctx.settings.aside.everywhere


def _incidents(ctx: OpContext, start: datetime, end: datetime, titles) -> list[Incident]:
    log = ctx.verdicts
    if log is None:
        return []
    open_: dict[str, Incident] = {}
    out: list[Incident] = []
    for check_id, ev in log.before(start).items():
        # En alerte depuis le premier relevé (rien avant) : jamais « passé en alerte », pas un
        # incident, ni ce mois-là ni les suivants ; l'état de fin le montre.
        if ev.status in BAD and ev.previous is not None:
            inc = Incident(
                check_id=check_id,
                title=titles.get(check_id, check_id),
                status=ev.status,  # type: ignore[arg-type]
                at=ev.at,
                recovered_at=None,
            )
            open_[check_id] = inc
            out.append(inc)
    for ev in log.events(start, end):
        inc = open_.get(ev.check_id)
        # Le premier relevé d'un contrôle (rien avant lui) n'est pas un changement : son état
        # paraît dans l'état de fin, pas parmi les incidents du mois.
        if ev.previous is None and inc is None:
            continue
        if ev.status in BAD:
            if inc is None:
                inc = Incident(
                    check_id=ev.check_id,
                    title=titles.get(ev.check_id, ev.check_id),
                    status=ev.status,  # type: ignore[arg-type]
                    at=ev.at,
                    recovered_at=None,
                )
                open_[ev.check_id] = inc
                out.append(inc)
            elif ev.status == "failed":
                inc.status = "failed"
        elif inc is not None:
            inc.recovered_at = ev.at
            del open_[ev.check_id]
    # Un contrôle qu'on a choisi de ne pas suivre n'est pas un incident.
    return [i for i in out if i.check_id not in _ignored(ctx)]


def _end_state(ctx: OpContext, month: str, in_progress: bool, titles) -> EndState:
    log = ctx.verdicts
    data = None
    source: Literal["frozen", "current", "none"] = "none"
    if log is not None and not in_progress:
        data = log.month_end(month)
        source = "frozen" if data else "none"
    elif log is not None:
        state = log.state()
        # Les contrôles ignorés se lisent dans les choix d'aujourd'hui, les pauses au dernier
        # passage du journal (elles dépendent de la situation), comme les disques un par un.
        alone = ctx.settings.aside.items
        aside = {k: v for k, v in log.aside().items() if v == "later" or k in alone}
        aside |= dict.fromkeys(_ignored(ctx), "ignored")
        if state:
            data = {
                **{
                    s: sum(1 for st, _ in state.values() if st == s)
                    for s in ("ok", "warning", "failed")
                },
                "failing": [
                    {"id": cid, "status": st, "aside": aside.get(cid)}
                    for cid, (st, _since) in sorted(state.items())
                    if st in BAD
                ],
            }
            source = "current"
    data = data or {"ok": 0, "warning": 0, "failed": 0, "failing": []}
    failing = [
        Failing(
            id=f["id"],
            title=titles.get(f["id"], f["id"]),
            status=f["status"],
            aside=f.get("aside"),
        )
        for f in data["failing"]
    ]
    hidden = [f.status for f in failing if f.aside]
    return EndState(
        source=source,
        ok=data["ok"],
        warning=data["warning"] - hidden.count("warning"),
        failed=data["failed"] - hidden.count("failed"),
        aside=len(hidden),
        failing=failing,
    )


def _history(ctx: OpContext, start: datetime, end: datetime, now: datetime):
    """Disponibilité, constantes et volumes, depuis les paliers de 2 heures de l'historique."""
    history = ctx.history
    if history is None:
        return Availability(read_pct=None, since=None), None, []
    series = history.read("120m", start)

    def within(points):
        return [p for p in points if start <= p.t < end]

    cpu = within(series.get(("cpu_pct", ""), []))
    mem = within(series.get(("memory_pct", ""), []))
    temp = within(series.get(("temperature_c", ""), []))

    def avg(points):
        n = sum(p.n for p in points)
        return round(sum(p.avg * p.n for p in points) / n, 1) if n else None

    def peak(points):
        return round(max(p.max for p in points), 1) if points else None

    vitals = Vitals(
        cpu_avg=avg(cpu),
        cpu_max=peak(cpu),
        memory_avg=avg(mem),
        memory_max=peak(mem),
        temperature_max=peak(temp),
    )
    availability = Availability(read_pct=None, since=None)
    if cpu:
        first = max(start, cpu[0].t)
        last = min(end, now)
        expected = max(1.0, (last - first).total_seconds() / 60)
        availability = Availability(
            read_pct=round(min(100.0, 100 * sum(p.n for p in cpu) / expected), 1),
            since=first.isoformat(),
        )
    volumes: list[VolumeMonth] = []
    for (metric, subject), points in sorted(series.items()):
        if metric != "volume_used_bytes":
            continue
        used = within(points)
        total = within(series.get(("volume_total_bytes", subject), []))
        if not used:
            continue
        size = total[-1].avg if total else None

        def pct(value, size=size):
            return round(100 * value / size, 1) if size else None

        volumes.append(
            VolumeMonth(
                volume=subject,
                start_pct=pct(used[0].avg),
                end_pct=pct(used[-1].avg),
                grown_bytes=used[-1].avg - used[0].avg,
            )
        )
    return availability, (vitals if cpu or mem or temp else None), volumes


def _fulmar(ctx: OpContext, start: datetime, end: datetime) -> FulmarMonth:
    rows = ctx.audit.summary(start.isoformat(), end.isoformat())
    writes: dict[str, int] = {}
    for op, outcome, n in rows:
        if op in WRITES and outcome == "ok":
            writes[op] = writes.get(op, 0) + n
    done = ctx.orders_done(start, end) if ctx.orders_done is not None else {}
    return FulmarMonth(
        calls=sum(n for _op, _outcome, n in rows),
        denied=sum(n for _op, outcome, n in rows if outcome == "denied"),
        writes=[WriteCount(op=op, count=n) for op, n in sorted(writes.items())],
        orders=[WriteCount(op=op, count=n) for op, n in sorted(done.items())],
    )


def _restarts(ctx: OpContext, start: datetime, end: datetime) -> list[Restarted]:
    if ctx.verdicts is None:
        return []
    return [
        Restarted(at=r.at, last_read_at=r.last_read_at) for r in ctx.verdicts.restarts(start, end)
    ]


def _report(ctx: OpContext, _responses) -> MonthReport:
    now = ctx.fetched_at or datetime.now(UTC)
    p = ctx.params if isinstance(ctx.params, MonthParams) else MonthParams()
    month = p.month or month_of(now)
    start, end = _bounds(month)
    in_progress = start <= now < end
    titles = _titles(ctx)
    availability, vitals, volumes = _history(ctx, start, end, now)
    return MonthReport(
        month=month,
        start=start.isoformat(),
        end=(end - timedelta(seconds=1)).isoformat(),
        in_progress=in_progress,
        end_state=_end_state(ctx, month, in_progress, titles),
        incidents=_incidents(ctx, start, end, titles),
        availability=availability,
        restarts=_restarts(ctx, start, end),
        vitals=vitals,
        volumes=volumes,
        fulmar=_fulmar(ctx, start, end),
    )


OPERATIONS = [
    Operation(
        id="report.month",
        title="Report: the month",
        description=(
            "The monthly report of this NAS, from what the agent kept: incidents (checks that "
            "went wrong and came back), share of the month read, restarts, volumes and vitals, "
            "and what Fulmar did, signed actions included. Month in UTC, as YYYY-MM."
        ),
        kind="read",
        scope="audit:checks",
        path="/report/month",
        result_model=MonthReport,
        transform=_report,
        params_model=MonthParams,
        cache_ttl=0,
    ),
]
