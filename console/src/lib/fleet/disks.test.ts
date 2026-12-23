import { describe, expect, test } from "vitest";
import { makeNas } from "@/test/nas";
import { diskSentence, diskVerdict, wearText } from "./disks";
import type { Disk } from "./types";

const disk = (over: Partial<Disk>): Disk => ({
  bay: 1,
  healthy: true,
  size: "10,9 To",
  temp: 31,
  smart: "normal",
  status: "normal",
  device: "sata1",
  model: "ST12000NM001G-2MV103",
  hours: null,
  sizeBytes: 12_000_138_625_024,
  ...over,
});
describe("verdict d'un disque", () => {
  test("l'état lu par l'agent", () => {
    expect(diskVerdict(disk({}), "fr")).toEqual({ tone: "ok", label: "Sain" });
    expect(diskVerdict(disk({ healthy: false }), "fr")).toEqual({
      tone: "crit",
      label: "En mauvais état",
    });
  });
  test("en anglais", () => {
    expect(diskVerdict(disk({ healthy: false }), "en")).toEqual({
      tone: "crit",
      label: "In bad health",
    });
  });
});

describe("un disque dans aucun groupe de stockage (2026-12-23)", () => {
  const unused = disk({ status: "not_use" });
  test("ni sain ni malade : inutilisé, et la page le dit", () => {
    expect(diskVerdict(unused, "fr")).toEqual({
      tone: "off",
      label: "Inutilisé",
    });
    expect(diskVerdict(unused, "en").label).toBe("Unused");
    expect(diskVerdict({ ...unused, healthy: false }, "fr").tone).toBe("crit");
  });
  test("la phrase le compte à part, pas parmi ceux mis de côté", () => {
    const nas = makeNas({ disks: [disk({}), disk({ bay: 2 }), unused] });
    expect(diskSentence(nas, "fr")).toBe("3 disques, 1 inutilisé");
    expect(diskSentence(nas, "en")).toBe("3 disks, 1 unused");
  });
});

describe("un disque mis de côté (2026-12-23)", () => {
  const aside = (kind: "ignored" | "later") =>
    disk({
      wear: {
        reallocated: 287,
        pending: 0,
        uncorrectable: 15,
        crc: 0,
        ssdLife: null,
        lastTest: "completed",
        name: "Drive 7",
        status: null,
        aside: { kind, until: null, note: "" },
      },
    });
  test("il ne colore plus rien, et le dit", () => {
    expect(diskVerdict(aside("ignored"), "fr")).toEqual({
      tone: "off",
      label: "Ignoré",
    });
    expect(diskVerdict(aside("later"), "en")).toEqual({
      tone: "off",
      label: "Later",
    });
  });
  test("la phrase le compte à part, jamais parmi les disques sains", () => {
    const nas = makeNas({ disks: [disk({}), aside("ignored")] });
    expect(diskSentence(nas, "fr")).toBe("2 disques, 1 mis de côté");
    expect(diskSentence(nas, "en")).toBe("2 disks, 1 set aside");
  });
});

describe("usure d'un disque (SMART, 2026-11-26)", () => {
  const wear = (w: Partial<NonNullable<ReturnType<typeof disk>["wear"]>>) => ({
    reallocated: 0,
    pending: 0,
    uncorrectable: 0,
    crc: 0,
    ssdLife: null,
    lastTest: "completed",
    status: null,
    ...w,
  });
  test("le verdict de l'agent passe avant l'état de DSM", () => {
    expect(
      diskVerdict(disk({ wear: wear({ status: "failed" }) }), "fr"),
    ).toEqual({ tone: "crit", label: "Faiblit" });
    expect(
      diskVerdict(disk({ wear: wear({ status: "warning" }) }), "en"),
    ).toEqual({ tone: "warn", label: "Watch" });
    expect(diskVerdict(disk({ wear: wear({}) }), "fr")).toEqual({
      tone: "ok",
      label: "Sain",
    });
  });
  test("ne dit que ce qui compte, dans les deux langues", () => {
    expect(wearText(wear({}), "fr")).toBe(null);
    expect(wearText(wear({ reallocated: 8, pending: 2, crc: 1 }), "fr")).toBe(
      "8 secteurs réalloués, 2 en attente, 1 erreur de câble",
    );
    expect(wearText(wear({ ssdLife: 37 }), "en")).toBe("37% life left");
    expect(wearText(wear({ lastTest: "damage" }), "en")).toBe(
      "last SMART test: attention required",
    );
  });
});

describe("les disques en une phrase", () => {
  const weak = disk({
    wear: {
      reallocated: 281,
      pending: 0,
      uncorrectable: 15,
      crc: 0,
      ssdLife: null,
      lastTest: null,
      status: "failed",
    },
  });
  test("le mot de la phrase est celui de la ligne", () => {
    const nas = makeNas({ disks: [disk({}), weak, disk({ healthy: false })] });
    expect(diskSentence(nas, "fr")).toBe(
      "3 disques, 1 en mauvais état, 1 faiblit",
    );
    expect(diskSentence(nas, "en")).toBe(
      "3 disks, 1 in bad health, 1 weakening",
    );
    const two = makeNas({ disks: [weak, weak] });
    expect(diskSentence(two, "fr")).toBe("2 disques, 2 faiblissent");
  });
});
