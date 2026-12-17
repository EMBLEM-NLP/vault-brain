export interface Manifest {
  spec_version?: number;
  vault: { name: string; description?: string; source?: string };
  links: { style: string; resolution: string; id_field: string };
  taxonomy: { folders: Record<string, string>; moc_glob?: string };
  frontmatter: { all: string[]; by_type: Record<string, string[]> };
  relations?: Record<string, { from: string; to: string; kind: string }>;
  retrieval?: {
    chunk?: string;
    summary_field?: string;
    embed_text?: string[];
    exclude_types?: string[];
  };
}

export interface Note {
  id: string; // stable id (manifest.links.id_field, e.g. slug)
  path: string; // vault-relative path without .md
  file: string; // vault-relative path with .md
  type: string;
  title: string;
  summary: string;
  aliases: string[];
  tags: string[];
  frontmatter: Record<string, unknown>;
  body: string;
  outlinks: string[]; // resolved note paths
  relations: Array<{ kind: string; to: string }>;
  okf?: { trustTier: 'unverified' | 'machine-confirmed' | 'human-reviewed'; staleAfter?: number | null };
}

export interface VaultModel {
  root: string;
  standaloneOkf?: true;
  manifest: Manifest;
  notes: Note[];
  byId: Map<string, Note>;
  byPath: Map<string, Note>;
  backlinks: Map<string, string[]>;
  sectionSources?: Map<string, string>; // verified original HTML deep links by section ID
}

export interface SearchHit {
  id: string;
  path: string;
  title: string;
  score: number;
  snippet: string;
  breadcrumb?: string[]; // ancestor section titles (root -> immediate parent)
}

export interface SectionHit {
  id: string; // chunk id: `${noteId}#${anchor}` (or the note id for a lead chunk)
  noteId: string;
  path: string;
  noteTitle: string;
  heading: string;
  anchor: string;
  score: number;
  snippet: string;
  breadcrumb?: string[];
}
