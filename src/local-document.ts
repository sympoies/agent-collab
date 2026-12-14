// Where the local folder document lives. It is a separate HTML document (local/index.html) with a
// policy that allows no network connection; the main page links to it and back (docs/design.md,
// section 6). The path is relative to the deployment's base path, so it works under any base.

const LOCAL_DOCUMENT_DIRECTORY = "local/";

/** The URL of the local folder document, for a deployment whose base path is `baseUrl`. */
export function localDocumentUrl(baseUrl: string): string {
  return `${baseUrl}${LOCAL_DOCUMENT_DIRECTORY}`;
}
