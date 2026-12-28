import { describe, expect, it } from "vitest";
import { rebaseMarkdownReferences } from "./index";

const files = new Set([
  "Projects/Plan.md",
  "Projects/My Notes.md",
  "Projects/chart.png",
  "Archive/Plan.md",
  "Inbox.md",
  "Archive/Inbox.md",
  "Home.md"
]);
const rebase = (markdown: string, source = "Projects/Source.md", target = "Archive/2026/Target.md") =>
  rebaseMarkdownReferences(markdown, source, target, (path) => files.has(path)).markdown;

describe("rebaseMarkdownReferences", () => {
  it("points links and images at the same files from another folder", () => {
    expect(rebase("[Plan](Plan.md#goal) ![Chart](chart.png \"Title\")")).toBe(
      "[Plan](../../Projects/Plan.md#goal) ![Chart](../../Projects/chart.png \"Title\")"
    );
    expect(rebase("[Plan](./Plan) and [[Plan]] and [Home](../Home.md)")).toBe(
      "[Plan](../../Projects/Plan) and [[../../Projects/Plan]] and [Home](../../Home.md)"
    );
    expect(rebase("[a](../Projects/Plan.md)", "Projects/Source.md", "Target.md")).toBe("[a](Projects/Plan.md)");
  });

  it("keeps the way a destination was written", () => {
    expect(rebase("[a](My%20Notes.md) [b](<My Notes.md>)")).toBe(
      "[a](../../Projects/My%20Notes.md) [b](<../../Projects/My Notes.md>)"
    );
    expect(rebase("![](100%25.png)")).toBe("![](../../Projects/100%25.png)");
  });

  it("leaves workspace-root paths, websites, anchors, and code alone", () => {
    const markdown = [
      "![a](.assets/a.png) [b](/Home.md) [c](https://example.com) [d](#top) [e](mailto:a@b.c)",
      "[f](Inbox.md) [g](Missing.md) `[h](Plan.md)`",
      "```",
      "[i](Plan.md)",
      "```"
    ].join("\n");
    expect(rebase(markdown)).toBe(markdown);
  });

  it("does not let a page in the new folder take over a workspace-root link", () => {
    expect(rebase("[f](Inbox.md)", "Projects/Source.md", "Archive/Target.md")).toBe("[f](../Inbox.md)");
  });

  it("changes nothing within one folder", () => {
    expect(rebase("[a](Plan.md)", "Projects/Source.md", "Projects/Target.md")).toBe("[a](Plan.md)");
  });
});
