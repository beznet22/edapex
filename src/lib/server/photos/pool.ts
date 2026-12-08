import path from "node:path";
import { access, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { WORKSPACE_ROOT } from "../workspace/paths";

/**
 * The photo claim pool.
 *
 * Admins drop photos into a class's pool; a teacher opens the gallery, sees every photo waiting for
 * the pupils on their roster, and claims one to a pupil. Claiming moves the file out of the pool
 * into the pupil's photo, so a claimed photo is gone from the pool and cannot be claimed twice.
 *
 * ## Why the path is flat
 *
 * `.workspaces/<school>/photos/<classId>-<sectionId>/` — deliberately not the `AY…/<class>_<section>`
 * tree the rest of the workspace uses. This surface is being rebuilt, and the year segment buys
 * nothing here: a photo belongs to a class, and carry-over between years is not a thing anyone
 * asked for. A short, obvious path is easier to inspect on disk and impossible to mis-scope.
 *
 * `classId-sectionId` rather than names, because a name can change and a rename must not orphan a
 * pool. The display name is resolved from the database when the gallery renders.
 *
 * ## What a file here is
 *
 * `<sha256>.<ext>` plus a `<sha256>.json` sidecar holding the original filename and who uploaded
 * it. Content-addressed, so the same photo uploaded twice collapses to one file and a claim cannot
 * be confused about which bytes it moved.
 */

/**
 * A pool is identified by a key: `"<classId>-<sectionId>"` for a class, or `"unplaced"`.
 *
 * `unplaced` exists for photos that arrive without a class — the legacy import had no class in its
 * sidecar, and only filenames to go on. Rather than guess a class from a name (which would silently
 * misfile a child's photo), they wait here and an admin assigns each one deliberately.
 */
export type PoolKey = string;

export const UNPLACED_POOL: PoolKey = "unplaced";

/** Parses a pool key into its class pair, or null for a pool that is not a class. */
export function parsePoolKey(key: PoolKey): { classId: number; sectionId: number } | null {
  const match = /^(\d+)-(\d+)$/.exec(key);
  if (!match) return null;
  return { classId: Number(match[1]), sectionId: Number(match[2]) };
}

/** `<school>/photos/<key>` — everything about one pool. */
export function photoPoolDir(input: { schoolId: number; key: PoolKey }): string {
  // The key is interpolated into a path, so it is validated rather than trusted.
  if (!/^([0-9]+-[0-9]+|unplaced)$/.test(input.key)) {
    throw new Error(`Invalid photo pool key: ${input.key}`);
  }
  return path.join(WORKSPACE_ROOT, String(input.schoolId), "photos", input.key);
}

/** Every pool directory for a school, as `{ key, classId, sectionId, dir }`. */
export async function listPhotoPools(input: { schoolId: number }): Promise<
  { key: PoolKey; classId: number | null; sectionId: number | null; dir: string }[]
> {
  const root = path.join(WORKSPACE_ROOT, String(input.schoolId), "photos");
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    // No pool yet is an empty pool, not an error — the directory is created on first upload.
    return [];
  }

  const pools: { key: PoolKey; classId: number | null; sectionId: number | null; dir: string }[] = [];
  for (const name of names) {
    if (!/^([0-9]+-[0-9]+|unplaced)$/.test(name)) continue;
    const parsed = parsePoolKey(name);
    pools.push({
      key: name,
      classId: parsed?.classId ?? null,
      sectionId: parsed?.sectionId ?? null,
      dir: path.join(root, name),
    });
  }
  return pools;
}

export type PoolPhoto = {
  contentHash: string;
  ext: string;
  /** `/api/photos/pool-file/<classId>-<sectionId>/<hash>.<ext>` */
  url: string;
  size: number;
  originalName: string | null;
  uploadedAt: string | null;
  uploadedBy: number | null;
};

const IMAGE_EXT = ["jpg", "jpeg", "png", "webp"] as const;

const sidecarFor = (dir: string, hash: string): string => path.join(dir, `${hash}.json`);

/**
 * Photos waiting in one class's pool.
 *
 * Only image extensions are listed; a stray `.json` sidecar or a `.DS_Store` must never surface as a
 * claimable row. A missing sidecar is tolerated — the photo is real even if its metadata is not.
 */
export async function listPoolPhotos(input: {
  schoolId: number;
  key: PoolKey;
}): Promise<PoolPhoto[]> {
  const dir = photoPoolDir(input);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }

  const photos: PoolPhoto[] = [];
  for (const name of names) {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) continue;
    const hash = name.slice(0, dot);
    const ext = name.slice(dot + 1).toLowerCase();
    if (!(IMAGE_EXT as readonly string[]).includes(ext)) continue;

    let size = 0;
    try {
      size = (await stat(path.join(dir, name))).size;
    } catch {
      continue;
    }

    let originalName: string | null = null;
    let uploadedAt: string | null = null;
    let uploadedBy: number | null = null;
    try {
      const raw = await readFile(sidecarFor(dir, hash), "utf8");
      const parsed = JSON.parse(raw) as {
        originalName?: unknown;
        uploadedAt?: unknown;
        uploadedBy?: unknown;
      };
      if (typeof parsed.originalName === "string") originalName = parsed.originalName;
      if (typeof parsed.uploadedAt === "string") uploadedAt = parsed.uploadedAt;
      if (typeof parsed.uploadedBy === "number") uploadedBy = parsed.uploadedBy;
    } catch {
      // No sidecar: the photo is still claimable, it just has no provenance.
    }

    photos.push({
      contentHash: hash,
      ext,
      url: `/api/photos/pool-file/${input.key}/${hash}.${ext}`,
      size,
      originalName,
      uploadedAt,
      uploadedBy,
    });
  }

  return photos.sort((a, b) => (b.uploadedAt ?? "").localeCompare(a.uploadedAt ?? ""));
}

