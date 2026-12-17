/**
 * Version strings are compared numerically segment by segment ("1.0.10" > "1.0.9").
 * Anything that is not a dotted number run is rejected by the manifest validator before
 * it gets here, so this helper only has to be correct for clean versions.
 */
export function compareVersions(left: string, right: string): number {
  const a = left.split(".");
  const b = right.split(".");
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const segmentA = Number(a[index] ?? 0);
    const segmentB = Number(b[index] ?? 0);
    if (segmentA > segmentB) return 1;
    if (segmentA < segmentB) return -1;
  }
  return 0;
}

/** Dotted numeric version: at least one segment, at most four, digits only. */
export function isDottedVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,4}(\.\d{1,4}){0,3}$/.test(value);
}
