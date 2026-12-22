"use client";

import { useEffect } from "react";

/** Ouvre et montre le contrôle désigné par l'adresse (`#access.firewall`). */
export function OpenFromHash() {
  useEffect(() => {
    function open() {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      const el = document.getElementById(id);
      // Le contrôle, et le groupe replié qui le contient (« au vert »).
      for (
        let fold = el?.closest("details");
        fold;
        fold = fold.parentElement?.closest("details")
      )
        fold.open = true;
      el?.scrollIntoView({ block: "start" });
    }
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  return null;
}
