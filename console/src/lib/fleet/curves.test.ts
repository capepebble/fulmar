import { describe, expect, test } from "vitest";
import type { HistoryReader } from "@/lib/agents/history";
import type { MetricsHistory, Read } from "@/lib/agents/types";
import { makeCheck, makeNas, makeVolume } from "@/test/nas";
import {
  fillDates,
  fleetCurves,
  readCurves,
  volumeForecast,
  volumeHistory,
} from "./curves";

const NOW = new Date("2026-11-21T10:00:00Z");

describe("historique de l'agent", () => {
  const DAY = 86_400_000;
  const GIB = 1024 ** 3;

  function history(): MetricsHistory {
    const days = Array.from({ length: 30 }, (_, i) =>
      new Date(NOW.getTime() - (29 - i) * DAY).toISOString(),
    );
    return {
      sampling: { enabled: true },
      series: [
        {
          metric: "cpu_pct",
          latest: { t: NOW.toISOString(), value: 7 },
          points: [
            { t: "2026-11-21T09:00:00Z", avg: 5, max: 40, n: 20 },
            { t: "2026-11-21T09:20:00Z", avg: 6, max: 9, n: 20 },
          ],
        },
        {
          metric: "volume_used_bytes",
          subject: "volume_1",
          points: days.map((t, i) => ({
            t,
            avg: (600 + i * 10) * GIB,
            max: (600 + i * 10) * GIB,
            n: 480,
          })),
        },
      ],
    };
  }

  function fakeHistory(
    read: Read<MetricsHistory> = {
      ok: true,
      fetchedAt: NOW.toISOString(),
      data: history(),
    },
  ) {
    const calls: { id: string; period: string }[] = [];
    const reader: HistoryReader = {
      read(id, period) {
        calls.push({ id, period });
        return Promise.resolve(read);
      },
    };
    return { reader, calls };
  }

  const keeper = (over = {}) =>
    makeNas({ id: "a", agentHistory: true, ...over });

  test("les courbes viennent de l'agent", async () => {
    const { reader, calls } = fakeHistory();
    const read = await readCurves([keeper()], "24h", NOW, reader);
    expect(calls).toEqual([{ id: "a", period: "24h" }]);
    expect(read.curves.get("a")?.cpu.map((p) => [p.v, p.max])).toEqual([
      [5, 40],
      [6, 9],
    ]);
    expect(read.failure).toBeNull();
  });

  test("sur une autre période, la même source", async () => {
    const { reader, calls } = fakeHistory();
    const curves = await fleetCurves([keeper()], "7d", NOW, reader);
    expect(calls).toEqual([{ id: "a", period: "7d" }]);
    expect(curves.get("a")?.cpu).toHaveLength(2);
  });

  test("historique illisible : pas de courbe, la raison", async () => {
    const { reader } = fakeHistory({
      ok: false,
      reason: {
        en: "l'agent n'a pas répondu à temps",
        fr: "l'agent n'a pas répondu à temps",
      },
    });
    const read = await readCurves([keeper()], "24h", NOW, reader);
    expect(read.curves.size).toBe(0);
    expect(read.failure?.fr).toBe(
      "historique de l'agent illisible (l'agent n'a pas répondu à temps)",
    );
  });

  test("parc mêlé : l'agent et le fictif ont leurs courbes, l'agent sans historique aucune", async () => {
    const { reader, calls } = fakeHistory();
    const curves = await fleetCurves(
      [
        keeper(),
        makeNas({ id: "b" }),
        makeNas({ id: "c", live: false, vitals: { ...makeNas().vitals } }),
      ],
      "24h",
      NOW,
      reader,
    );
    expect(calls.map((c) => c.id)).toEqual(["a"]);
    expect([...curves.keys()].sort()).toEqual(["a", "c"]);
  });

  test("remplissage et date de remplissage tirés de l'agent", async () => {
    const { reader, calls } = fakeHistory();
    const volume = makeVolume({
      id: "volume_1",
      totalBytes: 1000 * GIB,
      usedBytes: 890 * GIB,
    });
    const h = await volumeHistory(keeper(), volume, NOW, reader);
    expect(calls).toEqual([{ id: "a", period: "30d" }]);
    expect(h.points[0].v).toBe(60);
    expect(h.forecast.kind).toBe("date");
    const none = await volumeHistory(
      keeper(),
      makeVolume({ id: "volume_9", totalBytes: 1000 * GIB }),
      NOW,
      reader,
    );
    expect(none.forecast).toEqual({ kind: "unknown" });
  });

  test("date de remplissage : seuls les NAS dont le remplissage n'est pas OK sont lus", async () => {
    const { reader, calls } = fakeHistory();
    const volume = makeVolume({
      id: "volume_1",
      totalBytes: 1000 * GIB,
      usedBytes: 890 * GIB,
    });
    const full = keeper({
      volumes: [volume],
      checks: [makeCheck({ id: "storage.volume_usage", status: "warning" })],
    });
    const calm = keeper({ id: "b", volumes: [volume] });
    const dates = await fillDates([full, calm], NOW, reader);
    expect(calls.map((c) => c.id)).toEqual(["a"]);
    expect([...dates.keys()]).toEqual(["a"]);
    const f = await volumeForecast(full, volume, NOW, reader);
    expect(f.kind === "date" && dates.get("a")).toBe(
      f.kind === "date" ? f.at : null,
    );
  });

  test("sans historique : aucune courbe, date inconnue, rien n'est lu", async () => {
    const { reader, calls } = fakeHistory();
    const nas = makeNas({ id: "a" });
    expect((await fleetCurves([nas], "24h", NOW, reader)).size).toBe(0);
    expect(
      await volumeForecast(nas, makeVolume({ totalBytes: 1 }), NOW, reader),
    ).toEqual({ kind: "unknown" });
    expect(calls).toHaveLength(0);
  });
});
