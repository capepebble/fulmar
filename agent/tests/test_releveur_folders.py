"""Le poids des dossiers, côté NAS (conception 2026-12-23-pour-la-0.7.0, section 8) : sur de vrais
dossiers, en priorité basse, sans ouvrir un fichier ni suivre un lien, et sans permission, rien."""

from __future__ import annotations

import json
import os
import threading

import pytest

from nas_agent.releveur import releveur as rv
from tests.test_releveur_program import _text

ID = "0123456789abcdef"
MB = 1 << 20


@pytest.fixture
def nas(tmp_path, monkeypatch):
    monkeypatch.setattr(rv, "FS", rv.fs_state())
    monkeypatch.setattr(rv, "fs_calm", lambda: None)
    monkeypatch.setattr(rv, "FS_LOW", 0)
    rv.load(_text() + "S='folder-sizes'\n")
    volume = tmp_path / "volume1"
    (volume / "photos").mkdir(parents=True)
    shares = [{"name": "photos", "vol_path": str(volume), "encryption": 0}]
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None, full=False: (1, {"shares": shares}))

    class Nas:
        root = volume / "photos"

        def put(self, path, size=0, mtime=None):
            file = self.root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(os.urandom(size))
            if mtime:
                os.utime(file, (mtime, mtime))
            return file

    n = Nas()
    n.shares = shares
    return n


def ask(share="photos", files=0, scan=ID, **more):
    rv.fs_ask(json.dumps({"o": [], "f": {"id": scan, "share": share, "files": files, **more}}))


def finish():
    for t in threading.enumerate():
        if t.name.startswith("fs-"):
            t.join(20)


def told():
    """Toutes les tranches, comme les prendraient les dépôts des constantes."""
    rows, last = [], None
    while True:
        said = rv.fs_said()["f"]
        if "k" not in said:
            return rows, last or said
        rows += said["r"]
        last = {k: v for k, v in said.items() if k not in ("k", "r")}
        rv.fs_sent(said)


def tree(rows):
    """{chemin : (poids, fichiers)}, des lignes [parent, nom, poids, fichiers, propres, date]."""
    names, out = [], {}
    for i, (parent, name, weight, files, _own, _at) in enumerate(r for r in rows if len(r) == 6):
        assert parent < i
        path = name if parent <= 0 else f"{names[parent]}/{name}"
        names.append(path)
        out[path] = (weight, files)
    return out


def test_every_folder_weighs_what_is_under_it(nas):
    nas.put("2025/ete/a.raw", 3 * MB, mtime=1_700_000_000)
    nas.put("2025/ete/b.raw", MB)
    nas.put("2025/hiver/c.raw", MB)
    nas.put("d.txt", 4096)
    ask()
    finish()
    rows, last = told()
    got = tree(rows)
    assert got["2025/ete"] == (4 * MB, 2) and got["2025"] == (5 * MB, 3)
    assert got[""] == (5 * MB + 4096, 4)
    root = rows[0]
    assert root[0] == -1 and root[4] == 4096
    assert last["n"] == 4 and last["b"] == 5 * MB + 4096 and last["c"] == 0 and last["no"] == 0


def test_no_link_is_followed_and_a_hard_link_counts_once(nas, tmp_path):
    outside = tmp_path / "ailleurs"
    outside.mkdir()
    (outside / "secret").write_bytes(b"x" * MB)
    real = nas.put("a/film", 2 * MB)
    (nas.root / "b").mkdir()
    os.link(real, nas.root / "b/le-meme")
    os.symlink(outside, nas.root / "vers-ailleurs")
    os.symlink(nas.root, nas.root / "boucle")
    ask()
    finish()
    rows, _last = told()
    assert tree(rows)[""][0] == 2 * MB + sum(
        os.lstat(nas.root / n).st_blocks * 512 for n in ("vers-ailleurs", "boucle")
    )
    assert not any("secret" in str(r) for r in rows)


def test_snapshots_are_left_out_only_at_the_top(nas):
    nas.put("#snapshot/GMT+01/a", MB)
    nas.put("b/#snapshot/a", MB)
    ask()
    finish()
    got = tree(told()[0])
    assert "#snapshot" not in got and got["b/#snapshot"][0] == MB


def test_no_file_is_opened(nas, monkeypatch):
    nas.put("a/b.txt", 10)
    opened = []
    real = os.open

    def spy(path, flags, *a, **k):
        opened.append((path, flags))
        return real(path, flags, *a, **k)

    monkeypatch.setattr(rv.os, "open", spy)
    ask()
    finish()
    assert opened and all(f & os.O_DIRECTORY and f & os.O_NOFOLLOW for _p, f in opened)


