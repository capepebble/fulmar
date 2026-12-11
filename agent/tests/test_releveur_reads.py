"""La liste des lectures du releveur, tirée du catalogue (plan 2026-12-06-releveur, tâche 1)."""

from nas_agent.catalog.ops import build_catalog
from nas_agent.engine import Engine
from nas_agent.releveur.reads import SLOW_CALLS, call_key, encode, read_list
from tests.conftest import FakeDsm, principal
from tests.real_nas import SynologyPages, nas_responses


async def _calls_of_audit_checks(audit, settings) -> list[tuple[str, str, dict]]:
    dsm = FakeDsm(nas_responses())
    engine = Engine(build_catalog(), dsm, audit, settings)
    engine.synology = SynologyPages()
    await engine.run("audit.checks", {}, principal("audit:checks"), channel="rest", client_ip=None)
    return dsm.calls


async def test_read_list_covers_every_call_of_audit_checks(audit, settings):
    reads = read_list(build_catalog())
    plain = {call_key(r.api, r.method, r.params) for r in reads if r.each is None}
    # Un appel répété se reconnaît à sa clé sans la valeur reprise d'une réponse.
    repeated = {(call_key(r.api, r.method, r.params), r.each.key) for r in reads if r.each}
    # Un appel à fenêtre de temps, à sa clé sans la date, que calcule celui qui lit.
    windowed = {(call_key(r.api, r.method, r.params), tuple(r.since)) for r in reads if r.since}

    def covered(api: str, method: str, params: dict) -> bool:
        if call_key(api, method, params) in plain:
            return True
        if any(
            (call_key(api, method, {k: v for k, v in params.items() if k not in names}), names)
            in windowed
            for names in {w for _key, w in windowed}
        ):
            return True
        return any(
            (call_key(api, method, {k: v for k, v in params.items() if k != key}), key) in repeated
            for key in params
        )

    calls = await _calls_of_audit_checks(audit, settings)
    assert len(calls) > 60
    assert [(a, m, sorted(p)) for a, m, p in calls if not covered(a, m, p)] == []


def test_read_list_has_only_reads():
    catalog = build_catalog()
    # Les opérations d'écriture lisent aussi (vérifier avant de mettre à jour) : la règle porte
    # sur les méthodes, aucune qui écrit, quelle que soit l'opération qui la porte.
    writes = ("set", "create", "delete", "update", "install", "upgrade", "start", "stop", "run")
    reads = read_list(catalog)
    assert [r for r in reads if r.method.startswith(writes)] == []
    assert "SYNO.Core.Package.feasibility_check" not in {f"{r.api}.{r.method}" for r in reads}


def test_each_source_comes_first():
    reads = read_list(build_catalog())
    for i, r in enumerate(reads):
        if r.each is not None:
            assert 0 <= r.each.source < i
            assert reads[r.each.source].each is None


def test_read_list_is_deduplicated():
    reads = read_list(build_catalog())
    keys = [(call_key(r.api, r.method, r.params), r.each) for r in reads]
    assert len(keys) == len(set(keys))


def test_slow_calls_are_marked():
    reads = read_list(build_catalog())
    slow = {f"{r.api}.{r.method}" for r in reads if r.slow}
    assert "SYNO.Core.Upgrade.Server.check" in slow
    assert "SYNO.Core.Package.Server.list" in slow
    assert slow <= SLOW_CALLS | {s for s in slow if s.startswith("SYNO.Storage.CGI.Smart.")}
    assert "SYNO.Core.System.info" not in slow


def test_call_key_ignores_param_order():
    assert call_key("A", "m", {"b": 1, "a": "x"}) == call_key("A", "m", {"a": "x", "b": 1})
    assert call_key("A", "m", {}) == call_key("A", "m", None)
    assert call_key("A", "m", {"a": 1}) != call_key("A", "m", {"a": "1"})


def test_encode_trims_defaults_and_round_trips():
    reads = read_list(build_catalog())
    encoded = encode(reads)
    for spec, e in zip(reads, encoded, strict=True):
        a, m, mx, p, ea, mn, s, w = e + [{}, 0, 1, 0, {}][len(e) - 3 :]
        assert ("SYNO." + a, m, mx, p, mn, bool(s), w) == (
            spec.api,
            spec.method,
            spec.max_version,
            dict(spec.params),
            spec.min_version,
            spec.slow,
            dict(spec.since),
        )
        if spec.each:
            e2 = spec.each
            assert ea == [e2.source, e2.items, e2.key, e2.limit, int(e2.as_json)]
        else:
            assert ea == 0
    assert ["Core.System", "info", 3] in encoded or any(len(e) == 3 for e in encoded)


# Les méthodes de DSM qui ne font que lire. Le moteur n'écrit plus rien dans DSM (bloc 1 du
# 2026-12-08) : une opération du catalogue qui appellerait « set », « start »… ferait écrire le
# releveur, en root, sur chaque NAS. Ce test oblige à y regarder (venu de l'ancien verrou
# « lecture seule », retiré avec les écritures).
READING = {
    "check",
    "feasibility_check",
    "get",
    "get_activation",
    "get_health_info",
    "get_schedule",
    "get_smart_test_log",
    "getinfo",
    "info",
    "list",
    "list_device_last_backup",
    "list_storage",
    "list_tasks",
    "load_info",
    "progress",
    "rule_get",
    "status",
    "system_get",
}


def test_every_call_of_the_catalog_only_reads():
    catalog = build_catalog()
    assert {c.method for op in catalog for c in op.calls} <= READING
    assert all(op.kind == "read" or not op.calls for op in catalog)
    assert {spec.method for spec in read_list(catalog)} <= READING
