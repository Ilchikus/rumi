import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempWorkspace } from "@rumi/runtime";
import { createRumiServer } from "./server";

const cleanupPaths: string[] = [];

afterEach(async () => {
  for (const cleanupPath of cleanupPaths.splice(0)) {
    await fs.rm(cleanupPath, { recursive: true, force: true });
  }
});

describe("Rumi server API", () => {
  it("serves the official web build with SPA fallback while keeping API errors structured", async () => {
    const root = await tempWorkspace();
    const webRoot = await createTempWorkspace("rumi-web-build-");
    cleanupPaths.push(webRoot);
    await fs.mkdir(path.join(webRoot, "assets"), { recursive: true });
    await fs.writeFile(path.join(webRoot, "index.html"), "<!doctype html><main>Rumi client</main>", "utf8");
    await fs.writeFile(path.join(webRoot, "assets", "app.js"), "globalThis.rumi = true;", "utf8");
    const { server } = await createRumiServer({ workspacePath: root, webRoot });

    const rootResponse = await server.inject({ method: "GET", url: "/" });
    expect(rootResponse.statusCode).toBe(200);
    expect(rootResponse.body).toContain("Rumi client");
    expect(rootResponse.headers["cache-control"]).toContain("no-cache");
    expect(rootResponse.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(rootResponse.headers["x-frame-options"]).toBe("DENY");

    const routeResponse = await server.inject({ method: "GET", url: "/workspace/page" });
    expect(routeResponse.statusCode).toBe(200);
    expect(routeResponse.body).toContain("Rumi client");

    const uploadsRouteResponse = await server.inject({ method: "GET", url: "/uploads" });
    expect(uploadsRouteResponse.statusCode).toBe(200);
    expect(uploadsRouteResponse.body).toContain("Rumi client");

    const assetResponse = await server.inject({ method: "GET", url: "/assets/app.js" });
    expect(assetResponse.statusCode).toBe(200);
    expect(assetResponse.body).toContain("globalThis.rumi");

    const apiResponse = await server.inject({ method: "GET", url: "/api/missing" });
    expect(apiResponse.statusCode).toBe(404);
    expect(apiResponse.json()).toEqual({
      error: { code: "not_found", message: "Route not found" }
    });

    await server.close();
  });

  it("opens tree and page through HTTP routes", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Idea.md"), "# Idea", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });

    const treeResponse = await server.inject({ method: "GET", url: "/api/tree" });
    expect(treeResponse.statusCode).toBe(200);
    expect(treeResponse.json()).toMatchObject({
      kind: "workspace",
      companionPath: "index.md",
      children: [{ name: "Idea.md", kind: "page" }]
    });

    const pageResponse = await server.inject({ method: "GET", url: "/api/page?path=Idea.md" });
    expect(pageResponse.statusCode).toBe(200);
    expect(pageResponse.json()).toMatchObject({
      path: "Idea.md",
      markdownBody: "# Idea"
    });

    const homeResponse = await server.inject({ method: "GET", url: "/api/page?path=index.md" });
    expect(homeResponse.statusCode).toBe(200);
    expect(homeResponse.json()).toMatchObject({
      path: "index.md",
      kind: "folder",
      markdownBody: ""
    });

    await server.close();
  });

  it("returns and updates versioned shared image presentation", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Idea.md"), "![](.assets/diagram.png)", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });
    const opened = await server.inject({ method: "GET", url: "/api/page?path=Idea.md" });
    const openedPage = opened.json();

    expect(openedPage).toMatchObject({ presentation: { images: {} } });
    const updated = await server.inject({
      method: "PUT",
      url: "/api/page/image-presentation",
      payload: {
        path: "Idea.md",
        imageSrc: ".assets/diagram.png",
        widthPx: 512,
        basePresentationVersion: openedPage.presentationVersion
      }
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      status: "saved",
      presentation: { images: { ".assets/diagram.png": { widthPx: 512 } } }
    });
    const updatedPresentation = updated.json();
    const aligned = await server.inject({
      method: "PUT",
      url: "/api/page/image-presentation",
      payload: {
        path: "Idea.md",
        imageSrc: ".assets/diagram.png",
        alignment: "center",
        basePresentationVersion: updatedPresentation.presentationVersion
      }
    });
    expect(aligned.statusCode).toBe(200);
    expect(aligned.json()).toMatchObject({
      status: "saved",
      presentation: {
        images: { ".assets/diagram.png": { widthPx: 512, alignment: "center" } }
      }
    });

    const conflict = await server.inject({
      method: "PUT",
      url: "/api/page/image-presentation",
      payload: {
        path: "Idea.md",
        imageSrc: ".assets/diagram.png",
        widthPx: 640,
        basePresentationVersion: openedPage.presentationVersion
      }
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ status: "conflict" });
    await server.close();
  });

  it("serves safe workspace assets without exposing Markdown or hidden state", async () => {
    const root = await tempWorkspace();
    await fs.mkdir(path.join(root, ".assets"), { recursive: true });
    await fs.writeFile(path.join(root, ".assets", "pixel.png"), Buffer.from([137, 80, 78, 71]));
    await fs.writeFile(path.join(root, "outside.png"), Buffer.from([137, 80, 78, 71]));
    await fs.symlink(path.join(root, "outside.png"), path.join(root, ".assets", "linked.png"));
    await fs.writeFile(path.join(root, "Secret.md"), "private", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });

    const image = await server.inject({ method: "GET", url: "/api/asset?path=.assets%2Fpixel.png" });
    expect(image.statusCode).toBe(200);
    expect(image.headers["content-type"]).toContain("image/png");
    expect(image.rawPayload).toEqual(Buffer.from([137, 80, 78, 71]));

    const markdown = await server.inject({ method: "GET", url: "/api/asset?path=Secret.md" });
    expect(markdown.statusCode).toBe(400);

    const traversal = await server.inject({ method: "GET", url: "/api/asset?path=..%2Foutside.png" });
    expect(traversal.statusCode).toBe(400);

    const outside = await server.inject({ method: "GET", url: "/api/asset?path=outside.png" });
    expect(outside.statusCode).toBe(400);

    const symlink = await server.inject({ method: "GET", url: "/api/asset?path=.assets%2Flinked.png" });
    expect(symlink.statusCode).toBe(400);

    await server.close();
  });

  it("stores uploaded editor assets in the workspace with collision-safe names", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });
    const payload = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    const first = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=diagram.png",
      headers: { "content-type": "application/octet-stream" },
      payload
    });
    const second = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=diagram.png",
      headers: { "content-type": "application/octet-stream" },
      payload
    });

    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ status: "saved", path: ".assets/diagram.png" });
    expect(second.json()).toMatchObject({ status: "saved", path: ".assets/diagram (1).png" });
    expect(await fs.readFile(path.join(root, ".assets", "diagram.png"))).toEqual(payload);

    const svgPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
    );
    const svg = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=diagram.svg",
      headers: { "content-type": "application/octet-stream" },
      payload: svgPayload
    });
    expect(svg.statusCode).toBe(200);
    expect(svg.json()).toMatchObject({
      status: "saved",
      path: ".assets/diagram.svg",
      contentType: "image/svg+xml"
    });
    const readSvg = await server.inject({
      method: "GET",
      url: "/api/asset?path=.assets%2Fdiagram.svg"
    });
    expect(readSvg.headers["content-type"]).toContain("image/svg+xml");
    expect(readSvg.headers["x-content-type-options"]).toBe("nosniff");
    expect(readSvg.headers["content-security-policy"]).toContain("sandbox");
    expect(readSvg.rawPayload).toEqual(svgPayload);

    const unsafe = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=script.svg",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
      )
    });
    expect(unsafe.statusCode).toBe(400);

    await server.close();
  });

  it("lists safe asset metadata on the same resource used for uploads", async () => {
    const root = await tempWorkspace();
    await fs.mkdir(path.join(root, ".assets", "nested"), { recursive: true });
    await fs.writeFile(path.join(root, ".assets", "external.png"), Buffer.alloc(7));
    await fs.writeFile(path.join(root, ".assets", "nested", "document.pdf"), "%PDF-1.7", "utf8");
    await fs.writeFile(path.join(root, ".assets", "ignored.txt"), "ignored", "utf8");
    await fs.symlink(
      path.join(root, ".assets", "external.png"),
      path.join(root, ".assets", "linked.png")
    );
    const modifiedAt = new Date("2026-08-22T09:30:00.000Z");
    await fs.utimes(path.join(root, ".assets", "external.png"), modifiedAt, modifiedAt);
    await fs.utimes(path.join(root, ".assets", "nested", "document.pdf"), modifiedAt, modifiedAt);
    const { server } = await createRumiServer({ workspacePath: root });

    const list = await server.inject({ method: "GET", url: "/api/assets" });
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toContain("private");
    expect(list.json()).toEqual({
      items: [
        {
          path: ".assets/external.png",
          fileName: "external.png",
          contentType: "image/png",
          size: 7,
          modifiedAt: modifiedAt.toISOString()
        },
        {
          path: ".assets/nested/document.pdf",
          fileName: "document.pdf",
          contentType: "application/pdf",
          size: 8,
          modifiedAt: modifiedAt.toISOString()
        }
      ]
    });
    expect(list.body).not.toContain(root);

    const payload = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const upload = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=uploaded.png",
      headers: { "content-type": "application/octet-stream" },
      payload
    });
    expect(upload.statusCode).toBe(200);
    expect((await server.inject({ method: "GET", url: "/api/assets" })).json())
      .toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ path: ".assets/uploaded.png" })
        ])
      });

    await server.close();
  });

  it("reads and updates workspace settings while enforcing the current upload policy", async () => {
    const root = await tempWorkspace();
    await fs.mkdir(path.join(root, ".rumi"), { recursive: true });
    await fs.writeFile(
      path.join(root, ".rumi", "config.json"),
      JSON.stringify({
        uploads: { maxFileSizeMb: 1, allowedFileTypes: [".png"] },
        editor: {
          highlightMisspellings: false,
          inlineReplacements: true,
          emojiSuggestions: true,
          inlineToolbar: "floating"
        }
      }),
      "utf8"
    );
    const { server } = await createRumiServer({ workspacePath: root });

    const initial = await server.inject({
      method: "GET",
      url: "/api/workspace/settings"
    });
    const pdf = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=document.pdf",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("%PDF-1.7")
    });
    const oversized = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=large.png",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.alloc(1024 * 1024 + 1)
    });
    const update = await server.inject({
      method: "PUT",
      url: "/api/workspace/settings",
      payload: {
        uploads: { maxFileSizeMb: null, allowedFileTypes: [".pdf"] },
        editor: {
          highlightMisspellings: true,
          inlineReplacements: false,
          emojiSuggestions: false,
          inlineToolbar: "bottom"
        }
      }
    });
    const allowedPdf = await server.inject({
      method: "POST",
      url: "/api/assets?fileName=document.pdf",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("%PDF-1.7")
    });
    const invalid = await server.inject({
      method: "PUT",
      url: "/api/workspace/settings",
      payload: {
        uploads: { maxFileSizeMb: 2, allowedFileTypes: [".pdf"] },
        editor: {
          highlightMisspellings: "yes",
          inlineReplacements: true,
          emojiSuggestions: true,
          inlineToolbar: "floating"
        }
      }
    });

    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      settings: {
        uploads: { maxFileSizeMb: 1, allowedFileTypes: [".png"] },
        editor: {
          highlightMisspellings: false,
          inlineReplacements: true,
          emojiSuggestions: true,
          inlineToolbar: "floating"
        }
      },
      constraints: {
        uploads: { defaultMaxFileSizeMb: 50 }
      }
    });
    expect(pdf.statusCode).toBe(400);
    expect(pdf.json()).toMatchObject({
      error: { message: expect.stringMatching(/not allowed by this workspace/) }
    });
    expect(oversized.statusCode).toBe(400);
    expect(oversized.json()).toMatchObject({
      error: { message: expect.stringMatching(/1 MB upload limit/) }
    });
    expect(update.statusCode).toBe(200);
    expect(update.json()).toMatchObject({
      settings: {
        uploads: { maxFileSizeMb: null, allowedFileTypes: [".pdf"] },
        editor: {
          highlightMisspellings: true,
          inlineReplacements: false,
          emojiSuggestions: false,
          inlineToolbar: "bottom"
        }
      }
    });
    expect(allowedPdf.statusCode).toBe(200);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({
      error: {
        code: "invalid_workspace_settings",
        message: expect.stringMatching(/must be a boolean/)
      }
    });

    await server.close();
  });

  it("returns 409 for stale save conflicts", async () => {
    const root = await tempWorkspace();
    const filePath = path.join(root, "Idea.md");
    await fs.writeFile(filePath, "# One", "utf8");
    const { server, runtime } = await createRumiServer({ workspacePath: root });
    const page = await runtime.openPage("Idea.md");
    await fs.writeFile(filePath, "# Two", "utf8");

    const response = await server.inject({
      method: "POST",
      url: "/api/page/save",
      payload: {
        path: "Idea.md",
        baseVersion: page.version,
        frontmatter: {},
        markdownBody: "# Stale",
        reason: "api"
      }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      status: "conflict",
      path: "Idea.md"
    });

    await server.close();
  });

  it("appends moved Markdown to a page and rejects a request without content", async () => {
    const root = await tempWorkspace();
    const filePath = path.join(root, "Idea.md");
    await fs.writeFile(filePath, "# Idea\n", "utf8");
    await fs.writeFile(path.join(root, "Other.md"), "- moved\n", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });
    const append = (payload: object) => server.inject({ method: "POST", url: "/api/page/append", payload });

    const response = await append({ path: "Idea.md", markdownBody: "- moved", sourcePath: "Other.md" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok", path: "Idea.md" });
    expect(await fs.readFile(filePath, "utf8")).toBe("# Idea\n\n- moved\n");

    for (const payload of [{ path: "Idea.md", markdownBody: " \n" }, { markdownBody: "text" }]) {
      const rejected = await append(payload);
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json()).toMatchObject({ error: { code: "invalid_append" } });
    }
    expect((await append({ path: "../outside.md", markdownBody: "text" })).statusCode)
      .toBeGreaterThanOrEqual(400);
    expect(await fs.readFile(filePath, "utf8")).toBe("# Idea\n\n- moved\n");

    await server.close();
  });

  it("streams page.changed events after API saves", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Idea.md"), "# Idea", "utf8");
    const { server, runtime } = await createRumiServer({ workspacePath: root });
    const url = await server.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();

    try {
      const eventsResponse = await fetch(`${url}/api/events`, { signal: controller.signal });
      expect(eventsResponse.status).toBe(200);
      expect(eventsResponse.headers.get("content-type")).toContain("text/event-stream");
      expect(eventsResponse.body).not.toBeNull();

      const reader = eventsResponse.body!.getReader();
      await readUntil(reader, ": connected");

      const page = await runtime.openPage("Idea.md");
      const saveResponse = await fetch(`${url}/api/page/save`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-rumi-client-id": "web-test-client"
        },
        body: JSON.stringify({
          path: page.path,
          baseVersion: page.version,
          frontmatter: page.frontmatter,
          markdownBody: "# Updated",
          reason: "api"
        })
      });
      expect(saveResponse.status).toBe(200);

      const eventText = await readUntil(reader, "event: page.changed");
      expect(eventText).toContain('"name":"page.changed"');
      expect(eventText).toContain('"path":"Idea.md"');
      expect(eventText).toContain('"changedBy":"api"');
      expect(eventText).toContain('"sourceClientId":"web-test-client"');
    } finally {
      controller.abort();
      await server.close();
    }
  });

  it("closes active event streams during graceful shutdown", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });
    const url = await server.listen({ host: "127.0.0.1", port: 0 });
    const eventsResponse = await fetch(`${url}/api/events`);
    const reader = eventsResponse.body!.getReader();
    await readUntil(reader, ": connected");

    await expect(resolveWithin(server.close(), 1_000)).resolves.toBeUndefined();
    await expect(readWithTimeout(reader, 1_000)).resolves.toMatchObject({ done: true });
  });

  it("runs sidebar CRUD operations through API routes", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });

    const createPage = await server.inject({
      method: "POST",
      url: "/api/pages",
      payload: {
        parentPath: "",
        name: "Idea",
        markdownBody: "# Idea"
      }
    });
    expect(createPage.statusCode).toBe(200);

    const duplicatePage = await server.inject({
      method: "POST",
      url: "/api/pages",
      payload: {
        parentPath: "",
        name: "Idea",
        markdownBody: "# Duplicate"
      }
    });
    expect(duplicatePage.statusCode).toBe(200);
    expect(duplicatePage.json()).toMatchObject({ path: "Idea (1).md" });

    const createFolder = await server.inject({
      method: "POST",
      url: "/api/folders",
      payload: {
        parentPath: "",
        name: "Archive"
      }
    });
    expect(createFolder.statusCode).toBe(200);

    const move = await server.inject({
      method: "POST",
      url: "/api/nodes/move",
      payload: {
        path: "Idea.md",
        newParentPath: "Archive"
      }
    });
    expect(move.statusCode).toBe(200);

    const rename = await server.inject({
      method: "POST",
      url: "/api/nodes/rename",
      payload: {
        path: "Archive/Idea.md",
        newName: "Moved idea"
      }
    });
    expect(rename.statusCode).toBe(200);

    const deleteNode = await server.inject({
      method: "POST",
      url: "/api/nodes/delete",
      payload: {
        path: "Archive/Moved idea.md"
      }
    });
    expect(deleteNode.statusCode).toBe(200);
    expect(deleteNode.json()).toMatchObject({
      trashItem: { originalPath: "Archive/Moved idea.md", kind: "page" }
    });

    await expect(fs.stat(path.join(root, "Archive", "Moved idea.md"))).rejects.toThrow();

    const trash = await server.inject({ method: "GET", url: "/api/trash" });
    expect(trash.statusCode).toBe(200);
    expect(trash.json()).toMatchObject({
      items: [{ originalPath: "Archive/Moved idea.md", kind: "page" }]
    });

    const trashItemId = (trash.json() as { items: Array<{ id: string }> }).items[0]!.id;
    const trashedPage = await server.inject({
      method: "GET",
      url: `/api/trash/${encodeURIComponent(trashItemId)}`
    });
    expect(trashedPage.statusCode).toBe(200);
    expect(trashedPage.json()).toMatchObject({
      item: { id: trashItemId, originalPath: "Archive/Moved idea.md" },
      page: { path: "Archive/Moved idea.md", kind: "page", markdownBody: "# Idea" }
    });

    const restore = await server.inject({
      method: "POST",
      url: "/api/trash/restore",
      payload: { id: trashItemId }
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json()).toMatchObject({
      path: "Archive/Moved idea.md",
      originalPath: "Archive/Moved idea.md",
      restoredToOriginalPath: true
    });
    await expect(fs.readFile(path.join(root, "Archive", "Moved idea.md"), "utf8")).resolves.toBe("# Idea");

    await server.inject({
      method: "POST",
      url: "/api/nodes/delete",
      payload: { path: "Archive/Moved idea.md" }
    });
    const nextTrash = await server.inject({ method: "GET", url: "/api/trash" });
    const permanentItemId = (nextTrash.json() as { items: Array<{ id: string }> }).items[0]!.id;
    const deleteForever = await server.inject({
      method: "DELETE",
      url: `/api/trash/${encodeURIComponent(permanentItemId)}`
    });
    expect(deleteForever.statusCode).toBe(200);
    expect(deleteForever.json()).toMatchObject({
      status: "ok",
      item: { id: permanentItemId, originalPath: "Archive/Moved idea.md" },
      events: [{ name: "trash.changed", changedBy: "trash.deleteForever" }]
    });
    expect((await server.inject({ method: "GET", url: "/api/trash" })).json()).toEqual({ items: [] });
    expect((await server.inject({
      method: "GET",
      url: `/api/trash/${encodeURIComponent(permanentItemId)}`
    })).statusCode).not.toBe(200);
    await server.close();
  });

  it("runs database commands through domain API routes", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });

    const createDatabase = await server.inject({
      method: "POST",
      url: "/api/databases",
      payload: { parentPath: "", name: "Tasks" }
    });
    expect(createDatabase.statusCode).toBe(200);

    const createRecord = await server.inject({
      method: "POST",
      url: "/api/database/records",
      payload: {
        databasePath: "Tasks",
        name: "API record",
        frontmatter: { status: "ready" }
      }
    });
    expect(createRecord.statusCode).toBe(200);

    const query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(query.statusCode).toBe(200);
    expect(query.json()).toMatchObject({
      databasePath: "Tasks",
      records: [
        {
          path: "Tasks/API record.md",
          frontmatter: { status: "ready" }
        }
      ]
    });

    const record = query.json().records[0] as { path: string; version: string };
    const update = await server.inject({
      method: "POST",
      url: "/api/database/records/property",
      payload: {
        databasePath: "Tasks",
        recordPath: record.path,
        baseVersion: record.version,
        property: "status",
        value: "done"
      }
    });
    expect(update.statusCode).toBe(200);

    const updatedQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(updatedQuery.json().records[0].frontmatter.status).toBe("done");

    const schemaUpdate = await server.inject({
      method: "POST",
      url: "/api/database/schema",
      payload: {
        databasePath: "Tasks",
        baseVersion: updatedQuery.json().schemaVersion,
        properties: {
          status: { type: "text" },
          priority: { type: "select", options: [{ name: "normal" }] }
        },
        views: [{ name: "All", type: "table", columns: ["status", "priority"] }]
      }
    });
    expect(schemaUpdate.statusCode).toBe(200);

    const schemaQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    const createOption = await server.inject({
      method: "POST",
      url: "/api/database/schema/property/options",
      payload: {
        databasePath: "Tasks",
        baseVersion: schemaQuery.json().schemaVersion,
        property: "priority",
        option: "urgent",
        color: "teal"
      }
    });
    expect(createOption.statusCode).toBe(200);

    const optionQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(optionQuery.json().schema.properties.priority.options).toEqual([
      { name: "normal" },
      { name: "urgent", color: "teal" }
    ]);

    const openRecord = await server.inject({
      method: "GET",
      url: "/api/page?path=Tasks%2FAPI%20record.md"
    });
    expect(openRecord.statusCode).toBe(200);
    expect(openRecord.json()).toMatchObject({
      path: "Tasks/API record.md",
      database: {
        databasePath: "Tasks",
        schemaVersion: optionQuery.json().schemaVersion,
        schema: {
          properties: {
            priority: {
              type: "select",
              options: [{ name: "normal" }, { name: "urgent" }]
            }
          }
        }
      }
    });

    const renameOption = await server.inject({
      method: "POST",
      url: "/api/database/schema/property/options/update",
      payload: {
        databasePath: "Tasks",
        baseVersion: optionQuery.json().schemaVersion,
        property: "priority",
        option: "urgent",
        action: "rename",
        newName: "critical"
      }
    });
    expect(renameOption.statusCode).toBe(200);
    const renamedOptionQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(renamedOptionQuery.json().schema.properties.priority.options).toContainEqual({
      name: "critical",
      color: "teal"
    });

    const changeType = await server.inject({
      method: "POST",
      url: "/api/database/schema/property/type",
      payload: {
        databasePath: "Tasks",
        baseVersion: renamedOptionQuery.json().schemaVersion,
        property: "priority",
        type: "multi-select"
      }
    });
    expect(changeType.statusCode).toBe(200);
    const changedTypeQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(changedTypeQuery.json().schema.properties.priority.type).toBe("multi-select");

    const deleteProperty = await server.inject({
      method: "POST",
      url: "/api/database/schema/property/delete",
      payload: {
        databasePath: "Tasks",
        baseVersion: changedTypeQuery.json().schemaVersion,
        property: "priority"
      }
    });
    expect(deleteProperty.statusCode).toBe(200);
    const deletedPropertyQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(deletedPropertyQuery.json().schema.properties.priority).toBeUndefined();

    const renameProperty = await server.inject({
      method: "POST",
      url: "/api/database/schema/property/rename",
      payload: {
        databasePath: "Tasks",
        baseVersion: deletedPropertyQuery.json().schemaVersion,
        property: "status",
        newName: "state"
      }
    });
    expect(renameProperty.statusCode).toBe(200);

    const renamedQuery = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(renamedQuery.json()).toMatchObject({
      schema: { properties: { state: { type: "text" } } },
      records: [{ frontmatter: { state: "done" } }]
    });

    await server.close();
  });

  it("mutates and queries saved database views through domain routes", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });
    await server.inject({
      method: "POST",
      url: "/api/databases",
      payload: { parentPath: "", name: "Tasks" }
    });
    let query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });

    const property = await server.inject({
      method: "POST",
      url: "/api/database/schema/property",
      payload: {
        databasePath: "Tasks",
        baseVersion: query.json().schemaVersion,
        property: "status",
        type: "text",
        viewId: "all"
      }
    });
    expect(property.statusCode).toBe(200);

    query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    const createdView = await server.inject({
      method: "POST",
      url: "/api/database/views",
      payload: {
        databasePath: "Tasks",
        baseVersion: query.json().schemaVersion,
        name: "Doing",
        type: "table"
      }
    });
    expect(createdView.statusCode).toBe(200);

    query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    const doing = query.json().schema.views.find(
      (view: { name: string }) => view.name === "Doing"
    );
    const updatedView = await server.inject({
      method: "POST",
      url: "/api/database/views/update",
      payload: {
        databasePath: "Tasks",
        baseVersion: query.json().schemaVersion,
        viewId: doing.id,
        name: doing.name,
        columns: ["status"],
        filters: [{ property: "status", operator: "equals", value: "doing" }]
      }
    });
    expect(updatedView.statusCode).toBe(200);

    query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    const hidden = await server.inject({
      method: "POST",
      url: "/api/database/record-page/property-visibility",
      payload: {
        databasePath: "Tasks",
        baseVersion: query.json().schemaVersion,
        property: "status",
        visible: false
      }
    });
    expect(hidden.statusCode).toBe(200);

    query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Tasks" }
    });
    expect(query.json().schema).toMatchObject({
      recordPage: { hiddenProperties: ["status"] },
      views: [
        { id: "all", name: "All", columns: ["status"] },
        {
          id: doing.id,
          name: "Doing",
          filters: [{ property: "status", operator: "equals", value: "doing" }]
        }
      ]
    });

    const missingView = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: {
        databasePath: "Tasks",
        viewId: "missing"
      }
    });
    expect(missingView.statusCode).toBe(400);
    expect(missingView.json()).toMatchObject({
      error: {
        code: "invalid_request",
        message: "Database view does not exist: missing"
      }
    });

    const invalidFilter = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: {
        databasePath: "Tasks",
        filters: [null]
      }
    });
    expect(invalidFilter.statusCode).toBe(400);
    expect(invalidFilter.json()).toMatchObject({
      error: {
        code: "invalid_request",
        message: "Database filter is invalid"
      }
    });

    const missingVersion = await server.inject({
      method: "POST",
      url: "/api/database/views",
      payload: {
        databasePath: "Tasks",
        name: "Unsafe",
        type: "table"
      }
    });
    expect(missingVersion.statusCode).toBe(400);
    expect(missingVersion.json()).toMatchObject({
      error: {
        code: "invalid_request",
        message: "Database schema base version is required"
      }
    });

    const staleDelete = await server.inject({
      method: "POST",
      url: "/api/database/views/delete",
      payload: {
        databasePath: "Tasks",
        baseVersion: "stale",
        viewId: doing.id
      }
    });
    expect(staleDelete.statusCode).toBe(409);
    await server.close();
  });

  it("converts containers through the domain API", async () => {
    const root = await tempWorkspace();
    const { server } = await createRumiServer({ workspacePath: root });

    await server.inject({
      method: "POST",
      url: "/api/folders",
      payload: { parentPath: "", name: "Projects" }
    });
    await server.inject({
      method: "POST",
      url: "/api/pages",
      payload: { parentPath: "Projects", name: "Alpha", frontmatter: { status: "ready" } }
    });
    const toDatabase = await server.inject({
      method: "POST",
      url: "/api/nodes/convert",
      payload: { path: "Projects", targetKind: "database" }
    });
    expect(toDatabase.statusCode).toBe(200);

    const query = await server.inject({
      method: "POST",
      url: "/api/database/query",
      payload: { databasePath: "Projects" }
    });
    expect(query.statusCode).toBe(200);
    expect(query.json()).toMatchObject({
      schema: { properties: { status: { type: "text" } } },
      records: [{ path: "Projects/Alpha.md", frontmatter: { status: "ready" } }]
    });

    const toFolder = await server.inject({
      method: "POST",
      url: "/api/nodes/convert",
      payload: { path: "Projects", targetKind: "folder" }
    });
    expect(toFolder.statusCode).toBe(200);
    const page = await server.inject({ method: "GET", url: "/api/page?path=Projects" });
    expect(page.json()).toMatchObject({ kind: "folder", path: "Projects/Projects.index.md" });

    await server.close();
  });

  it("creates, reads, and restores Rumi-owned revisions through HTTP", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "History.md"), "# Original", "utf8");
    const { server, runtime } = await createRumiServer({ workspacePath: root });
    const original = await runtime.openPage("History.md");
    await runtime.savePage({
      path: original.path,
      baseVersion: original.version,
      frontmatter: {},
      markdownBody: "# Updated",
      reason: "manual-save"
    });

    const list = await server.inject({
      method: "GET",
      url: "/api/revisions?path=History.md"
    });
    expect(list.statusCode).toBe(200);
    const revisions = list.json() as Array<{ revisionId: string; reason: string }>;
    expect(revisions.map((revision) => revision.reason)).toEqual([
      "manual-checkpoint",
      "baseline"
    ]);

    const content = await server.inject({
      method: "GET",
      url: `/api/revisions/${encodeURIComponent(revisions[1]!.revisionId)}`
    });
    expect(content.json().markdown).toBe("# Original");

    const restore = await server.inject({
      method: "POST",
      url: "/api/revisions/restore",
      payload: { revisionId: revisions[1]!.revisionId }
    });
    expect(restore.statusCode).toBe(200);
    await expect(fs.readFile(path.join(root, "History.md"), "utf8")).resolves.toBe("# Original");

    await server.close();
  });

  it("searches the server-owned content index through HTTP", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Roadmap.md"), "Editor performance backlog", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });

    const response = await server.inject({
      method: "POST",
      url: "/api/search",
      payload: { query: "performance" }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      query: "performance",
      items: [{ path: "Roadmap.md", title: "Roadmap", kind: "page" }]
    });
    await server.close();
  });

  it("keeps default logger quiet for normal info events", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Idea.md"), "# Idea", "utf8");
    const { server } = await createRumiServer({ workspacePath: root });

    const response = await server.inject({ method: "GET", url: "/api/page?path=Idea.md" });

    expect(response.statusCode).toBe(200);
    await server.close();
  });
});

