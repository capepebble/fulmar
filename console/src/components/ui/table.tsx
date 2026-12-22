import type { ReactNode } from "react";

export interface Column {
  label: string;
  /** `name` ouvre la fiche, `state` se lit tout de suite à sa droite ; le reste vient dessous. */
  kind?: "name" | "state";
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
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    // biome-ignore lint/a11y/noRedundantRoles: en grille, un tableau perd son rôle.
    <table className="tbl" role="table" aria-label={label}>
      {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
      <thead role="rowgroup">
        {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
        <tr role="row">
          {columns.map((c) => (
            // biome-ignore lint/a11y/noRedundantRoles: même raison.
            <th key={c.label} scope="col" role="columnheader">
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      {/* biome-ignore lint/a11y/noRedundantRoles: même raison. */}
      <tbody role="rowgroup">
        {rows.map((r) => (
          // biome-ignore lint/a11y/noRedundantRoles: même raison.
          <tr key={r.key} role="row">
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
        ))}
      </tbody>
    </table>
  );
}
