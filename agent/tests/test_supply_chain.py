"""Chaîne d'approvisionnement de l'agent (politique de sécurité, section « Supply chain »).

L'agent tient le compte DSM : rien ne doit exécuter de code à son installation, et rien de neuf
ne doit y entrer avant sept jours.
"""

import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _lock() -> dict:
    return tomllib.loads((ROOT / "uv.lock").read_text())


def _windows_only(lock: dict) -> set[str]:
    """Les paquets que l'on ne demande que sous Windows (jamais installés sur un NAS)."""
    refs: dict[str, list[str]] = {}
    for package in lock["package"]:
        for dep in package.get("dependencies", []):
            refs.setdefault(dep["name"], []).append(dep.get("marker", ""))
    return {
        name for name, markers in refs.items() if markers and all("win32" in m for m in markers)
    }


def _image_python() -> str:
    """La version de CPython de l'image (`FROM python:3.15.1-slim@…`), en étiquette de roue (cp315)."""
    dockerfile = (ROOT / "deploy" / "Dockerfile").read_text()
    versions = set(re.findall(r"^FROM python:(\d+)\.(\d+)[.\w-]*@sha256:", dockerfile, re.M))
    assert len(versions) == 1, "les deux étapes de l'image sur la même version de Python"
    major, minor = versions.pop()
    return f"cp{major}{minor}"


def test_every_dependency_installs_from_a_wheel_on_both_nas_architectures():
    # Une roue s'installe sans exécuter de code ; une source (sdist) se construit, donc exécute
    # le code de son auteur. Chaque paquet doit avoir une roue pure, ou une roue pour le CPython
    # de l'image, pour x86_64 et pour ARM64, les deux architectures des images.
    cp = _image_python()
    lock = _lock()
    skip = _windows_only(lock)
    missing = []
    for package in lock["package"]:
        if not package.get("source", {}).get("registry") or package["name"] in skip:
            continue
        wheels = [w["url"].rsplit("/", 1)[1] for w in package.get("wheels", [])]
        pure = any(w.endswith("-none-any.whl") for w in wheels)

        def built(arch: str, wheels: list[str] = wheels) -> bool:
            return any(
                re.search(rf"-({cp}|cp3\d+-abi3|py3)-.*manylinux.*" + arch, w) for w in wheels
            )

        if not (pure or (built("x86_64") and built("aarch64"))):
            missing.append(f"{package['name']} {package['version']}")
    assert missing == []


def test_nothing_newer_than_seven_days_is_resolved():
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())
    assert project["tool"]["uv"]["exclude-newer"] == "7 days"
    assert _lock()["options"]["exclude-newer-span"] == "P7D"