async function tempWorkspace(): Promise<string> {
  const root = await createTempWorkspace("rumi-server-");
  cleanupPaths.push(root);
  return root;
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  pattern: string
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";

  while (!text.includes(pattern)) {
    const result = await readWithTimeout(reader, 2_000);

    if (result.done) {
      throw new Error(`SSE stream closed before ${pattern}`);
    }

    text += decoder.decode(result.value, { stream: true });
  }

  return text;
}

async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timed out waiting for SSE event")), timeoutMs);
      })
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function resolveWithin(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timed out waiting for server shutdown")), timeoutMs);
      })
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

describe("workspace item icon API", () => {
  it("sets icons through the node route and returns them on the tree", async () => {
    const root = await tempWorkspace();
    await fs.writeFile(path.join(root, "Idea.md"), "# Idea", "utf8");
    const { server } = await createRumiServer({ workspacePath: root, logLevel: "silent" });

    const set = await server.inject({
      method: "POST",
      url: "/api/nodes/icon",
      payload: { path: "Idea.md", icon: "ph:lightbulb" }
    });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ status: "saved", path: "Idea.md" });

    const tree = await server.inject({ method: "GET", url: "/api/tree" });
    expect(tree.json().children).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "Idea.md", icon: "ph:lightbulb" })])
    );

    for (const icon of [42, "x".repeat(600)]) {
      const invalid = await server.inject({
        method: "POST",
        url: "/api/nodes/icon",
        payload: { path: "Idea.md", icon }
      });
      expect(invalid.statusCode).toBe(400);
    }
    await server.close();
  });
});
