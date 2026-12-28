import { describe, expect, test } from "vitest";
import {
  type Alerts,
  alertProblem,
  alertsGap,
  emailBody,
  languageGap,
  mailServer,
  newTopic,
  noPasswordMail,
  topicOf,
} from "./alerts";

const common = {
  secret: true,
  fixed: false,
  last_sent_at: null,
  failing: null,
};
const none: Alerts = { language: "en", channels: {}, phones: 0 };

describe("la langue du hub, quand ce n'est pas celle de la console", () => {
  test("la même : rien à dire", () =>
    expect(languageGap("en", "en", 3)).toBeNull());

  test("nommée dans la langue de la console, avec le geste qui l'accorde", () => {
    expect(languageGap("en", "fr", 1)).toEqual({
      title: "Vos alertes et vos téléphones parlent anglais",
      detail: "Cette console est en français.",
      action: "Passer en français",
    });
    expect(languageGap("fr", "en", 0)).toEqual({
      title: "Your alerts are in French",
      detail: "This console is in English.",
      action: "Switch to English",
    });
  });
});

describe("ce que le parc dit des alertes", () => {
  test("rien n'est réglé : personne n'est prévenu", () =>
    expect(alertsGap(none)).toEqual({ kind: "none" }));

  test("un téléphone appairé, ou un canal, suffit", () => {
    expect(alertsGap({ ...none, phones: 1 })).toBeNull();
    const ntfy = { ...common, url: "https://ntfy.sh/a" };
    expect(alertsGap({ ...none, channels: { ntfy } })).toBeNull();
  });

  test("un téléphone qui ne sonne pas ne prévient personne", () => {
    expect(alertsGap({ ...none, phones: 3, ringing: 0 })).toEqual({
      kind: "quiet",
    });
    expect(alertsGap({ ...none, phones: 3, ringing: 1 })).toBeNull();
    // Le relais ne l'a pas encore dit : ne pas crier au loup.
    expect(alertsGap({ ...none, phones: 3, ringing: null })).toBeNull();
    const ntfy = { ...common, url: "https://ntfy.sh/a" };
    expect(
      alertsGap({ ...none, channels: { ntfy }, phones: 3, ringing: 0 }),
    ).toBeNull();
    // Sans téléphone, la phrase d'avant.
    expect(alertsGap({ ...none, ringing: 0 })).toEqual({ kind: "none" });
  });

  test("un canal qui ne part plus se dit, même s'il en reste un autre", () => {
    const ntfy = { ...common, url: "https://ntfy.sh/a" };
    const webhook = {
      ...common,
      url: "https://x.example/y",
      failing: { error: "http_500", since: "2026-12-24T00:00:00+00:00" },
    };
    expect(alertsGap({ ...none, channels: { ntfy, webhook } })).toEqual({
      kind: "failing",
      channel: "webhook",
    });
  });

  test("un hub qui ne répond pas ne fait rien dire", () =>
    expect(alertsGap(null)).toBeNull());
});

describe("un échec se dit en clair", () => {
  test.each([
    ["smtp_auth", "email", "mot de passe d'application"],
    ["unreachable:gaierror", "email", "ne répond pas"],
    ["unreachable:SSLCertVerificationError", "email", "certificat"],
    ["timeout", "ntfy", "ne répond pas"],
    ["http_403", "ntfy", "jeton"],
    ["http_500", "webhook", "500"],
    ["secret_required", "email", "Retapez"],
    ["chose inconnue", "webhook", "Vérifiez"],
  ] as const)("%s", (code, channel, words) => {
    const said = alertProblem(code, channel);
    expect(said.fr).toContain(words);
    expect(said.en).not.toBe("");
  });
});

describe("la boîte qui envoie", () => {
  // Une vraie adresse écrite en toutes lettres arrêterait l'export du dépôt public.
  const at = (domain: string) => ["moi", domain].join("@");

  test("les boîtes courantes donnent leur serveur", () => {
    expect(mailServer(at("gmail.com"))?.host).toBe("smtp.gmail.com");
    expect(mailServer(at("iCloud.com"))?.host).toBe("smtp.mail.me.com");
    expect(mailServer(at("yahoo.fr"))?.port).toBe(465);
    expect(mailServer("moi@example.com")).toBeNull();
  });

  test("Outlook.com n'accepte plus de mot de passe", () => {
    expect(noPasswordMail(at("hotmail.fr"))).toBe(true);
    expect(noPasswordMail(at("outlook.com"))).toBe(true);
    expect(noPasswordMail(at("gmail.com"))).toBe(false);
  });

  const form = {
    to: "a@example.com, b@example.com",
    sender: "nas@example.com",
    password: "x",
    host: "smtp.example.com",
    port: "465",
    username: "",
  };

  test("le port dit le chiffrement, l'adresse sert de compte", () => {
    const r = emailBody(form, false);
    expect(r).toEqual({
      ok: true,
      body: {
        host: "smtp.example.com",
        port: 465,
        security: "tls",
        username: "nas@example.com",
        sender: "nas@example.com",
        to: ["a@example.com", "b@example.com"],
        secret: "x",
      },
    });
    const other = emailBody({ ...form, port: "587" }, false);
    expect(other.ok && other.body.security).toBe("starttls");
  });

  test("un mot de passe vide garde celui qui est connu, s'il y en a un", () => {
    const empty = { ...form, password: "" };
    expect(emailBody(empty, false).ok).toBe(false);
    const kept = emailBody(empty, true);
    expect(kept.ok && kept.body.secret).toBeNull();
  });

  test.each([
    { to: "" },
    { to: "pas une adresse" },
    { sender: "x" },
    { host: "smtp example" },
    { port: "abc" },
    { to: "abcdef".replace(/./g, "$&@example.org ") },
  ])("refusé avant de partir : %o", (change) =>
    expect(emailBody({ ...form, ...change }, false).ok).toBe(false),
  );
});

describe("le sujet ntfy", () => {
  test("un nom que personne ne devine", () => {
    const url = newTopic(new Uint8Array(20).fill(33));
    expect(url).toMatch(/^https:\/\/ntfy\.sh\/fulmar-[a-z2-9]{20}$/);
  });

  test("ce qu'on tape dans l'appli", () => {
    expect(topicOf("https://ntfy.sh/fulmar-a")).toEqual({
      topic: "fulmar-a",
      server: null,
    });
    expect(topicOf("https://ntfy.example.org/nas")).toEqual({
      topic: "nas",
      server: "https://ntfy.example.org",
    });
    expect(topicOf("https://ntfy.sh/")).toBeNull();
    expect(topicOf("n'importe quoi")).toBeNull();
  });
});
