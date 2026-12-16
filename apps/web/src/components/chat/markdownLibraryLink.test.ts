import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownLibraryLink } from "./markdownLibraryLink";

const key = JSON.stringify(["env-1", "att-1", "thread-1", "item-1"]);
const legacy = JSON.stringify(["env-1", "att-1"]);
const open = new URLSearchParams({ open: key }).toString();
const web = { currentOrigin: "http://localhost:3773" };
const desktop = { currentOrigin: "t3code://app" };

const artifactKey = JSON.stringify(["env-1", "att-1"]);
const artifact = new URLSearchParams({ artifact: artifactKey }).toString();

describe("resolveMarkdownLibraryLink artifact links", () => {
  it("opens a page's latest version from a relative or same-origin link", () => {
    expect(resolveMarkdownLibraryLink(`/library?${artifact}`, web)).toBe(`/library?${artifact}`);
    expect(resolveMarkdownLibraryLink(`/projects/a%2Fb/library?${artifact}`, desktop)).toBe(
      `/projects/a%2Fb/library?${artifact}`,
    );
    expect(
      resolveMarkdownLibraryLink(`http://localhost:3773/library?${artifact}&x=1#top`, web),
    ).toBe(`/library?${artifact}`);
    expect(resolveMarkdownLibraryLink(`https://app.t3.codes/library?${artifact}`, web)).toBeNull();
  });

  it("accepts exactly one of open or artifact, each once and well formed", () => {
    for (const href of [
      `/library?${open}&${artifact}`,
      `/library?${artifact}&${artifact}`,
      "/library?artifact=",
      "/library?artifact=not-json",
      `/library?artifact=${encodeURIComponent(JSON.stringify(["env-1"]))}`,
      `/library?artifact=${encodeURIComponent(JSON.stringify(["env-1", "a", "b", "c"]))}`,
      `/library?artifact=${encodeURIComponent(JSON.stringify(["env-1", "a".repeat(257)]))}`,
    ]) {
      expect(resolveMarkdownLibraryLink(href, web), href).toBeNull();
    }
  });
});

describe("resolveMarkdownLibraryLink", () => {
  it("opens global and project routes from relative and same-origin links", () => {
    expect(resolveMarkdownLibraryLink(`/library?${open}`, web)).toBe(`/library?${open}`);
    expect(resolveMarkdownLibraryLink(`/library?${open}`, desktop)).toBe(`/library?${open}`);
    expect(resolveMarkdownLibraryLink(`http://localhost:3773/library?${open}`, web)).toBe(
      `/library?${open}`,
    );
    expect(resolveMarkdownLibraryLink(`/projects/my%20app/library?${open}`, web)).toBe(
      `/projects/my%20app/library?${open}`,
    );
    expect(
      resolveMarkdownLibraryLink(`/library?open=${encodeURIComponent(legacy)}`, web),
    ).not.toBeNull();
    expect(
      resolveMarkdownLibraryLink(`/projects/github.com%2Facme%2Fapp/library?${open}`, desktop),
    ).toBe(`/projects/github.com%2Facme%2Fapp/library?${open}`);
    expect(
      resolveMarkdownLibraryLink(`http://localhost:3773/projects/a%2fb/library?${open}`, web),
    ).toBe(`/projects/a%2Fb/library?${open}`);
  });

  it("does not trust other origins, hosted apps, credentials or custom schemes", () => {
    for (const href of [
      `https://app.t3.codes/library?${open}`,
      `https://localhost:3773/library?${open}`,
      `https://app.t3.codes.evil.test/library?${open}`,
      `http://user:pw@localhost:3773/library?${open}`,
      `//evil.test/library?${open}`,
      `/\\evil.test/library?${open}`,
      `javascript:alert(1)//library?${open}`,
      `file:///library?${open}`,
      `t3code://app/#/library?${open}`,
      `t3code-dev://app/#/library?${open}`,
    ]) {
      expect(resolveMarkdownLibraryLink(href, web)).toBeNull();
      expect(resolveMarkdownLibraryLink(href, desktop)).toBeNull();
    }
  });

  it("rejects malformed keys, other routes and ambiguous paths", () => {
    for (const href of [
      "/library",
      "/library?open=",
      "/library?open=not-json",
      `/library?open=${encodeURIComponent('["env-1"]')}`,
      `/library?open=${encodeURIComponent('["env-1","att-1","thread-1"]')}`,
      `/library?open=${encodeURIComponent(key)}&open=${encodeURIComponent(key)}`,
      `/settings?${open}`,
      `/library/extra?${open}`,
      `/projects/a/b/library?${open}`,
      `/projects//library?${open}`,
      `/projects/%E0%A4%A/library?${open}`,
      `/projects/%2e%2e/library?${open}`,
      `/projects/../library?${open}`,
      `/projects/./library?${open}`,
      `/x/../library?${open}`,
      `/./library?${open}`,
      `/projects/a\\b/library?${open}`,
      `http://localhost:3773/x/../library?${open}`,
      "",
    ]) {
      expect(resolveMarkdownLibraryLink(href, web), href).toBeNull();
    }
    expect(resolveMarkdownLibraryLink(undefined, web)).toBeNull();
  });

  it("keeps only the open key", () => {
    expect(resolveMarkdownLibraryLink(`/library?token=secret&${open}&view=x#frag`, web)).toBe(
      `/library?${open}`,
    );
    expect(
      resolveMarkdownLibraryLink(`http://localhost:3773/library?token=secret&${open}#f`, web),
    ).toBe(`/library?${open}`);
  });
});
