// A local folder the reader picked or remembered, before it is opened: the source that reads it and
// its display name. The picker, the file-list fallback and the remembered folder all produce one.

import type { MessageSource } from "./types";

export interface LocalFolderOpen {
  readonly source: MessageSource;
  readonly name: string;
  /** The source cannot observe changes after selection. */
  readonly snapshot?: boolean;
  /** Keeps this folder for the next visit; set when the browser can remember it. */
  readonly remember?: () => Promise<void>;
}

/** Files from a directory input, or a folder dropped on the local folder document. */
export type LocalFolderSelection =
  | { readonly kind: "files"; readonly files: readonly File[] | FileList }
  | { readonly kind: "drop"; readonly dataTransfer: DataTransfer };
