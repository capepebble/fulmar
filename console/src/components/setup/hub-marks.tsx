import { hubMarks } from "@/lib/agents/releveur";

/** Le hub que nomme un texte : sa clé et, par le relais, sa boîte. Ce que la page « Vérifier un
 * texte » demande de comparer, car l'adresse du relais est la même pour tous. */
export function HubMarks({
  text,
  t,
}: {
  text: string;
  t: (en: string, fr: string) => string;
}) {
  const { hub, box } = hubMarks(text);
  if (!hub) return null;
  return (
    <p className="meta m-0">
      {t("This hub's key: ", "Clé de ce hub : ")}
      <code className="font-mono">{hub}…</code>
      {box ? (
        <>
          <br />
          {t("This NAS's relay box: ", "Boîte de ce NAS au relais : ")}
          <code className="break-all font-mono">{box}</code>
        </>
      ) : null}
    </p>
  );
}
