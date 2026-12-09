import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const sidebar = readFileSync(
  new URL("./components/sidebar/Sidebar.tsx", import.meta.url),
  "utf8"
);
const addressBar = readFileSync(
  new URL("./components/layout/WorkspaceHeader.tsx", import.meta.url),
  "utf8"
);
const migratedEditorStyles = readFileSync(
  new URL("./components/editor/migrated/editor.css", import.meta.url),
  "utf8"
);
const databaseView = readFileSync(
  new URL("./components/database/DatabaseView.tsx", import.meta.url),
  "utf8"
);
const settingsView = readFileSync(
  new URL("./components/settings/WorkspaceSettingsView.tsx", import.meta.url),
  "utf8"
);
const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const themeBootstrap = readFileSync(
  new URL("../public/theme-bootstrap.js", import.meta.url),
  "utf8"
);

describe("release theme palette", () => {
  it("uses the requested Light and Dark neutral surfaces", () => {
    expect(styles).toContain("--background: 0 0% 100%;");
    expect(styles).toContain("--surface-subtle: 0 0% 96.1%;");
    expect(styles).toContain(".dark {");
    expect(styles).toContain("--background: 0 0% 15%;");
    expect(styles.match(/--surface-subtle: 0 0% 25\.1%;/gu)).toHaveLength(1);
    expect(styles.match(/--sidebar: var\(--surface-subtle\);/gu)).toHaveLength(2);
    expect(styles.match(/--secondary: var\(--surface-subtle\);/gu)).toHaveLength(2);
    expect(sidebar).toContain("bg-sidebar");
    expect(addressBar).toContain("bg-surface-subtle");
  });

  it("loads the pre-render theme bootstrap through the production CSP", () => {
    expect(indexHtml).toContain('<script src="/theme-bootstrap.js?v=20260831-1"></script>');
    expect(indexHtml).not.toContain("localStorage.getItem");
    expect(themeBootstrap).toContain('localStorage.getItem("rumi-new-workspace-startup:v1")');
    expect(themeBootstrap).toContain('matchMedia("(prefers-color-scheme: dark)")');
  });

  it("darkens Sky accents on Light hover and lightens them on Dark hover", () => {
    expect(styles).toContain("--primary: 199 89% 48%;");
    expect(styles).toContain("--primary-hover: 200 98% 39%;");
    expect(styles).toContain("--primary-hover: 198 93% 60%;");
    expect(styles).toContain("--action: 200 98% 39%;");
    expect(styles).toContain("--action: 199 89% 48%;");
    expect(styles).toContain("--action-foreground: 0 0% 98%;");
    expect(styles).toContain("--highlight-background: hsl(48 96% 53% / 0.3);");
    expect(styles).toContain("--highlight-background: hsl(48 96% 53% / 0.2);");
    expect(styles).toContain("background: var(--highlight-background);");
  });

  it("keeps control and highlighted text theme-aware while checkbox marks stay white", () => {
    expect(
      styles.match(
        /--(?:accent|primary|secondary|destructive)-foreground: var\(--foreground\);/gu
      )
    ).toHaveLength(4);
    expect(styles).toContain("color: hsl(var(--foreground));");
    expect(migratedEditorStyles).toContain(
      ".prosemirror-editor .ProseMirror mark {\n  background-color: var(--highlight-background);\n  color: hsl(var(--foreground));"
    );
    expect(styles).toContain(".rumi-checkbox:checked {");
    expect(styles).toContain(
      ".rumi-checkbox:indeterminate {\n    border-color: hsl(var(--action));\n    background-color: hsl(var(--action));"
    );
    expect(styles).toContain("stroke='white'");
    expect(databaseView).toContain("rumi-checkbox");
    expect(settingsView).toContain("rumi-checkbox");
    expect(databaseView).not.toContain("accent-primary");
    expect(settingsView).not.toContain("accent-primary");
  });

  it("defines every theme token that source wraps in hsl(var(--token))", () => {
    const root = new URL("./", import.meta.url);
    const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(?:css|tsx?)$/u.test(file) && !/\.test\.tsx?$/u.test(file))
      .map((file) => readFileSync(new URL(file, root), "utf8"));
    const used = new Set(sources.flatMap((source) =>
      Array.from(source.matchAll(/hsl\(var\((--[\w-]+)\)/gu), (match) => match[1]!)
    ));
    const defined = new Set(Array.from(styles.matchAll(/^\s*(--[\w-]+):/gmu), (match) => match[1]!));
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((token) => !defined.has(token))).toEqual([]);
    expect(styles.match(/--popover: var\(--background\);/gu)).toHaveLength(2);
  });
});
