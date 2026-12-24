import { Fragment, type ReactNode } from "react";

export interface Column {
  label: string;
  /** `name` ouvre la fiche, `state` se lit tout de suite à sa droite ; le reste vient dessous, et
   * `action`, le geste de la ligne, sans titre. */
  kind?: "name" | "state" | "action";
}

/** Un tableau de la page d'un NAS. Sous 900 px, une fiche par ligne : le nom et l'état d'abord,
 * chaque autre valeur avec son titre ; plus rien ne sort de l'écran sans le dire (revue du
 * 2026-12-21). Les rôles sont écrits : un tableau mis en grille perd les siens. */
export function DataTable({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: Column[];
  /** `detail` : ce que déplie le geste d'une ligne, sur toute la largeur, juste dessous. */
  rows: { key: string; cells: ReactNode[]; detail?: ReactNode }[];
}) {
  return (
    // biome-ignore lint/a11y/noRedundantRoles: en grille, un tableau perd son rôle.
    <table className="tbl" role="table" aria-label={label}>
      {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
      <thead role="rowgroup">
        {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
        <tr role="row">
          {columns.map((c) => (
            <th
              key={c.label}
              scope="col"
              // biome-ignore lint/a11y/noRedundantRoles: même raison.
              role="columnheader"
              data-kind={c.kind}
            >
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
      <tbody role="rowgroup">
        {rows.map((r) => (
          <Fragment key={r.key}>
            {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
            <tr role="row" data-open={r.detail ? "" : undefined}>
              {columns.map((c, i) => (
                <td
                  key={c.label}
                  // biome-ignore lint/a11y/noRedundantRoles: même raison.
                  role="cell"
                  data-kind={c.kind}
                  data-label={c.label}
                >
                  {r.cells[i]}
                </td>
              ))}
            </tr>
            {r.detail ? (
              // biome-ignore lint/a11y/noRedundantRoles: même raison.
              <tr className="tbl-detail" role="row">
                {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
                <td role="cell" colSpan={columns.length}>
                  {r.detail}
                </td>
              </tr>
            ) : null}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
