"""« Pourquoi » et « Attention » (retour d'essai du 2026-12-21 : « certaines des explications de
what to do pourraient être plus claires ») : chaque contrôle dit pourquoi il compte, et, quand
c'est vrai, ce qui peut casser en suivant son conseil ; en anglais et en français, sans tiret
cadratin."""

from nas_agent.catalog.ops import checks as c
from nas_agent.catalog.ops.checks_help import CAUTION, WHY
from tests.test_audit_checks import by_id, nas_responses, run

IDS = {s.id for s in c._SPECS}


def test_every_check_says_why_it_matters_in_both_languages():
    assert set(WHY) == IDS
    for check_id, text in WHY.items():
        for lang in ("en", "fr"):
            said = text(lang)
            assert 20 <= len(said) <= 240, (check_id, lang)
            assert "—" not in said, (check_id, lang)


def test_cautions_are_for_known_checks_only():
    assert set(CAUTION) <= IDS
    for check_id, text in CAUTION.items():
        for lang in ("en", "fr"):
            assert text(lang) and "—" not in text(lang), (check_id, lang)


async def test_a_check_not_green_says_why_and_what_may_break(audit, settings):
    checks = by_id(await run(audit, settings, nas_responses()))
    shown = [x for x in checks.values() if x["status"] in ("failed", "warning")]
    assert shown
    for check in shown:
        assert check["why"], check["id"]
        assert check["caution"] == (CAUTION[check["id"]]("fr") if check["id"] in CAUTION else None)
    for check in checks.values():
        if check["status"] == "ok":
            assert check["why"] is None and check["caution"] is None
