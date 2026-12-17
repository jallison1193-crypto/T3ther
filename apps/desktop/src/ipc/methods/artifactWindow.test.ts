import { describe, expect, it } from "vite-plus/test";

import { artifactWindowDocument } from "./artifactWindow.ts";

describe("artifact window document", () => {
  it("keeps the signed page in an opaque sandbox and escapes the title and URL", () => {
    const html = artifactWindowDocument(
      '</title><script>alert("title")</script>',
      "https://example.net/api/assets/ticket/report.html?first=1&second=2#theme",
      "test-nonce",
    );

    expect(html).not.toContain("<script>");
    expect(html).toContain("first=1&amp;second=2#theme");
    expect(html).toContain('sandbox="allow-scripts allow-forms"');
    expect(html).toContain('referrerpolicy="no-referrer"');
  });

  it.each(["javascript:alert(1)", "file:///api/assets/private.html", "https://example.net/other"])(
    "rejects a non-asset frame URL %s",
    (url) => expect(artifactWindowDocument("Report", url, "test-nonce")).not.toContain("<iframe"),
  );
});
