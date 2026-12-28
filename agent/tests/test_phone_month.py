"""Le bilan du mois sur le téléphone : ce que l'état en emporte, et combien de fois on le lit."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from nas_agent.catalog.ops import build_catalog
from nas_agent.engine import Engine
from nas_agent.relay.months import KEEP_S, Months
from nas_agent.relay.state import build_state
from nas_agent.verdicts import VerdictLog
from tests.conftest import FakeDsm
from tests.test_audit_checks import nas_responses

NOV = datetime(2026, 11, 1, tzinfo=UTC)
DEC = datetime(2026, 12, 1, tzinfo=UTC)
AT = DEC + timedelta(days=23, hours=9)


def engine_of(audit, settings, conn):
    log = VerdictLog(conn)
    log.observe([("backup.task_result", "ok"), ("access.ssh", "warning")], NOV + timedelta(days=2))
    log.observe([("backup.task_result", "failed")], NOV + timedelta(days=12))
    log.observe([("backup.task_result", "ok")], NOV + timedelta(days=13))
    log.observe([("backup.task_result", "ok")], DEC + timedelta(minutes=5))
    log.observe_uptime(20 * 86400, DEC + timedelta(days=4))
    log.observe_uptime(60, DEC + timedelta(days=5, hours=1))
    engine = Engine(
        build_catalog(), FakeDsm(nas_responses()), audit, settings, wall_clock=lambda: AT
    )
    engine.verdicts = log
    engine.orders_done = lambda start, end: {"dsm.update": 1} if start == DEC else {}
    return engine


async def test_the_state_carries_this_month_and_the_last(audit, settings, conn):
    engine = engine_of(audit, settings, conn)
    months = Months(engine, clock=lambda: AT)
    built = await build_state(engine, lambda: AT, lang="fr", months=months)
    now, last = built.content["months"]
    assert now["month"] == "2026-12" and now["in_progress"] is True
    assert now["incidents"] == [] and now["incidents_total"] == 0
    assert [r[:10] for r in now["restarts"]] == ["2026-12-06"]
    assert now["orders"] == [{"op": "dsm.update", "count": 1}]
    assert last["month"] == "2026-11" and last["in_progress"] is False
    assert last["end"] == {"ok": 1, "warning": 1, "failed": 0}
    [incident] = last["incidents"]
    assert incident["status"] == "failed" and incident["recovered_at"] is not None
    assert incident["title"] and "check_id" not in incident
    # Dit au téléphone, jamais une raison de lui renvoyer l'état.
    without = await build_state(engine, lambda: AT, lang="fr")
    assert "months" not in without.content and without.digest == built.digest
    assert b'"months"' not in built.encode_short()


async def test_a_month_with_nothing_recorded_is_left_out(audit, settings, conn):
    engine = Engine(
        build_catalog(), FakeDsm(nas_responses()), audit, settings, wall_clock=lambda: AT
    )
    engine.verdicts = VerdictLog(conn)
    assert await Months(engine, clock=lambda: AT).get("fr") == []


async def test_the_months_are_not_read_every_minute():
    asked = []

    async def read_internal(op, params, principal, lang):
        asked.append((params["month"], lang))
        raise RuntimeError("no")

    clock = [AT]
    months = Months(SimpleNamespace(read_internal=read_internal), clock=lambda: clock[0])
    # Une lecture ratée laisse l'état partir sans bilan, et ne se retente pas à chaque tour.
    assert await months.get("fr") == [] and await months.get("fr") == []
    assert asked == [("2026-12", "fr"), ("2026-11", "fr")]
    assert await months.get("en") == []
    assert len(asked) == 4
    clock[0] += timedelta(seconds=KEEP_S + 1)
    await months.get("en")
    assert len(asked) == 6


async def test_a_finished_month_is_read_once(audit, settings, conn):
    engine = engine_of(audit, settings, conn)
    asked = []
    read = engine.read_internal

    async def spy(op, params, principal, lang):
        asked.append(params["month"])
        return await read(op, params, principal, lang)

    engine.read_internal = spy
    clock = [AT]
    months = Months(engine, clock=lambda: clock[0])
    await months.get("fr")
    clock[0] += timedelta(seconds=KEEP_S + 1)
    assert [m["month"] for m in await months.get("fr")] == ["2026-12", "2026-11"]
    assert asked == ["2026-12", "2026-11", "2026-12"]
