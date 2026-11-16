import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { chemicalPageNames, createPageStatusLoader, hasSavedChemicalPage, PAGE_STATUS_CHANGED, type PageStatus } from "./pageStatus";

const loadStatus = createPageStatusLoader(async (names) => {
  const response = await api.post<{ exists: PageStatus }>("/pages/status", { names });
  return response.data.exists;
});

export function useChemicalPageStatus(id?: string | null, smiles?: string | null): boolean | undefined {
  const [result, setResult] = useState<{ identity: string; exists: boolean } | null>(null);
  const identity = JSON.stringify([id, smiles]);

  useEffect(() => {
    let active = true;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      setResult(null);
      void loadStatus(chemicalPageNames(id, smiles)).then(
        (status) => { if (active && current === generation) setResult({ identity, exists: hasSavedChemicalPage(status, id, smiles) }); },
        () => { if (active && current === generation) setResult(null); },
      );
    };

    refresh();
    window.addEventListener(PAGE_STATUS_CHANGED, refresh);
    return () => {
      active = false;
      window.removeEventListener(PAGE_STATUS_CHANGED, refresh);
    };
  }, [id, smiles, identity]);

  return result?.identity === identity ? result.exists : undefined;
}