def test_without_the_right_nothing_is_read(nas, monkeypatch):
    rv.load(_text())
    monkeypatch.setattr(rv, "api", lambda *a, **k: pytest.fail("lu sans permission"))
    ask()
    finish()
    assert rv.fs_said() == {"f": {"i": ID, "x": "not_allowed"}}


@pytest.mark.parametrize("name", ["../etc", "etc", "", "photos/..", "a\nb", 5, None])
def test_only_a_name_of_the_list_of_shares_is_ever_read(nas, name):
    ask(share=name)
    finish()
    said = rv.fs_said()
    assert said == {} or said == {"f": {"i": ID, "x": "gone"}}


def test_a_locked_share_and_a_silent_dsm_say_so(nas, monkeypatch):
    nas.shares[0]["encryption"] = 1
    ask()
    finish()
    assert rv.fs_said()["f"]["x"] == "locked"
    monkeypatch.setattr(rv, "FS", rv.fs_state())
    monkeypatch.setattr(rv, "api", lambda *a, **k: (0, 105))
    ask()
    finish()
    assert rv.fs_said()["f"]["x"] == "dsm"


def test_names_are_made_plain(nas):
    nas.put("été\nx\x07/a", MB)
    ask(files=1)
    finish()
    rows, _ = told()
    assert "été\ufffdx\ufffd" in tree(rows)
    assert all("\n" not in json.dumps(r, ensure_ascii=False) for r in rows)


def test_the_biggest_files_only_when_asked(nas):
    for i in range(60):
        nas.put(f"d{i % 3}/f{i:02d}", (i + 1) * 4096)
    ask()
    finish()
    assert all(len(r) == 6 for r in told()[0])
    ask(files=1, scan="f" * 16)
    rv.FS["at"] = -1e9
    ask(files=1, scan="f" * 16)
    finish()
    big = [r for r in told()[0] if len(r) == 4]
    assert len(big) == 50
    assert big[0][:3] == ["d2", "f59", 60 * 4096] and big[-1][1] == "f10"


def test_only_the_heaviest_folders_are_kept_with_their_parents(nas, monkeypatch):
    monkeypatch.setattr(rv, "FS_KEEP", 20)
    for i in range(120):
        nas.put(f"g{i % 7}/s{i:03d}/f", (i + 1) * 4096)
    ask()
    finish()
    rows, _ = told()
    got = tree(rows)
    assert len(rows) == 20
    assert got[""][0] == sum((i + 1) * 4096 for i in range(120))
    assert {f"g{i}" for i in range(7)} <= set(got)
    leaves = sorted(p.split("/")[1] for p in got if "/" in p)
    assert leaves == [f"s{i:03d}" for i in range(108, 120)]


def test_long_results_leave_in_slices_the_hub_can_ask_again(nas, monkeypatch):
    monkeypatch.setattr(rv, "FS_CHUNK", 400)
    for i in range(30):
        nas.put(f"dossier-{i:02d}/f", 4096)
    ask()
    finish()
    assert rv.fs_waiting()
    of = rv.fs_said()["f"]["of"]
    assert of > 3 and len(told()[0]) == 31 and not rv.fs_waiting()
    # Tout est parti ; le hub dit que la deuxième lui manque, puis qu'il a tout.
    ask(k=1)
    assert rv.fs_said()["f"]["k"] == 1
    rv.fs_ask(json.dumps({"o": [], "f": {"id": ID, "ok": 1}}))
    assert rv.fs_said() == {}


def test_a_slice_that_did_not_arrive_leaves_again(nas):
    nas.put("a", 4096)
    ask()
    finish()
    first = rv.fs_said()
    assert rv.fs_said() == first
    rv.fs_sent(first["f"])
    assert "k" not in rv.fs_said()["f"]


def test_the_hub_can_stop_it(nas, monkeypatch):
    nas.put("a/b", 4096)
    gate = threading.Event()
    real = rv.fs_breath

    def slow(s):
        gate.wait(10)
        real(s)

    monkeypatch.setattr(rv, "fs_breath", slow)
    ask()
    assert rv.fs_busy() and "x" not in rv.fs_said()["f"] and "k" not in rv.fs_said()["f"]
    rv.fs_ask(json.dumps({"o": [], "f": {"id": ID, "ok": 1}}))
    gate.set()
    finish()
    assert rv.fs_said() == {} and not rv.fs_busy()


def test_the_right_taken_away_stops_it(nas, monkeypatch):
    nas.put("a/b", 4096)
    allowed = iter([True, False])
    monkeypatch.setattr(rv, "folders_allowed", lambda: next(allowed, False))
    monkeypatch.setattr(rv, "FS_SLICE", 0)
    ask()
    finish()
    assert rv.fs_said()["f"]["x"] == "not_allowed"


