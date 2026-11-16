/** The first stored chemical alias labels compact result and family links. */
export function chemicalListLabel(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  return value.split("=")[0]?.trim() || fallback;
}
