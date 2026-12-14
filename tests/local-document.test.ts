import { describe, expect, it } from "vitest";

import { localDocumentUrl } from "../src/local-document";

describe("localDocumentUrl", () => {
  it("places the local folder document under the deployment's base path", () => {
    expect(localDocumentUrl("/")).toBe("/local/");
    expect(localDocumentUrl("/agent-collab/")).toBe("/agent-collab/local/");
  });
});
