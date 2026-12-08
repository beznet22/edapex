/**
 * One normalisation for subject codes, shared by the scanner, the year rollover and the catalogue.
 *
 * Before this there were three copies — two byte-identical, one different — spread across
 * `scan-subject-match.ts`, `year-bootstrap.service.ts` and `year-bootstrap.repo.ts`. Each was
 * internally consistent so nothing was broken, but a change to one and not the others would have
 * made the same subject match in one path and not another. That is the kind of divergence nobody
 * looks for, because each path keeps working on its own.
 *
 * ## What the rule is, and why
 *
 * Uppercase, drop everything that is not alphanumeric **or `/`**, then sort the slash-separated
 * segments.
 *
 * - **Case and spaces are noise.** The catalogue is hand-maintained and spells the same code several
 *   ways.
 * - **`/` is significant.** `CLL/JP` and `JP/CLL` are one compound code printed in two orders, so
 *   the segments are sorted to make them agree. But `CLLJP` is a *different* code, and `PSRN` must
 *   stay distinct from `PSRN/QR` — dropping the slash would collapse them and the scanner would
 *   report an ambiguity it cannot resolve.
 * - **The consequence, stated rather than hidden:** `H-W` normalises to `HW`, not `H/W`. A hyphen
 *   spelling is therefore not caught as a duplicate of a slash spelling. Consistency with the
 *   scanner matters more than catching that one form, because a check stricter than the reader would
 *   reject a pair the reader would have matched cleanly.
 */
export const normaliseSubjectCode = (code: string | null | undefined): string =>
  (code ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .sort()
    .join("/");

/**
 * Subject **names** are compared more loosely than codes.
 *
 * `&` and `AND` are used interchangeably in the catalogue ("CULTURAL & CREATIVE ART" vs "CULTURAL
 * CREATIVE ART"), and punctuation is inconsistent. Slashes carry no meaning in a name, so unlike the
 * code rule they are dropped here.
 */
export const normaliseSubjectName = (name: string | null | undefined): string =>
  (name ?? "")
    .toUpperCase()
    .replace(/&/g, "AND")
    .replace(/[^A-Z0-9]/g, "");

/**
 * Class and section names use the same loose rule as subject names — `MIDDLE  BASIC 4` (double
 * space) and `MIDDLE BASIC 4` are one class, and the live data contains both.
 */
export const normaliseClassName = (name: string | null | undefined): string =>
  (name ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
