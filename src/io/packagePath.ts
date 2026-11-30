// Where a robot description's references point: a mesh, an included xacro or
// a YAML file, written as `package://pkg/…`, `file://…`, `$(find pkg)/…` or a
// plain path, and found among the files that came along by the end of their
// path.
import type { Companion } from './import';

/**
 * The path inside the package: `package://pkg/meshes/a.stl` → `meshes/a.stl`;
 * a plain or `file://` path as it is, without a root or a drive to start
 * from. The caller looks for the path in the folders around the URDF, so it
 * must not lead out of them: every `..` is worked out here, and a plain path
 * loses the ones that would climb above where it starts. Empty for a
 * reference that is refused: a package path that climbs out of its package,
 * or an address that is not a file (`http://…`).
 */
export function meshPath(filename: string): string {
  const slashes = filename.trim().replace(/\\/g, '/');
  const scheme = /^(package|model):\/\/[^/]+\/(.*)$/i.exec(slashes);
  if (!scheme && /^(?!file:)[a-z][a-z0-9+.-]*:\/\//i.test(slashes)) return '';
  const path = (scheme ? scheme[2] : slashes.replace(/^file:\/\//i, '')).replace(/^\/+/, '').replace(/^[a-z]:\//i, '');
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length) parts.pop();
    else if (scheme) return '';
  }
  return parts.join('/');
}

/** The companion a reference names: by the longest tail of its path that a companion's name ends with, down to the bare file name, ignoring case. */
export function findCompanion<T extends Companion>(companions: T[], filename: string): T | undefined {
  const parts = meshPath(filename).toLowerCase().split('/').filter(Boolean);
  for (let from = 0; from < parts.length; from++) {
    const tail = parts.slice(from).join('/');
    const found = companions.find((c) => {
      const name = c.name.replace(/\\/g, '/').toLowerCase();
      return name === tail || name.endsWith(`/${tail}`);
    });
    if (found) return found;
  }
  return undefined;
}
