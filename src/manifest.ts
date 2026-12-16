import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { Manifest } from './types.js';

/** A missing manifest selects standalone OKF. An invalid manifest remains an error. */
export async function loadManifest(vaultRoot: string): Promise<Manifest | undefined> {
  const dir = path.join(vaultRoot, '.brain');
  const p = path.join(dir, 'manifest.yaml');
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return;
    if (!(await fs.lstat(p)).isFile()) {
      throw new Error('Vault manifest must be a regular file inside a .brain directory');
    }
    const m = YAML.parse(await fs.readFile(p, 'utf8')) as Manifest;
    validateManifest(m);
    return m;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** The manifest schema version this engine understands. */
export const SUPPORTED_SPEC_VERSION = 1;

/** Throw if the manifest is missing required sections or declares an unsupported version. */
export function validateManifest(m: Manifest): void {
  for (const k of ['vault', 'links', 'taxonomy', 'frontmatter'] as const) {
    if (!m || !m[k]) throw new Error(`manifest missing required section "${k}"`);
  }
  // spec_version is optional, but if present it must match what we support.
  if (m.spec_version != null && m.spec_version !== SUPPORTED_SPEC_VERSION) {
    throw new Error(
      `unsupported manifest spec_version ${m.spec_version} (this engine supports ${SUPPORTED_SPEC_VERSION})`,
    );
  }
  if (!m.links.id_field) throw new Error('manifest.links.id_field is required');
  if (!m.taxonomy.folders || Object.keys(m.taxonomy.folders).length === 0) {
    throw new Error('manifest.taxonomy.folders is required');
  }
}
