import { describe, expect, it } from "vitest";
import {
  type FolderResult,
  folderIndex,
  folderNote,
  folderView,
  mapResult,
  mapScans,
  scanFailure,
  scanSignature,
  validShareName,
} from "./weights";

const result: FolderResult = {
  share: "photos",
  at: "2026-12-23T10:00:00+00:00",
  files: 100,
  bytes: 1000,
  folders: 9,
  unread: 0,
  cut: false,
  seconds: 12,
  rows: [
    [-1, "", 1000, 100, 50, 1_700_000_000],
    [0, "2024", 300, 30, 300, 1_600_000_000],
    [0, "2025", 600, 60, 0, 1_700_000_000],
    [2, "été", 400, 40, 400, 1_700_000_000],
    [2, "hiver", 200, 20, 200, 1_690_000_000],
  ],
  biggest: [
    ["2025/été", "a.raw", 90, 0],
    ["2025", "b.raw", 80, 0],
    ["2025 bis", "c.raw", 70, 0],
    ["", "d.raw", 40, 0],
  ],
};

describe("un dossier du résultat", () => {
  it("du plus lourd au plus léger, avec le reste par différence", () => {
    const v = folderView(result, 0);
    expect(v.children.map((c) => [c.name, c.bytes, c.opens])).toEqual([
      ["2025", 600, true],
      ["2024", 300, false],
    ]);
    expect(v.own).toEqual({ bytes: 50, files: null });
    expect(v.rest).toBe(50);
    expect(v.path).toEqual([{ index: 0, name: "photos" }]);
    expect(v.biggest).toHaveLength(4);
  });

  it("le chemin jusqu'à lui, et les gros fichiers qu'il contient", () => {
    const v = folderView(result, 2);
    expect(v.path.map((p) => p.name)).toEqual(["photos", "2025"]);
    expect(v.rest).toBe(0);
    expect(v.own).toEqual({ bytes: 0, files: 0 });
    expect(v.biggest.map((f) => f.name)).toEqual(["a.raw", "b.raw"]);
  });

  it("tout compte jusqu'au dernier octet", () => {
    result.rows.forEach((row, i) => {
      const v = folderView(result, i);
      const sum = v.children.reduce((n, c) => n + c.bytes, 0);
      expect(sum + v.own.bytes + v.rest).toBe(row[2]);
    });
  });

  it("une adresse qui ne désigne rien montre le dossier entier", () => {
    for (const bad of [undefined, "", "-1", "5", "99999", "1e3", ["1"]])
      expect(folderIndex(bad, result.rows)).toBe(0);
    expect(folderIndex("4", result.rows)).toBe(4);
  });
});

describe("ce que dit le hub", () => {
  it("un parcours en cours, puis fini", () => {
    const running = mapScans({
      allowed: true,
      scan: {
        id: "x",
        share: "photos",
        files: true,
        state: "running",
        why: null,
        asked_at: "2026-12-23T10:00:00+00:00",
        told_at: "2026-12-23T10:00:30+00:00",
        said: { files: 3, bytes: 900, folders: 1, sending: false },
      },
      results: [],
    });
    expect(running.scan?.said).toMatchObject({ files: 3, unread: 0 });
    const more = structuredClone(running);
    if (more.scan?.said) more.scan.said.files = 4000;
    expect(scanSignature(more)).toBe(scanSignature(running));
    const done = mapScans({
      allowed: true,
      scan: null,
      results: [{ share: "photos", at: "x", files: 3 }],
    });
    expect(scanSignature(done)).not.toBe(scanSignature(running));
  });

  it("un nom qui renverse l'écriture ne se déguise pas (NAS d'essai, 2026-12-23)", () => {
    const got = mapResult({
      ...result,
      rows: [
        [-1, "", 10, 1, 0, 0],
        [0, "\u202egnp.exe", 10, 1, 10, 0],
        [0, "صور", 5, 1, 5, 0],
      ],
      biggest: [["a/\u2067b", "facture\u202efdp.exe", 10, 0]],
    } as never);
    expect(got?.rows.map((r) => r[1])).toEqual(["", "\ufffdgnp.exe", "صور"]);
    expect(got?.biggest[0].slice(0, 2)).toEqual([
      "a/\ufffdb",
      "facture\ufffdfdp.exe",
    ]);
  });

  it("un résultat sans dossier n'en est pas un", () => {
    expect(mapResult({ rows: [] })).toBeNull();
    expect(mapResult({ ...result } as never)?.rows).toHaveLength(5);
  });

  it("chaque échec se dit dans les deux langues", () => {
    const whys = [
      "not_allowed",
      "locked",
      "gone",
      "interrupted",
      "no_answer",
      "dsm",
      "unreadable",
      "error",
      null,
    ];
    for (const why of whys) {
      const said = scanFailure(why);
      expect(said.en).not.toBe(said.fr);
    }
  });
});

it("les dossiers de DSM se disent en clair", () => {
  expect(folderNote("#recycle", "fr")).toContain("corbeille");
  expect(folderNote("@eaDir", "en")).toContain("thumbnails");
  expect(folderNote("2025", "en")).toBeNull();
});

it("un nom de dossier partagé, et rien d'autre", () => {
  for (const ok of ["photos", "ORES China", "été", "#x"])
    expect(validShareName(ok)).toBe(true);
  for (const bad of ["", "a/b", "a\nb", "x".repeat(65), 5, null])
    expect(validShareName(bad)).toBe(false);
});