def test_the_right_taken_away_holds_back_what_was_about_to_leave(nas, monkeypatch):
    nas.put("a/b", 4096)
    ask()
    finish()
    assert "k" in rv.fs_said()["f"]
    monkeypatch.setattr(rv, "folders_allowed", lambda: False)
    assert rv.fs_said() == {"f": {"i": ID, "x": "not_allowed"}}
    ask(k=0)
    assert rv.fs_said() == {"f": {"i": ID, "x": "not_allowed"}} and not rv.fs_waiting()


def test_it_rests_as_long_as_it_works_and_more_while_disks_are_checked(nas, monkeypatch):
    slept = []
    monkeypatch.setattr(rv.time, "sleep", slept.append)
    clock = {"t": 100.0}
    monkeypatch.setattr(rv.time, "monotonic", lambda: clock["t"])
    s = rv.fs_new(ID, "photos", 0)
    clock["t"] += 0.01
    rv.fs_breath(s)
    assert slept == []
    clock["t"] += 0.09
    rv.fs_breath(s)
    assert slept == [pytest.approx(0.1)]
    monkeypatch.setattr(rv, "fs_checking", lambda: True)
    s["md"] = -1e9
    clock["t"] += 0.1
    rv.fs_breath(s)
    assert slept[-1] == pytest.approx(0.4)
    # Douze heures : ce qui est compté se dit, incomplet.
    clock["t"] += 12 * 3600
    rv.fs_breath(s)
    assert s["cut"] == 1


def test_cut_short_the_total_of_what_was_seen_is_told(nas, monkeypatch):
    nas.put("a/b/c", 4096)
    real = rv.fs_breath

    def cut(s):
        real(s)
        if s["n"]:
            s["cut"] = 1

    monkeypatch.setattr(rv, "fs_breath", cut)
    nas.put("a/b/d", 4096)
    ask()
    finish()
    rows, last = told()
    assert last["c"] == 1 and tree(rows)[""][0] >= 4096


@pytest.mark.parametrize(
    "line, busy",
    [
        ("      [=>...]  resync = 12.6% (37043392/292945152) finish=127.5min", True),
        ("      [==>..]  recovery =  8.5% (1/2) finish=1.0min speed=1K/sec", True),
        ("      [==>..]  check = 40.0% (1/2) finish=1.0min speed=1K/sec", True),
        ("      resync=DELAYED", False),
        ("md2 : active raid5 sata1p3[0]", False),
    ],
)
def test_a_disk_check_is_read_where_the_kernel_says_it(tmp_path, monkeypatch, line, busy):
    (tmp_path / "mdstat").write_text(line + "\n")
    monkeypatch.setattr(rv, "PROC", str(tmp_path) + "/")
    assert rv.fs_checking() is busy


def test_a_new_request_replaces_the_last_one_a_minute_apart(nas):
    nas.put("a", 4096)
    ask()
    finish()
    ask(scan="f" * 16)
    assert rv.fs_said()["f"]["i"] == ID
    rv.FS["at"] -= 60
    ask(scan="f" * 16)
    finish()
    assert rv.fs_said()["f"]["i"] == "f" * 16


@pytest.mark.parametrize(
    "data",
    [b"", b"{", b"[]", b'{"o":[]}', b'{"f":1}', b'{"f":{"id":"x","share":"photos","files":0}}'],
)
def test_other_answers_start_nothing(nas, data):
    rv.fs_ask(data)
    assert rv.fs_said() == {}


# --- Revue complète du 2026-12-23 ---


@pytest.mark.parametrize("mtime", [4_102_444_800 + 86400, -86400 * 40000])
def test_a_file_with_a_wrong_date_does_not_silence_the_nas(nas, mtime):
    """Un appareil photo réglé en 2100 : le hub refusait la date, donc chaque dépôt."""
    from nas_agent.deposit.model import _folder_row

    nas.put("wrong.raw", MB, mtime=mtime)
    ask(files=1)
    finish()
    rows, _ = told()
    assert all(_folder_row(r) for r in rows)
    assert next(r for r in rows if len(r) == 4)[3] == 0


def test_hard_links_too_many_to_remember_do_not_inflate_the_total(nas, monkeypatch):
    """Des sauvegardes en liens physiques : au-delà de ce qu'on retient, chaque nom compte pour sa
    part, jamais pour le tout."""
    monkeypatch.setattr(rv, "FS_LINKS", 1)
    for i in range(3):
        first = nas.put(f"{i}/a", MB)
        for name in ("b", "c", "d"):
            os.link(first, first.with_name(name))
    ask()
    finish()
    rows, _ = told()
    assert abs(tree(rows)[""][0] - 3 * MB) < MB // 10
