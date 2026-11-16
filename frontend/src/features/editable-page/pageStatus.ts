export type PageStatus = Record<string, boolean>;
export const PAGE_STATUS_CHANGED = "editable-page-status-changed";

// Coalesce links mounted together into one request; keep no persistent cache.
export function createPageStatusLoader(fetchStatus: (names: string[]) => Promise<PageStatus>) {
  let queued: { names: string[]; resolve: (status: PageStatus) => void; reject: (error: unknown) => void }[] = [];

  return (names: string[]): Promise<PageStatus> => new Promise((resolve, reject) => {
    queued.push({ names, resolve, reject });
    if (queued.length !== 1) return;

    setTimeout(() => {
      const batch = queued;
      queued = [];
      const names = [...new Set(batch.flatMap((request) => request.names))];
      fetchStatus(names).then(
        (status) => batch.forEach((request) => request.resolve(status)),
        (error) => batch.forEach((request) => request.reject(error)),
      );
    }, 0);
  });
}

export function chemicalPageNames(id?: string | null, smiles?: string | null): string[] {
  return [...new Set([id ? `chemical:${id}` : null, smiles].filter((name): name is string => Boolean(name)))];
}

export function hasSavedChemicalPage(status: PageStatus, id?: string | null, smiles?: string | null): boolean {
  return chemicalPageNames(id, smiles).some((name) => status[name] === true);
}