/** Writes one compressed photo into a pool. Content-addressed, so a repeat upload is a no-op. */
export async function writePoolPhoto(input: {
  schoolId: number;
  key: PoolKey;
  contentHash: string;
  ext: string;
  bytes: Buffer;
  originalName: string;
  uploadedBy: number;
}): Promise<PoolPhoto> {
  const dir = photoPoolDir(input);
  await mkdir(dir, { recursive: true });

  const fileName = `${input.contentHash}.${input.ext}`;
  await writeFile(path.join(dir, fileName), input.bytes);

  const uploadedAt = new Date().toISOString();
  await writeFile(
    sidecarFor(dir, input.contentHash),
    JSON.stringify(
      {
        originalName: input.originalName,
        size: input.bytes.length,
        uploadedAt,
        uploadedBy: input.uploadedBy,
      },
      null,
      2
    )
  );

  return {
    contentHash: input.contentHash,
    ext: input.ext,
    url: `/api/photos/pool-file/${input.key}/${input.contentHash}.${input.ext}`,
    size: input.bytes.length,
    originalName: input.originalName,
    uploadedAt,
    uploadedBy: input.uploadedBy,
  };
}

/** Resolves a pool file by hash, refusing anything that is not a plain name. */
export async function readPoolPhoto(input: {
  schoolId: number;
  key: PoolKey;
  hash: string;
  ext: string;
}): Promise<{ bytes: Buffer; ext: string } | null> {
  // Both segments are interpolated into a path, so they are validated rather than trusted.
  if (!/^[a-f0-9]{16,128}$/i.test(input.hash)) return null;
  if (!(IMAGE_EXT as readonly string[]).includes(input.ext.toLowerCase())) return null;

  const dir = photoPoolDir(input);
  try {
    const bytes = await readFile(path.join(dir, `${input.hash}.${input.ext.toLowerCase()}`));
    return { bytes, ext: input.ext.toLowerCase() };
  } catch {
    return null;
  }
}

/** Removes a pool entry and its sidecar. Used after a claim and by the clear action. */
export async function removePoolPhoto(input: {
  schoolId: number;
  key: PoolKey;
  contentHash: string;
  ext: string;
}): Promise<void> {
  const dir = photoPoolDir(input);
  await unlink(path.join(dir, `${input.contentHash}.${input.ext}`)).catch(() => {});
  await unlink(sidecarFor(dir, input.contentHash)).catch(() => {});
}

/**
 * Moves one photo from one pool to another.
 *
 * This is how an admin files a photo that arrived without a class: pick it out of `unplaced`, send
 * it to NURSERY 1B. The file and its sidecar move together, so provenance survives the move and the
 * photo is never in two pools at once.
 *
 * Refuses to overwrite: if the destination already holds the same content hash, the source copy is
 * removed instead. Two identical photos in one pool would show as two claimable rows for the same
 * child.
 */
export async function movePoolPhoto(input: {
  schoolId: number;
  fromKey: PoolKey;
  toKey: PoolKey;
  contentHash: string;
  ext: string;
}): Promise<{ moved: boolean; deduplicated: boolean }> {
  if (input.fromKey === input.toKey) return { moved: false, deduplicated: false };

  const fromDir = photoPoolDir({ schoolId: input.schoolId, key: input.fromKey });
  const toDir = photoPoolDir({ schoolId: input.schoolId, key: input.toKey });
  const fileName = `${input.contentHash}.${input.ext}`;
  const sidecar = `${input.contentHash}.json`;

  const source = path.join(fromDir, fileName);
  const target = path.join(toDir, fileName);

  await mkdir(toDir, { recursive: true });

  try {
    await access(target);
    // Already there: same bytes, so the source is a duplicate rather than a distinct photo.
    await unlink(source).catch(() => undefined);
    await unlink(path.join(fromDir, sidecar)).catch(() => undefined);
    return { moved: false, deduplicated: true };
  } catch {
    // Not present at the destination — the normal case.
  }

  await rename(source, target);
  // The sidecar is metadata, not the photo; a missing one must not fail the move.
  await rename(path.join(fromDir, sidecar), path.join(toDir, sidecar)).catch(async () => {
    await unlink(path.join(fromDir, sidecar)).catch(() => undefined);
  });

  return { moved: true, deduplicated: false };
}

/**
 * Empties a class's pool.
 *
 * Manual and admin-only. A folder of 200 photos where 40 get claimed leaves 160 behind forever, and
 * nothing in the data says which of those were mistakes — so the decision stays with a person.
 */
export async function clearPhotoPool(input: {
  schoolId: number;
  key: PoolKey;
}): Promise<{ removed: number }> {
  const dir = photoPoolDir(input);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { removed: 0 };
  }

  let removed = 0;
  for (const name of names) {
    try {
      await unlink(path.join(dir, name));
      removed += 1;
    } catch {
      // A file that vanished mid-loop is still gone, which is what was asked for.
    }
  }
  return { removed };
}
