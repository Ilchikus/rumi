import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AppendToPageRequest,
  AppendToPageResult,
  AssetListItem,
  AssetListResult,
  CheckpointRequest,
  ChangeDatabasePropertyTypeRequest,
  ConvertContainerRequest,
  CreateDatabasePropertyRequest,
  DatabasePropertyDefinition,
  DatabasePropertyType,
  CreateDatabasePropertyOptionRequest,
  CreateDatabaseViewRequest,
  DatabaseFilterItem,
  DatabaseSort,
  DatabaseView,
  CreateFolderRequest,
  CreateDatabaseRecordRequest,
  CreateDatabaseRequest,
  CreatePageRequest,
  DeleteNodeRequest,
  DeleteNodeResult,
  DeleteTrashItemRequest,
  DeleteTrashItemResult,
  DeleteDatabasePropertyRequest,
  DeleteDatabaseViewRequest,
  FrontmatterRecord,
  MoveNodeRequest,
  OpenWorkspaceResult,
  PageDatabaseContext,
  PageDocument,
  PageDocumentKind,
  QueryDatabaseRequest,
  QueryDatabaseResult,
  RenameDatabasePropertyRequest,
  RenameNodeRequest,
  RestoreTrashItemRequest,
  RestoreTrashItemResult,
  RestoreRevisionRequest,
  RevisionContentResult,
  RevisionEntry,
  RumiEvent,
  RumiEventEnvelope,
  SavePageRequest,
  SavePageResult,
  SaveAssetResult,
  SearchWorkspaceRequest,
  SearchWorkspaceResult,
  SetDatabaseRecordPagePropertyVisibilityRequest,
  TrashListResult,
  TrashPageResult,
  UpdateImagePresentationRequest,
  UpdateImagePresentationResult,
  UpdateDatabaseRecordPropertyRequest,
  UpdateDatabasePropertyOptionRequest,
  UpdateDatabaseSchemaRequest,
  UpdateDatabaseViewRequest,
  WorkspaceSettings,
  WorkspaceSettingsResult,
  WorkspaceNode,
  WorkspaceNodeKind,
  WorkspaceMutationResult
} from "@rumi/contracts";
import {
  MAX_WORKSPACE_ICON_LENGTH,
  WORKSPACE_ICON_KEY,
  isReservedPropertyName,
  type SetWorkspaceItemIconRequest
} from "@rumi/contracts";
import {
  DATABASE_PROPERTY_OPTION_COLORS,
  databasePropertyDefinition,
  isFileTimeProperty,
  reservedPropertyNameMessage
} from "@rumi/contracts";
import { parseMarkdownFile, rebaseMarkdownReferences, serializeMarkdownFile } from "@rumi/markdown";
import {
  classifyFilePath,
  cleanWorkspaceName,
  databaseConfigPathForDirectory,
  folderIndexPathForDirectory,
  isHiddenFromTree,
  normalizeWorkspacePath
} from "@rumi/workspace-format";
import { WorkspaceWatcher, type WorkspaceReconcileResult } from "./watcher";
import {
  createDatabaseViewId,
  DatabaseRequestError,
  databaseFrontmatter,
  ensureDatabaseRecordPath,
  isDatabaseFilterGroup,
  loadDatabaseConfig,
  mapDatabaseFilterRules,
  normalizeDatabaseFilters,
  queryDatabaseRecords
} from "./database";
import { fileTimes } from "./file-times";
import { RevisionStore } from "./revisions";
import { WorkspacePresentationStore } from "./presentation";
import {
  planWorkspaceReferenceRepairs,
  rewriteMarkdownReferences
} from "./reference-repair";
import { WorkspaceTrash } from "./trash";
import { WorkspaceIndex } from "./workspace-index";
import {
  assetContentMatchesFileType,
  DEFAULT_ASSET_FILE_SIZE_MB,
  loadWorkspaceAssetPolicy,
  loadWorkspaceSettings,
  saveWorkspaceSettings,
  SUPPORTED_ASSET_CONTENT_TYPES,
  workspaceAssetPolicyFromSettings,
  type WorkspaceAssetPolicy
} from "./workspace-config";

export {
  DEFAULT_ASSET_FILE_SIZE_MB,
  SUPPORTED_ASSET_CONTENT_TYPES,
  WORKSPACE_CONFIG_PATH,
  type WorkspaceAssetPolicy
} from "./workspace-config";

export interface WorkspaceRuntimeOptions {
  rootPath: string;
}

export interface WorkspaceAsset {
  path: string;
  fileName: string;
  contentType: string;
  data: Buffer;
}

export type RumiEventSubscriber = (envelope: RumiEventEnvelope) => void;

const eventSourceClientStorage = new AsyncLocalStorage<string>();

export function enterRumiEventSourceClient(sourceClientId: string | undefined): void {
  eventSourceClientStorage.enterWith(sourceClientId ?? "");
}

export class RuntimeEventBus {
  private nextId = 1;
  private readonly subscribers = new Set<RumiEventSubscriber>();

  subscribe(subscriber: RumiEventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  publish(event: RumiEvent): RumiEventEnvelope {
    const sourceClientId = event.sourceClientId ?? eventSourceClientStorage.getStore();
    const sourcedEvent = sourceClientId ? { ...event, sourceClientId } : event;
    const envelope: RumiEventEnvelope = {
      id: this.nextId,
      emittedAt: new Date().toISOString(),
      event: sourcedEvent
    };
    this.nextId += 1;

    for (const subscriber of this.subscribers) {
      try {
        subscriber(envelope);
      } catch {
        // Event observers must not make a completed workspace command fail.
      }
    }

    return envelope;
  }
}

export class WorkspaceRuntime {
  readonly rootPath: string;
  readonly name: string;
  assetPolicy: WorkspaceAssetPolicy;
  readonly events = new RuntimeEventBus();
  private readonly revisions: RevisionStore;
  private readonly presentation: WorkspacePresentationStore;
  private readonly trash: WorkspaceTrash;
  private readonly workspaceIndex: WorkspaceIndex;
  private readonly backgroundTasks = new Set<Promise<void>>();
  private workspaceWatcher: WorkspaceWatcher | null = null;
  private iconIndexBuild: Promise<void> | null = null;

  private constructor(
    rootPath: string,
    workspaceIndex: WorkspaceIndex,
    assetPolicy: WorkspaceAssetPolicy,
    presentation: WorkspacePresentationStore
  ) {
    this.rootPath = rootPath;
    this.name = path.basename(rootPath);
    this.assetPolicy = assetPolicy;
    this.revisions = new RevisionStore({ rootPath });
    this.presentation = presentation;
    this.trash = new WorkspaceTrash(rootPath);
    this.workspaceIndex = workspaceIndex;
    // Icons render in the tree, so an icon edit from any source (save, record
    // property, external edit) refreshes clients' trees.
    workspaceIndex.onIconsChanged((paths) => {
      this.events.publish({ name: "workspace.treeChanged", path: paths[0]!, affects: ["tree"] });
    });
  }

  static async open(options: WorkspaceRuntimeOptions): Promise<WorkspaceRuntime> {
    const rootPath = path.resolve(options.rootPath);
    const stat = await fs.stat(rootPath).catch(() => null);

    if (!stat) {
      throw new Error(`Workspace root does not exist: ${rootPath}`);
    }

    if (!stat.isDirectory()) {
      throw new Error(`Workspace root must be a directory: ${rootPath}`);
    }

    const assetPolicy = await loadWorkspaceAssetPolicy(rootPath);
    const runtime = new WorkspaceRuntime(
      rootPath,
      await WorkspaceIndex.open(rootPath),
      assetPolicy,
      await WorkspacePresentationStore.open(rootPath)
    );
    await runtime.ensureRootIndexPage();
    return runtime;
  }

  info(): OpenWorkspaceResult {
    return {
      rootPath: this.rootPath,
      name: this.name
    };
  }

  async getWorkspaceSettings(): Promise<WorkspaceSettingsResult> {
    const settings = await loadWorkspaceSettings(this.rootPath);
    this.assetPolicy = workspaceAssetPolicyFromSettings(settings);
    return workspaceSettingsResult(settings);
  }

  async updateWorkspaceSettings(
    settings: WorkspaceSettings
  ): Promise<WorkspaceSettingsResult> {
    const normalizedSettings = await saveWorkspaceSettings(this.rootPath, settings);
    this.assetPolicy = workspaceAssetPolicyFromSettings(normalizedSettings);
    return workspaceSettingsResult(normalizedSettings);
  }

  async getTree(): Promise<WorkspaceNode> {
    this.buildIconIndexInBackground();
    const tree = await this.readDirectoryTree("");
    this.attachIcons(tree);
    return tree;
  }

  /**
   * Sets or removes the frontmatter icon of a page, record, folder, database,
   * or the workspace (""). A folder without a companion page gets one.
   */
  async setWorkspaceItemIcon(request: SetWorkspaceItemIconRequest): Promise<SavePageResult> {
    const icon = typeof request.icon === "string" ? request.icon.trim() : "";
    if (icon.length > MAX_WORKSPACE_ICON_LENGTH) {
      throw new Error("Icon value is too long");
    }

    const documentPath = await this.iconDocumentPath(request.path);
    const absolutePath = this.resolveAbsolutePath(documentPath);
    let result: SavePageResult | null = null;

    // Read, change only `icon`, and save against the version read. A save that
    // races another write re-reads and tries again.
    for (let attempt = 0; attempt < 3 && result?.status !== "saved"; attempt += 1) {
      const content = await fs.readFile(absolutePath, "utf8").catch((error: unknown) => {
        if (isNodeError(error) && error.code === "ENOENT") return null;
        throw error;
      });
      const parsed = content === null ? { frontmatter: {}, body: "" } : parseMarkdownFile(content);
      const frontmatter: FrontmatterRecord = { ...parsed.frontmatter };
      if (icon) frontmatter[WORKSPACE_ICON_KEY] = icon;
      else delete frontmatter[WORKSPACE_ICON_KEY];

      result = await this.savePage({
        path: documentPath,
        ...(content === null ? {} : { baseVersion: hashText(content) }),
        frontmatter,
        markdownBody: parsed.body,
        reason: "property-edit"
      });
    }

    return result!;
  }

  async readAsset(inputPath: string): Promise<WorkspaceAsset> {
    const relPath = normalizeWorkspacePath(inputPath);
    const segments = relPath.split("/");
    const extension = path.posix.extname(relPath).toLocaleLowerCase();

    if (
      !SUPPORTED_ASSET_CONTENT_TYPES[extension] ||
      segments[0] !== ".assets" ||
      segments.some((segment) => segment.startsWith(".") && segment !== ".assets")
    ) {
      throw new Error(`Path is not a readable workspace asset: ${inputPath}`);
    }

    const absolutePath = this.resolveAbsolutePath(relPath);
    for (let index = 0; index < segments.length; index += 1) {
      const segmentPath = segments.slice(0, index + 1).join("/");
      const segmentStat = await fs.lstat(this.resolveAbsolutePath(segmentPath));
      if (segmentStat.isSymbolicLink()) {
        throw new Error(`Workspace asset path contains a symlink: ${inputPath}`);
      }
      const isFinalSegment = index === segments.length - 1;
      if (isFinalSegment ? !segmentStat.isFile() : !segmentStat.isDirectory()) {
        throw new Error(`Workspace asset is not a file: ${inputPath}`);
      }
    }

    return {
      path: relPath,
      fileName: path.basename(relPath),
      contentType: SUPPORTED_ASSET_CONTENT_TYPES[extension]!,
      data: await fs.readFile(absolutePath)
    };
  }

  async listAssets(): Promise<AssetListResult> {
    const items: AssetListItem[] = [];
    const assetsRoot = this.resolveAbsolutePath(".assets");
    const rootStat = await fs.lstat(assetsRoot).catch((error: unknown) => {
      if (isNodeError(error) && error.code === "ENOENT") return null;
      throw error;
    });

    if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
      return { items };
    }

    const visit = async (relDirectoryPath: string): Promise<void> => {
      const entries = await fs.readdir(this.resolveAbsolutePath(relDirectoryPath), {
        withFileTypes: true
      }).catch((error: unknown) => {
        if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
          return [] as import("node:fs").Dirent[];
        }
        throw error;
      });

      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const relPath = normalizeWorkspacePath(path.posix.join(relDirectoryPath, entry.name));
        const entryStat = await fs.lstat(this.resolveAbsolutePath(relPath)).catch((error: unknown) => {
          if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
            return null;
          }
          throw error;
        });
        if (!entryStat || entryStat.isSymbolicLink()) continue;

        if (entryStat.isDirectory()) {
          await visit(relPath);
          continue;
        }

        const extension = path.posix.extname(relPath).toLocaleLowerCase();
        const contentType = SUPPORTED_ASSET_CONTENT_TYPES[extension];
        if (!entryStat.isFile() || !contentType) continue;

        items.push({
          path: relPath,
          fileName: path.posix.basename(relPath),
          contentType,
          size: entryStat.size,
          modifiedAt: entryStat.mtime.toISOString()
        });
      }
    };

    await visit(".assets");
    items.sort((left, right) => {
      const modifiedComparison = right.modifiedAt.localeCompare(left.modifiedAt);
      return modifiedComparison || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    });
    return { items };
  }

  async saveAsset(fileName: string, data: Uint8Array): Promise<SaveAssetResult> {
    return this.saveAssetStream(fileName, toAsyncByteSource(data));
  }

  async saveAssetStream(
    fileName: string,
    source: AsyncIterable<Uint8Array>
  ): Promise<SaveAssetResult> {
    const cleanedName = sanitizeAssetFileName(fileName);
    const extension = path.posix.extname(cleanedName).toLocaleLowerCase();
    const contentType = SUPPORTED_ASSET_CONTENT_TYPES[extension];
    if (!contentType) throw new Error(`Unsupported asset type: ${extension || "unknown"}`);
    if (this.assetPolicy.maxFileSizeMb === 0) {
      throw new Error("Asset uploads are disabled by this workspace's size setting");
    }
    if (!this.assetPolicy.allowedFileTypes.includes(extension)) {
      throw new Error(`Asset type is not allowed by this workspace: ${extension}`);
    }

    const uploadDirectory = this.resolveAbsolutePath(".rumi/uploads");
    const temporaryPath = path.join(uploadDirectory, `${process.pid}-${randomUUID()}.tmp`);
    const signatureChunks: Buffer[] = [];
    let signatureLength = 0;
    let totalLength = 0;

    await fs.mkdir(uploadDirectory, { recursive: true });
    await fs.mkdir(this.resolveAbsolutePath(".assets"), { recursive: true });

    try {
      const temporaryFile = await fs.open(temporaryPath, "wx");
      try {
        for await (const chunk of source) {
          if (chunk.byteLength === 0) continue;
          totalLength += chunk.byteLength;
          if (
            this.assetPolicy.maxFileSizeBytes !== null &&
            totalLength > this.assetPolicy.maxFileSizeBytes
          ) {
            throw new Error(
              `Asset exceeds this workspace's ${this.assetPolicy.maxFileSizeMb} MB upload limit`
            );
          }

          if (signatureLength < 4096) {
            const signatureChunk = Buffer.from(
              chunk.subarray(0, Math.min(chunk.byteLength, 4096 - signatureLength))
            );
            signatureChunks.push(signatureChunk);
            signatureLength += signatureChunk.byteLength;
          }
          await writeAll(temporaryFile, chunk);
        }
      } finally {
        await temporaryFile.close();
      }

      if (totalLength === 0) throw new Error("Asset content is required");
      const signature = Buffer.concat(signatureChunks, signatureLength);
      const validationData = extension === ".svg"
        ? await fs.readFile(temporaryPath)
        : signature;
      if (!assetContentMatchesFileType(extension, validationData)) {
        throw new Error(extension === ".svg"
          ? "SVG asset must be a complete static SVG without active or external content"
          : `Asset content does not match its ${extension} file type`);
      }

      const desiredPath = path.posix.join(".assets", cleanedName);
      let relPath: string;
      while (true) {
        relPath = await availableWorkspacePath(
          desiredPath,
          false,
          this.resolveAbsolutePath.bind(this)
        );
        try {
          await fs.link(temporaryPath, this.resolveAbsolutePath(relPath));
          break;
        } catch (error) {
          if (isNodeError(error) && error.code === "EEXIST") continue;
          throw error;
        }
      }

      const event: RumiEvent = {
        name: "asset.changed",
        path: relPath,
        changedBy: "editor",
        affects: ["asset", "workspace-tree"]
      };
      this.events.publish(event);
      return {
        status: "saved",
        path: relPath,
        fileName: path.posix.basename(relPath),
        contentType,
        events: [event]
      };
    } finally {
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }

  async openPage(inputPath: string): Promise<PageDocument> {
    const target = await this.resolvePageTarget(inputPath);
    const absolutePath = this.resolveAbsolutePath(target.path);
    const [content, stat, firstRevisions] = await Promise.all([
      fs.readFile(absolutePath, "utf8"),
      fs.stat(absolutePath),
      this.revisions.firstRevisionTimes([target.path])
    ]);
    const parsed = parseMarkdownFile(content);
    const database = target.kind === "page" ? await this.databaseContextForPage(target.path) : null;
    const pagePresentation = this.presentation.page(target.path);

    return {
      path: target.path,
      kind: target.kind,
      frontmatter: parsed.frontmatter,
      markdownBody: parsed.body,
      contentHash: hashText(content),
      frontmatterHash: hashJson(parsed.frontmatter),
      version: hashText(content),
      ...fileTimes(stat, firstRevisions.get(target.path)),
      ...pagePresentation,
      ...(database ? { database } : {})
    };
  }

  async updateImagePresentation(
    request: UpdateImagePresentationRequest
  ): Promise<UpdateImagePresentationResult> {
    const target = await this.resolvePageTarget(request.path);
    const updated = await this.presentation.updateImage({ ...request, path: target.path });

    if (updated.status === "conflict") {
      return {
        status: "conflict",
        path: target.path,
        presentation: updated.presentation,
        currentPresentationVersion: updated.currentPresentationVersion,
        attemptedBasePresentationVersion: updated.attemptedBasePresentationVersion
      };
    }

    const events: RumiEvent[] = updated.changed
      ? [{
          name: "page.changed",
          path: target.path,
          changedBy: "image-presentation",
          affects: ["presentation"]
        }]
      : [];
    for (const event of events) this.events.publish(event);
    return {
      status: "saved",
      path: target.path,
      presentation: updated.presentation,
      presentationVersion: updated.presentationVersion,
      events
    };
  }

  async savePage(request: SavePageRequest): Promise<SavePageResult> {
    const relPath = normalizeWorkspacePath(request.path);
    const absolutePath = this.resolveAbsolutePath(relPath);
    const currentContent = await fs.readFile(absolutePath, "utf8").catch((error: unknown) => {
      if (isNodeError(error) && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });
    const currentVersion = currentContent === null ? null : hashText(currentContent);

    if (request.baseVersion && currentVersion && request.baseVersion !== currentVersion) {
      return {
        status: "conflict",
        path: relPath,
        currentVersion,
        attemptedBaseVersion: request.baseVersion
      };
    }

    if (currentContent !== null) {
      await this.revisions.captureBaseline(relPath, currentContent, saveSource(request.reason));
    }

    const nextContent = serializeMarkdownFile(request.frontmatter, request.markdownBody);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, nextContent, "utf8");
    const { changedAt } = fileTimes(await fs.stat(absolutePath));
    await this.workspaceIndex.indexPath(relPath);

    const nextHash = hashText(nextContent);
    this.workspaceWatcher?.recordInternalPageWrite(relPath, nextHash);

    if (request.reason === "manual-save") {
      await this.revisions.checkpoint(
        relPath,
        nextContent,
        "manual-checkpoint",
        saveSource(request.reason)
      );
    } else {
      this.revisions.noteActivity(relPath, nextContent, saveSource(request.reason));
    }

    const event: RumiEvent = {
      name: "page.changed",
      path: relPath,
      version: nextHash,
      contentHash: nextHash,
      changedBy: request.reason,
      affects: ["frontmatter", "body"]
    };
    this.events.publish(event);

    return {
      status: "saved",
      path: relPath,
      version: nextHash,
      contentHash: nextHash,
      changedAt,
      changedIndexes: ["workspace-content"],
      events: [event]
    };
  }

  async appendToPage(request: AppendToPageRequest): Promise<AppendToPageResult> {
    const added = request.markdownBody.replace(/\r\n/gu, "\n").replace(/^\n+|\s+$/gu, "");
    if (!added) throw new Error("There is nothing to add");

    const { path: relPath } = await this.resolvePageTarget(request.path);
    const sourcePath = request.sourcePath
      ? (await this.resolvePageTarget(request.sourcePath)).path
      : null;
    if (sourcePath === relPath) throw new Error("The content is already on this page");
    const markdown = sourcePath ? this.rebaseReferences(added, sourcePath, relPath) : added;
    const absolutePath = this.resolveAbsolutePath(relPath);

    let currentContent = await fs.readFile(absolutePath, "utf8");
    for (;;) {
      await this.revisions.captureBaseline(relPath, currentContent, "editor");
      // Capturing takes time in which the page can be saved from elsewhere.
      const latestContent = await fs.readFile(absolutePath, "utf8");
      if (latestContent === currentContent) break;
      currentContent = latestContent;
    }

    const nextContent = appendMarkdown(currentContent, markdown);
    await fs.writeFile(absolutePath, nextContent, "utf8");
    await this.workspaceIndex.indexPath(relPath);
    const version = hashText(nextContent);
    this.workspaceWatcher?.recordInternalPageWrite(relPath, version);
    this.revisions.noteActivity(relPath, nextContent, "editor");

    const event: RumiEvent = {
      name: "page.changed",
      path: relPath,
      version,
      contentHash: version,
      changedBy: "page.append",
      affects: ["body"]
    };
    this.events.publish(event);
    return { status: "ok", path: relPath, version, events: [event] };
  }

  private rebaseReferences(markdown: string, sourcePath: string, targetPath: string): string {
    return rebaseMarkdownReferences(markdown, sourcePath, targetPath, (candidate) =>
      existsSync(this.resolveAbsolutePath(candidate))
    ).markdown;
  }

  async createPage(request: CreatePageRequest): Promise<WorkspaceMutationResult> {
    const parentPath = normalizeWorkspacePath(request.parentPath);
    const pageName = ensureMarkdownName(cleanWorkspaceName(request.name));
    const desiredPath = normalizeWorkspacePath(path.posix.join(parentPath, pageName));
    const relPath = await availableWorkspacePath(
      desiredPath,
      false,
      this.resolveAbsolutePath.bind(this)
    );
    const absolutePath = this.resolveAbsolutePath(relPath);
    const content = serializeMarkdownFile(
      request.frontmatter ?? {},
      request.markdownBody ?? ""
    );

    await ensureParentDirectory(absolutePath);
    await fs.writeFile(
      absolutePath,
      content,
      { encoding: "utf8", flag: "wx" }
    );
    this.workspaceWatcher?.recordInternalPageWrite(relPath, hashText(content));
    await this.revisions.checkpoint(
      relPath,
      await fs.readFile(absolutePath, "utf8"),
      "baseline",
      "runtime"
    );
    await this.workspaceIndex.indexPath(relPath);

    const result = mutationResult("page.changed", relPath, ["tree", "body", "frontmatter"]);
    this.publishResultEvents(result);
    return result;
  }

  async createFolder(request: CreateFolderRequest): Promise<WorkspaceMutationResult> {
    const parentPath = normalizeWorkspacePath(request.parentPath);
    const folderName = cleanWorkspaceName(request.name);
    const desiredPath = normalizeWorkspacePath(path.posix.join(parentPath, folderName));
    const relPath = await availableWorkspacePath(
      desiredPath,
      true,
      this.resolveAbsolutePath.bind(this)
    );
    const absolutePath = this.resolveAbsolutePath(relPath);

    await fs.mkdir(absolutePath, { recursive: false });

    const indexPath = folderIndexPathForDirectory(relPath);
    const indexContent = request.markdownBody ?? "";
    await fs.writeFile(this.resolveAbsolutePath(indexPath), indexContent, "utf8");
    this.workspaceWatcher?.recordInternalPageWrite(indexPath, hashText(indexContent));
    await this.revisions.checkpoint(
      indexPath,
      await fs.readFile(this.resolveAbsolutePath(indexPath), "utf8"),
      "baseline",
      "runtime"
    );
    await this.workspaceIndex.indexPath(indexPath);

    const result = mutationResult("folder.childrenChanged", relPath, ["tree", "body"]);
    this.publishResultEvents(result);
    return result;
  }

  async createDatabase(request: CreateDatabaseRequest): Promise<WorkspaceMutationResult> {
    const parentPath = normalizeWorkspacePath(request.parentPath);
    const databaseName = cleanWorkspaceName(request.name);
    const desiredPath = normalizeWorkspacePath(path.posix.join(parentPath, databaseName));
    const relPath = await availableWorkspacePath(
      desiredPath,
      true,
      this.resolveAbsolutePath.bind(this)
    );
    const absolutePath = this.resolveAbsolutePath(relPath);

    await fs.mkdir(absolutePath, { recursive: false });

    const configPath = databaseConfigPathForDirectory(relPath);
    const configContent = serializeMarkdownFile(
      {
        type: "database",
        properties: {},
        views: [{ id: "all", name: "All", type: "table", columns: [] }]
      },
      request.markdownBody ?? ""
    );
    await fs.writeFile(
      this.resolveAbsolutePath(configPath),
      configContent,
      "utf8"
    );
    this.workspaceWatcher?.recordInternalPageWrite(configPath, hashText(configContent));
    await this.revisions.checkpoint(
      configPath,
      await fs.readFile(this.resolveAbsolutePath(configPath), "utf8"),
      "baseline",
      "runtime"
    );
    await this.workspaceIndex.indexPath(configPath);

    const result: WorkspaceMutationResult = {
      status: "ok",
      path: relPath,
      events: [
        { name: "database.schemaChanged", path: relPath, affects: ["tree", "schema", "body"] },
        { name: "workspace.treeChanged", path: relPath, affects: ["tree"] }
      ]
    };
    this.publishResultEvents(result);
    return result;
  }

  async convertContainer(request: ConvertContainerRequest): Promise<WorkspaceMutationResult> {
    const containerPath = normalizeWorkspacePath(request.path);
    if (!containerPath) throw new Error("The workspace root cannot be converted");
    if (request.targetKind !== "folder" && request.targetKind !== "database") {
      throw new Error(`Unsupported container kind: ${String(request.targetKind)}`);
    }

    const absoluteContainerPath = this.resolveAbsolutePath(containerPath);
    const stat = await fs.stat(absoluteContainerPath);
    if (!stat.isDirectory()) throw new Error(`Container path must be a directory: ${containerPath}`);

    const indexPath = folderIndexPathForDirectory(containerPath);
    const databasePath = databaseConfigPathForDirectory(containerPath);
    const sourcePath = request.targetKind === "database" ? indexPath : databasePath;
    const targetPath = request.targetKind === "database" ? databasePath : indexPath;
    const sourceContent = await fs.readFile(this.resolveAbsolutePath(sourcePath), "utf8").catch(
      (error: unknown) => {
        if (isNodeError(error) && error.code === "ENOENT") {
          throw new Error(
            `${request.targetKind === "database" ? "Folder" : "Database"} companion does not exist: ${sourcePath}`
          );
        }
        throw error;
      }
    );
    await failIfExists(this.resolveAbsolutePath(targetPath));

    const parsedSource = parseMarkdownFile(sourceContent);
    const changedRecords: Array<{
      path: string;
      previousContent: string;
      nextContent: string;
      contentHash: string;
    }> = [];
    let targetContent: string;

    if (request.targetKind === "database") {
      const records = await this.readDirectContainerPages(containerPath);
      const properties = inferMergedDatabaseProperties(records.map((record) => record.frontmatter));
      const propertyNames = Object.keys(properties);

      for (const record of records) {
        const frontmatter = Object.fromEntries(
          propertyNames.map((property) => [
            property,
            normalizeConvertedDatabaseValue(record.frontmatter[property], properties[property]!.type)
          ])
        );
        const nextContent = serializeMarkdownFile(frontmatter, record.markdownBody);
        if (nextContent === record.content) continue;
        changedRecords.push({
          path: record.path,
          previousContent: record.content,
          nextContent,
          contentHash: hashText(nextContent)
        });
      }

      const {
        type: _type,
        properties: _properties,
        recordPage: _recordPage,
        views: _views,
        ...folderFrontmatter
      } =
        parsedSource.frontmatter;
      targetContent = serializeMarkdownFile(
        {
          ...folderFrontmatter,
          type: "database",
          properties,
          views: [{ id: "all", name: "All", type: "table", columns: propertyNames }]
        },
        parsedSource.body
      );
    } else {
      const {
        type: _type,
        properties: _properties,
        recordPage: _recordPage,
        views: _views,
        ...folderFrontmatter
      } =
        parsedSource.frontmatter;
      targetContent = serializeMarkdownFile(folderFrontmatter, parsedSource.body);
    }

    for (const record of changedRecords) {
      await this.revisions.checkpoint(
        record.path,
        record.previousContent,
        "before-container-conversion",
        "runtime"
      );
    }
    await this.revisions.checkpoint(sourcePath, sourceContent, "before-container-conversion", "runtime");

    const writtenRecords: typeof changedRecords = [];
    let companionMoved = false;
    try {
      for (const record of changedRecords) {
        await fs.writeFile(this.resolveAbsolutePath(record.path), record.nextContent, "utf8");
        writtenRecords.push(record);
      }
      await fs.rename(this.resolveAbsolutePath(sourcePath), this.resolveAbsolutePath(targetPath));
      companionMoved = true;
      await fs.writeFile(this.resolveAbsolutePath(targetPath), targetContent, "utf8");
    } catch (error) {
      await Promise.allSettled(
        writtenRecords.map((record) =>
          fs.writeFile(this.resolveAbsolutePath(record.path), record.previousContent, "utf8")
        )
      );
      if (companionMoved) {
        await fs.rename(this.resolveAbsolutePath(targetPath), this.resolveAbsolutePath(sourcePath))
          .catch(() => undefined);
        await fs.writeFile(this.resolveAbsolutePath(sourcePath), sourceContent, "utf8")
          .catch(() => undefined);
      }
      throw error;
    }

    for (const record of changedRecords) {
      this.workspaceWatcher?.recordInternalPageWrite(record.path, record.contentHash);
      await this.workspaceIndex.indexPath(record.path);
      await this.revisions.checkpoint(
        record.path,
        record.nextContent,
        "container-conversion",
        "runtime"
      );
    }
    this.workspaceWatcher?.recordInternalPageWrite(targetPath, hashText(targetContent));
    await this.revisions.move(sourcePath, targetPath);
    await this.workspaceIndex.movePath(sourcePath, targetPath);
    await this.revisions.checkpoint(
      targetPath,
      targetContent,
      "container-conversion",
      "runtime"
    );

    const contentEvents: RumiEvent[] = changedRecords.map((record) => ({
      name: "page.changed",
      path: record.path,
      changedBy: "container-conversion",
      version: record.contentHash,
      contentHash: record.contentHash,
      affects: ["frontmatter", "database"]
    }));
    const result: WorkspaceMutationResult = {
      status: "ok",
      path: containerPath,
      events: [
        ...contentEvents,
        {
          name: "page.moved",
          path: targetPath,
          previousPath: sourcePath,
          affects: ["tree", "links", "search"]
        },
        ...(request.targetKind === "database"
          ? [
              {
                name: "database.schemaChanged" as const,
                path: containerPath,
                affects: ["tree", "schema", "body"]
              },
              {
                name: "database.recordsChanged" as const,
                path: containerPath,
                affects: ["records", "frontmatter"]
              }
            ]
          : [
              {
                name: "folder.childrenChanged" as const,
                path: containerPath,
                affects: ["tree", "body"]
              }
            ]),
        { name: "workspace.treeChanged", path: containerPath, affects: ["tree"] }
      ]
    };
    this.publishResultEvents(result);
    this.scheduleReferenceRepair(sourcePath, targetPath);
    return result;
  }

  async queryDatabase(request: QueryDatabaseRequest): Promise<QueryDatabaseResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    validateDatabaseFilterMode(request.filterMode);
    validateDatabaseQueryFilters(request.filters ?? []);
    validateDatabaseSorts(request.sorts ?? [], config.schema.properties, true);
    const indexed = await this.workspaceIndex.databaseRecords(config.databasePath);
    const firstRevisions = await this.revisions.firstRevisionTimes(indexed.map((record) => record.path));
    const records = await Promise.all(indexed.map(async (record) => {
      const stat = await fs.stat(this.resolveAbsolutePath(record.path)).catch((error: unknown) => {
        // Deleted outside the app a moment ago; the index follows.
        if (isNodeError(error) && error.code === "ENOENT") return null;
        throw error;
      });
      return stat ? [{ ...record, ...fileTimes(stat, firstRevisions.get(record.path)) }] : [];
    }));
    return queryDatabaseRecords(config, records.flat(), request);
  }

  async createDatabaseRecord(
    request: CreateDatabaseRecordRequest
  ): Promise<WorkspaceMutationResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const requestedName = request.name ? cleanWorkspaceName(request.name) : null;
    const desiredPath = normalizeWorkspacePath(path.posix.join(
      config.databasePath,
      requestedName ? ensureMarkdownName(requestedName) : "Untitled.md"
    ));
    const recordPath = await availableWorkspacePath(
      desiredPath,
      false,
      this.resolveAbsolutePath.bind(this)
    );
    const absolutePath = this.resolveAbsolutePath(recordPath);
    const frontmatter = request.frontmatter ?? {};
    const sourcePath = request.sourcePath
      ? (await this.resolvePageTarget(request.sourcePath)).path
      : null;
    const markdownBody = sourcePath
      ? this.rebaseReferences(request.markdownBody ?? "", sourcePath, recordPath)
      : request.markdownBody ?? "";
    const recordContent = serializeMarkdownFile(
      frontmatter,
      Object.keys(frontmatter).length === 0 ? withoutFrontmatterOpening(markdownBody) : markdownBody
    );

    await fs.writeFile(
      absolutePath,
      recordContent,
      { encoding: "utf8", flag: "wx" }
    );
    this.workspaceWatcher?.recordInternalPageWrite(recordPath, hashText(recordContent));
    await this.revisions.checkpoint(
      recordPath,
      await fs.readFile(absolutePath, "utf8"),
      "baseline",
      "runtime"
    );
    await this.workspaceIndex.indexPath(recordPath);

    const result: WorkspaceMutationResult = {
      status: "ok",
      path: recordPath,
      events: [
        {
          name: "page.changed",
          path: recordPath,
          changedBy: "database.createRecord",
          affects: ["tree", "frontmatter", "body"]
        },
        { name: "database.recordsChanged", path: config.databasePath, affects: ["records"] },
        { name: "workspace.treeChanged", path: recordPath, affects: ["tree"] }
      ]
    };
    this.publishResultEvents(result);
    return result;
  }

  async updateDatabaseRecordProperty(
    request: UpdateDatabaseRecordPropertyRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const recordPath = ensureDatabaseRecordPath(config.databasePath, request.recordPath);
    if (isFileTimeProperty(request.property)) {
      throw new DatabaseRequestError(`File times cannot be edited: ${request.property}`);
    }
    const page = await this.openPage(recordPath);
    const frontmatter = { ...page.frontmatter };

    if (request.value === undefined) {
      delete frontmatter[request.property];
    } else {
      frontmatter[request.property] = request.value;
    }

    const result = await this.savePage({
      path: recordPath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      frontmatter,
      markdownBody: page.markdownBody,
      reason: "property-edit"
    });

    if (result.status === "conflict") {
      return result;
    }

    const databaseEvent: RumiEvent = {
      name: "database.recordsChanged",
      path: config.databasePath,
      affects: ["records", request.property]
    };
    this.events.publish(databaseEvent);

    return {
      ...result,
      events: [...result.events, databaseEvent]
    };
  }

  async updateDatabaseSchema(request: UpdateDatabaseSchemaRequest): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const result = await this.savePage({
      path: config.configPath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      frontmatter: databaseFrontmatter(
        config.frontmatter,
        request.properties,
        request.views,
        request.recordPage
      ),
      markdownBody: config.markdownBody,
      reason: "property-edit"
    });

    if (result.status === "conflict") {
      return result;
    }

    const databaseEvent: RumiEvent = {
      name: "database.schemaChanged",
      path: config.databasePath,
      affects: ["schema", "views"]
    };
    this.events.publish(databaseEvent);

    return {
      ...result,
      events: [...result.events, databaseEvent]
    };
  }

  async createDatabaseProperty(
    request: CreateDatabasePropertyRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const baseVersion = requiredDatabaseSchemaBaseVersion(request.baseVersion);
    const property = request.property.trim();

    if (!property) throw new DatabaseRequestError("Database property name cannot be empty");
    if (isReservedPropertyName(property)) throw new DatabaseRequestError(reservedPropertyNameMessage(property));
    if (
      config.schema.properties[property] ||
      config.schema.unsupportedProperties.includes(property)
    ) {
      throw new DatabaseRequestError(`Database property already exists: ${property}`);
    }
    if (!isDatabasePropertyType(request.type)) {
      throw new DatabaseRequestError(`Unsupported database property type: ${String(request.type)}`);
    }

    const targetViewId = request.viewId ?? config.schema.views[0]?.id;
    if (request.viewId && !config.schema.views.some((view) => view.id === request.viewId)) {
      throw new DatabaseRequestError(`Database view does not exist: ${request.viewId}`);
    }
    const views = config.schema.views.map((view) => (
      view.id === targetViewId && !view.columns.includes(property)
        ? { ...view, columns: [...view.columns, property] }
        : view
    ));

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      baseVersion,
      properties: {
        ...config.schema.properties,
        [property]: request.type === "select" || request.type === "multi-select"
          ? { type: request.type, options: [] }
          : { type: request.type }
      },
      views,
      recordPage: config.schema.recordPage
    });
  }

  async createDatabaseView(request: CreateDatabaseViewRequest): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const baseVersion = requiredDatabaseSchemaBaseVersion(request.baseVersion);
    if (request.type !== "table") {
      throw new DatabaseRequestError(`Unsupported database view type: ${String(request.type)}`);
    }

    const source = request.sourceViewId
      ? config.schema.views.find((view) => view.id === request.sourceViewId)
      : undefined;
    if (request.sourceViewId && !source) {
      throw new DatabaseRequestError(`Database view does not exist: ${request.sourceViewId}`);
    }
    const requestedName = request.name.trim() || (source ? `${source.name} copy` : "Table");
    const name = availableDatabaseViewName(config.schema.views, requestedName);
    const id = createDatabaseViewId(config.schema.views, name);
    const view: DatabaseView = source
      ? { ...source, id, name }
      : {
          id,
          name,
          type: "table",
          columns: Object.keys(config.schema.properties)
        };

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      baseVersion,
      properties: config.schema.properties,
      views: [...config.schema.views, view],
      recordPage: config.schema.recordPage
    });
  }

  async updateDatabaseView(request: UpdateDatabaseViewRequest): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const baseVersion = requiredDatabaseSchemaBaseVersion(request.baseVersion);
    const current = config.schema.views.find((view) => view.id === request.viewId);
    if (!current) {
      throw new DatabaseRequestError(`Database view does not exist: ${request.viewId}`);
    }

    const name = request.name.trim();
    if (!name) throw new DatabaseRequestError("Database view name cannot be empty");
    if (
      config.schema.views.some(
        (view) => view.id !== current.id && view.name.toLocaleLowerCase() === name.toLocaleLowerCase()
      )
    ) {
      throw new DatabaseRequestError(`Database view already exists: ${name}`);
    }

    if (
      !Array.isArray(request.columns)
      || request.columns.some((property) => typeof property !== "string")
    ) {
      throw new DatabaseRequestError("Database view columns must be a property list");
    }
    const columns = [...new Set(request.columns)];
    const unknownColumn = columns.find((property) => (
      !isFileTimeProperty(property) && !Object.hasOwn(config.schema.properties, property)
    ));
    if (unknownColumn) {
      throw new DatabaseRequestError(`Database property does not exist: ${unknownColumn}`);
    }
    validateDatabaseFilterMode(request.filterMode);
    validateDatabaseFilters(request.filters ?? [], config.schema.properties);
    const filters = normalizeDatabaseFilters(request.filters ?? []);
    validateDatabaseSorts(request.sorts ?? [], config.schema.properties);
    const sorts = request.sorts ?? [];

    const nextView: DatabaseView = {
      id: current.id,
      name,
      type: "table",
      columns,
      ...(filters.length > 0
        ? {
            filters,
            ...(request.filterMode === "or" ? { filterMode: "or" as const } : {})
          }
        : {}),
      ...(sorts.length > 0 ? { sorts } : {})
    };

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      baseVersion,
      properties: config.schema.properties,
      views: config.schema.views.map((view) => view.id === current.id ? nextView : view),
      recordPage: config.schema.recordPage
    });
  }

  async deleteDatabaseView(request: DeleteDatabaseViewRequest): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const baseVersion = requiredDatabaseSchemaBaseVersion(request.baseVersion);
    if (!config.schema.views.some((view) => view.id === request.viewId)) {
      throw new DatabaseRequestError(`Database view does not exist: ${request.viewId}`);
    }
    if (config.schema.views.length <= 1) {
      throw new DatabaseRequestError("A database must keep at least one view");
    }

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      baseVersion,
      properties: config.schema.properties,
      views: config.schema.views.filter((view) => view.id !== request.viewId),
      recordPage: config.schema.recordPage
    });
  }

  async setDatabaseRecordPagePropertyVisibility(
    request: SetDatabaseRecordPagePropertyVisibilityRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const baseVersion = requiredDatabaseSchemaBaseVersion(request.baseVersion);
    const property = request.property.trim();
    if (!config.schema.properties[property]) {
      throw new DatabaseRequestError(
        `Database property does not exist: ${property || request.property}`
      );
    }

    const hidden = new Set(config.schema.recordPage.hiddenProperties);
    if (request.visible) hidden.delete(property);
    else hidden.add(property);

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      baseVersion,
      properties: config.schema.properties,
      views: config.schema.views,
      recordPage: { hiddenProperties: [...hidden] }
    });
  }

  async createDatabasePropertyOption(
    request: CreateDatabasePropertyOptionRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const property = request.property.trim();
    const option = request.option.trim();
    const definition = config.schema.properties[property];

    if (!definition || (definition.type !== "select" && definition.type !== "multi-select")) {
      throw new Error(`Database property is not a select: ${property || request.property}`);
    }

    if (!option) {
      throw new Error("Database option name cannot be empty");
    }

    if ((definition.options ?? []).some((candidate) => candidate.name.toLowerCase() === option.toLowerCase())) {
      throw new Error(`Database option already exists: ${option}`);
    }

    if (request.color && !DATABASE_PROPERTY_OPTION_COLORS.includes(request.color)) {
      throw new Error(`Unsupported database option color: ${request.color}`);
    }

    const color = request.color ?? randomDatabasePropertyOptionColor();

    return this.updateDatabaseSchema({
      databasePath: config.databasePath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      properties: {
        ...config.schema.properties,
        [property]: {
          ...definition,
          options: [...(definition.options ?? []), { name: option, color }]
        }
      },
      views: config.schema.views
    });
  }

  async updateDatabasePropertyOption(
    request: UpdateDatabasePropertyOptionRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const property = request.property.trim();
    const optionName = request.option.trim();
    const definition = config.schema.properties[property];

    if (!["rename", "change-color", "delete"].includes(request.action)) {
      throw new Error(`Unsupported database option action: ${String(request.action)}`);
    }

    if (!definition || (definition.type !== "select" && definition.type !== "multi-select")) {
      throw new Error(`Database property is not a select: ${property || request.property}`);
    }

    const currentOption = (definition.options ?? []).find((option) => option.name === optionName);
    if (!currentOption) {
      throw new Error(`Database option does not exist: ${optionName || request.option}`);
    }

    let replacementName: string | undefined;
    if (request.action === "rename") {
      replacementName = request.newName.trim();
      if (!replacementName) {
        throw new Error("Database option name cannot be empty");
      }
      if (
        replacementName.toLowerCase() !== optionName.toLowerCase() &&
        (definition.options ?? []).some(
          (option) => option.name.toLowerCase() === replacementName?.toLowerCase()
        )
      ) {
        throw new Error(`Database option already exists: ${replacementName}`);
      }
    }

    if (
      request.action === "change-color" &&
      !DATABASE_PROPERTY_OPTION_COLORS.includes(request.color)
    ) {
      throw new Error(`Unsupported database option color: ${request.color}`);
    }

    const nextOptions = (definition.options ?? []).flatMap((option) => {
      if (option.name !== optionName) return [option];
      if (request.action === "delete") return [];
      if (request.action === "rename") return [{ ...option, name: replacementName ?? option.name }];
      return [{ ...option, color: request.color }];
    });
    const records = request.action === "change-color"
      ? []
      : (await this.queryDatabase({ databasePath: config.databasePath })).records;
    const views = config.schema.views.map((view) => ({
      ...view,
      ...(view.filters
        ? {
            filters: mapDatabaseFilterRules(view.filters, (filter) => {
              if (filter.property !== property) return filter;
              const nextValue = updateDatabaseOptionReference(
                filter.value,
                optionName,
                request.action === "rename" ? replacementName : undefined
              );
              const valueRemoved = nextValue === undefined
                || (Array.isArray(nextValue) && nextValue.length === 0);
              return valueRemoved && filter.value !== undefined
                ? null
                : { ...filter, value: nextValue };
            })
          }
        : {})
    }));
    const schemaResult = await this.updateDatabaseSchema({
      databasePath: config.databasePath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      properties: {
        ...config.schema.properties,
        [property]: { ...definition, options: nextOptions }
      },
      views
    });

    if (schemaResult.status === "conflict" || request.action === "change-color") {
      return schemaResult;
    }

    for (const record of records) {
      if (!Object.prototype.hasOwnProperty.call(record.frontmatter, property)) continue;
      const currentValue = record.frontmatter[property];
      const nextValue = updateDatabaseOptionReference(
        currentValue,
        optionName,
        request.action === "rename" ? replacementName : undefined
      );
      if (JSON.stringify(nextValue) === JSON.stringify(currentValue)) continue;
      await this.updateDatabaseRecordProperty({
        databasePath: config.databasePath,
        recordPath: record.path,
        baseVersion: record.version,
        property,
        value: nextValue
      });
    }

    return schemaResult;
  }

  async changeDatabasePropertyType(
    request: ChangeDatabasePropertyTypeRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const property = request.property.trim();
    const definition = config.schema.properties[property];

    if (!["text", "number", "date", "checkbox", "select", "multi-select"].includes(request.type)) {
      throw new Error(`Unsupported database property type: ${String(request.type)}`);
    }

    if (!definition) {
      throw new Error(`Database property does not exist: ${property || request.property}`);
    }

    const records = (await this.queryDatabase({ databasePath: config.databasePath })).records;
    const convertedValues = records.map((record) => ({
      record,
      value: convertDatabasePropertyValue(record.frontmatter[property], request.type)
    }));
    const nextDefinition = databasePropertyDefinitionForType(
      request.type,
      definition,
      convertedValues.map(({ value }) => value)
    );
    const nextProperties = {
      ...config.schema.properties,
      [property]: nextDefinition
    };
    const views = config.schema.views.map((view) => ({
      ...view,
      ...(view.filters
        ? {
            filters: mapDatabaseFilterRules(
              view.filters,
              (filter) => (
                filter.property !== property || databaseFilterRuleIsValid(filter, nextProperties)
                  ? filter
                  : null
              )
            )
          }
        : {})
    }));
    const schemaResult = await this.updateDatabaseSchema({
      databasePath: config.databasePath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      properties: nextProperties,
      views
    });

    if (schemaResult.status === "conflict") return schemaResult;

    for (const { record, value } of convertedValues) {
      if (!Object.prototype.hasOwnProperty.call(record.frontmatter, property)) continue;
      if (JSON.stringify(value) === JSON.stringify(record.frontmatter[property])) continue;
      await this.updateDatabaseRecordProperty({
        databasePath: config.databasePath,
        recordPath: record.path,
        baseVersion: record.version,
        property,
        value
      });
    }

    return schemaResult;
  }

  async deleteDatabaseProperty(
    request: DeleteDatabasePropertyRequest
  ): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const property = request.property.trim();

    if (!config.schema.properties[property]) {
      throw new Error(`Database property does not exist: ${property || request.property}`);
    }

    const records = (await this.queryDatabase({ databasePath: config.databasePath })).records;
    const { [property]: _deleted, ...properties } = config.schema.properties;
    const views = config.schema.views.map((view) => ({
      ...view,
      columns: view.columns.filter((column) => column !== property),
      ...(view.filters
        ? {
            filters: mapDatabaseFilterRules(
              view.filters,
              (filter) => filter.property === property ? null : filter
            )
          }
        : {}),
      ...(view.sorts ? { sorts: view.sorts.filter((sort) => sort.property !== property) } : {})
    }));
    const schemaResult = await this.updateDatabaseSchema({
      databasePath: config.databasePath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      properties,
      views,
      recordPage: {
        hiddenProperties: config.schema.recordPage.hiddenProperties.filter(
          (candidate) => candidate !== property
        )
      }
    });

    if (schemaResult.status === "conflict") return schemaResult;

    for (const record of records) {
      if (!Object.prototype.hasOwnProperty.call(record.frontmatter, property)) continue;
      await this.updateDatabaseRecordProperty({
        databasePath: config.databasePath,
        recordPath: record.path,
        baseVersion: record.version,
        property,
        value: undefined
      });
    }

    return schemaResult;
  }

  async renameDatabaseProperty(request: RenameDatabasePropertyRequest): Promise<SavePageResult> {
    const config = await loadDatabaseConfig(this.rootPath, request.databasePath);
    const property = request.property.trim();
    const newName = request.newName.trim();

    if (!property || !config.schema.properties[property]) {
      throw new Error(`Database property does not exist: ${property || request.property}`);
    }

    if (!newName) {
      throw new Error("Database property name cannot be empty");
    }

    if (isReservedPropertyName(newName) && property !== newName) {
      throw new DatabaseRequestError(reservedPropertyNameMessage(newName));
    }

    const allPropertyNames = new Set([
      ...Object.keys(config.schema.properties),
      ...config.schema.unsupportedProperties
    ]);

    if (property !== newName && allPropertyNames.has(newName)) {
      throw new Error(`Database property already exists: ${newName}`);
    }

    if (property === newName) {
      return this.updateDatabaseSchema({
        databasePath: config.databasePath,
        ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
        properties: config.schema.properties,
        views: config.schema.views
      });
    }

    const records = (await this.queryDatabase({ databasePath: config.databasePath })).records;

    for (const record of records) {
      if (
        Object.prototype.hasOwnProperty.call(record.frontmatter, property) &&
        Object.prototype.hasOwnProperty.call(record.frontmatter, newName)
      ) {
        throw new Error(`${record.path} already has a ${newName} property`);
      }
    }

    const properties = Object.fromEntries(
      Object.entries(config.schema.properties).map(([name, definition]) => [
        name === property ? newName : name,
        definition
      ])
    );
    const views = config.schema.views.map((view) => ({
      ...view,
      columns: view.columns.map((column) => (column === property ? newName : column)),
      ...(view.filters
        ? {
            filters: mapDatabaseFilterRules(view.filters, (filter) => ({
              ...filter,
              property: filter.property === property ? newName : filter.property
            }))
          }
        : {}),
      ...(view.sorts
        ? {
            sorts: view.sorts.map((sort) => ({
              ...sort,
              property: sort.property === property ? newName : sort.property
            }))
          }
        : {})
    }));
    const schemaResult = await this.updateDatabaseSchema({
      databasePath: config.databasePath,
      ...(request.baseVersion ? { baseVersion: request.baseVersion } : {}),
      properties,
      views,
      recordPage: {
        hiddenProperties: config.schema.recordPage.hiddenProperties.map(
          (candidate) => candidate === property ? newName : candidate
        )
      }
    });

    if (schemaResult.status === "conflict") {
      return schemaResult;
    }

    for (const record of records) {
      if (!Object.prototype.hasOwnProperty.call(record.frontmatter, property)) {
        continue;
      }

      const value = record.frontmatter[property];
      await this.updateDatabaseRecordProperty({
        databasePath: config.databasePath,
        recordPath: record.path,
        baseVersion: record.version,
        property,
        value: undefined
      });
      const latest = await this.openPage(record.path);
      await this.updateDatabaseRecordProperty({
        databasePath: config.databasePath,
        recordPath: record.path,
        baseVersion: latest.version,
        property: newName,
        value
      });
    }

    return schemaResult;
  }

  async renameNode(request: RenameNodeRequest): Promise<WorkspaceMutationResult> {
    const oldPath = normalizeWorkspacePath(request.path);
    const absoluteOldPath = this.resolveAbsolutePath(oldPath);
    const stat = await fs.stat(absoluteOldPath);
    const parentPath = path.posix.dirname(oldPath) === "." ? "" : path.posix.dirname(oldPath);
    const newName = cleanWorkspaceName(request.newName);
    const finalName = stat.isFile() && oldPath.toLowerCase().endsWith(".md") ? ensureMarkdownName(newName) : newName;
    const desiredPath = normalizeWorkspacePath(path.posix.join(parentPath, finalName));

    if (desiredPath === oldPath) {
      return { status: "ok", path: oldPath, previousPath: oldPath, events: [] };
    }

    const newPath = await availableWorkspacePath(
      desiredPath,
      stat.isDirectory(),
      this.resolveAbsolutePath.bind(this)
    );
    const absoluteNewPath = this.resolveAbsolutePath(newPath);

    await fs.rename(absoluteOldPath, absoluteNewPath);

    if (stat.isDirectory()) {
      await renameDirectoryCompanionAfterDirectoryRename(newPath, path.posix.basename(oldPath), this.resolveAbsolutePath.bind(this));
    }

    await this.revisions.move(oldPath, newPath);
    await this.workspaceIndex.movePath(oldPath, newPath);
    await this.presentation.moveWorkspacePath(oldPath, newPath);

    const database = stat.isFile() ? await this.databaseContextForPage(newPath) : null;
    const movedResult = mutationResult("page.moved", newPath, ["tree", "links", "search"], oldPath);
    const result: WorkspaceMutationResult = database
      ? {
          ...movedResult,
          events: [
            ...movedResult.events,
            {
              name: "database.recordsChanged",
              path: database.databasePath,
              affects: ["records", "title"]
            }
          ]
        }
      : movedResult;
    this.publishResultEvents(result);
    this.scheduleReferenceRepair(oldPath, newPath);
    return result;
  }

  async moveNode(request: MoveNodeRequest): Promise<WorkspaceMutationResult> {
    const oldPath = normalizeWorkspacePath(request.path);
    const newParentPath = normalizeWorkspacePath(request.newParentPath);
    const absoluteOldPath = this.resolveAbsolutePath(oldPath);
    const stat = await fs.stat(absoluteOldPath);
    const desiredPath = normalizeWorkspacePath(path.posix.join(newParentPath, path.posix.basename(oldPath)));

    if (oldPath === desiredPath) {
      const result = mutationResult("page.moved", desiredPath, ["tree"], oldPath);
      this.publishResultEvents(result);
      return result;
    }

    if (stat.isDirectory() && desiredPath.startsWith(`${oldPath}/`)) {
      throw new Error("Cannot move a folder into itself");
    }

    const newPath = await availableWorkspacePath(
      desiredPath,
      stat.isDirectory(),
      this.resolveAbsolutePath.bind(this)
    );
    const absoluteNewPath = this.resolveAbsolutePath(newPath);
    await fs.mkdir(path.dirname(absoluteNewPath), { recursive: true });
    await fs.rename(absoluteOldPath, absoluteNewPath);
    if (stat.isDirectory() && path.posix.basename(oldPath) !== path.posix.basename(newPath)) {
      await renameDirectoryCompanionAfterDirectoryRename(
        newPath,
        path.posix.basename(oldPath),
        this.resolveAbsolutePath.bind(this)
      );
    }
    await this.revisions.move(oldPath, newPath);
    await this.workspaceIndex.movePath(oldPath, newPath);
    await this.presentation.moveWorkspacePath(oldPath, newPath);

    const result = mutationResult("page.moved", newPath, ["tree", "links", "search"], oldPath);
    this.publishResultEvents(result);
    this.scheduleReferenceRepair(oldPath, newPath);
    return result;
  }

  async deleteNode(request: DeleteNodeRequest): Promise<DeleteNodeResult> {
    const relPath = normalizeWorkspacePath(request.path);
    if (!relPath || relPath === "." || relPath.split("/")[0]?.toLocaleLowerCase() === ".rumi") {
      throw new Error("The workspace root and .rumi internals cannot be moved to Trash");
    }
    const absolutePath = this.resolveAbsolutePath(relPath);
    const stat = await fs.stat(absolutePath);

    if (stat.isDirectory() && !request.recursive) {
      throw new Error("Moving a folder or database to Trash requires recursive mode");
    }

    await this.checkpointNodeBeforeDelete(relPath, absolutePath, stat);
    const revisionObjects = await this.revisions.objectsAtOrBelow(relPath);
    const presentationPages = this.presentation.pagesAtOrBelow(relPath);
    const trashed = await this.trash.move(relPath, revisionObjects, presentationPages);
    await this.presentation.removePagesAtOrBelow(relPath);
    await this.revisions.markDeleted(relPath);
    await this.workspaceIndex.removePath(relPath);

    const result = mutationResult("page.deleted", relPath, ["tree"]);
    result.events = result.events.map((event) => ({
      ...event,
      changedBy: "trash.move",
      trashItemId: trashed.item.id
    }));
    this.publishResultEvents(result);
    return { ...result, trashItem: trashed.item };
  }

  async listTrash(): Promise<TrashListResult> {
    return { items: await this.trash.list() };
  }

  async openTrashPage(id: string, originalPagePath?: string): Promise<TrashPageResult> {
    const trashed = await this.trash.readPage(id, originalPagePath);
    const parsed = parseMarkdownFile(trashed.content);
    const contentHash = hashText(trashed.content);
    return {
      item: trashed.item,
      page: {
        path: trashed.path,
        kind: trashed.kind,
        frontmatter: parsed.frontmatter,
        markdownBody: parsed.body,
        contentHash,
        frontmatterHash: hashJson(parsed.frontmatter),
        version: contentHash,
        presentation: trashed.presentation,
        presentationVersion: hashJson(trashed.presentation)
      }
    };
  }

  async restoreTrashItem(request: RestoreTrashItemRequest): Promise<RestoreTrashItemResult> {
    const restored = await this.trash.restore(request.id);
    await this.revisions.restoreObjects(
      restored.revisionObjects,
      restored.item.originalPath,
      restored.path
    );
    await this.workspaceIndex.indexPath(restored.path);
    await this.presentation.restorePages(
      restored.presentationPages,
      restored.item.originalPath,
      restored.path
    );
    const event: RumiEvent = {
      name: "workspace.treeChanged",
      path: restored.path,
      previousPath: restored.item.originalPath,
      changedBy: "trash.restore",
      affects: ["tree", "search", "database", "asset"]
    };
    this.events.publish(event);
    return {
      status: "ok",
      item: restored.item,
      path: restored.path,
      originalPath: restored.item.originalPath,
      restoredToOriginalPath: restored.path === restored.item.originalPath,
      events: [event]
    };
  }

  async deleteTrashItem(request: DeleteTrashItemRequest): Promise<DeleteTrashItemResult> {
    const deleted = await this.trash.deleteForever(request.id);
    const event: RumiEvent = {
      name: "trash.changed",
      path: deleted.item.originalPath,
      changedBy: "trash.deleteForever",
      trashItemId: deleted.item.id,
      affects: ["trash"]
    };
    this.events.publish(event);
    return {
      status: "ok",
      item: deleted.item,
      events: [event]
    };
  }

  async rebuildIndex(): Promise<{ status: "ok"; indexedAt: string; documentCount: number }> {
    const documentCount = await this.workspaceIndex.rebuild();
    const event: RumiEvent = { name: "index.rebuilt", affects: ["search", "database"] };
    this.events.publish(event);
    return {
      status: "ok",
      indexedAt: new Date().toISOString(),
      documentCount
    };
  }

  async searchWorkspace(request: SearchWorkspaceRequest): Promise<SearchWorkspaceResult> {
    return this.workspaceIndex.search(request);
  }

  async reconcileWorkspace(): Promise<WorkspaceReconcileResult> {
    const watcher = await this.getWorkspaceWatcher();
    return watcher.reconcile();
  }

  async startWatchingWorkspace(): Promise<void> {
    const watcher = await this.getWorkspaceWatcher();
    await watcher.start();
  }

  async stopWatchingWorkspace(): Promise<void> {
    await this.workspaceWatcher?.stop();
    await this.flushBackgroundTasks();
    await this.revisions.flush();
    this.workspaceIndex.close();
    this.workspaceWatcher = null;
  }

  async flushBackgroundTasks(): Promise<void> {
    await Promise.all([...this.backgroundTasks]);
  }

  async checkpointNow(request: CheckpointRequest): Promise<RevisionEntry> {
    const target = await this.resolvePageTarget(request.path);
    const content = await fs.readFile(this.resolveAbsolutePath(target.path), "utf8");
    return this.revisions.checkpoint(
      target.path,
      content,
      request.reason ?? "manual-checkpoint",
      "api"
    );
  }

  async listRevisions(inputPath: string): Promise<RevisionEntry[]> {
    const target = await this.resolvePageTarget(inputPath);
    return this.revisions.list(target.path);
  }

  async getRevision(revisionId: string): Promise<RevisionContentResult> {
    return this.revisions.get(revisionId);
  }

  async restoreRevision(request: RestoreRevisionRequest): Promise<RevisionEntry> {
    const selected = await this.revisions.get(request.revisionId);
    const currentObjectPath = await this.revisions.currentPathForObject(selected.revision.objectId);
    const targetInput = request.targetPath ?? currentObjectPath ?? selected.revision.contentPath;
    const target = request.targetPath
      ? await this.resolvePageTarget(request.targetPath).catch(() => ({
          path: normalizeWorkspacePath(request.targetPath!),
          kind: "page" as const
        }))
      : { path: normalizeWorkspacePath(targetInput), kind: "page" as const };
    const absolutePath = this.resolveAbsolutePath(target.path);
    const currentContent = await fs.readFile(absolutePath, "utf8").catch((error: unknown) => {
      if (isNodeError(error) && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });

    if (currentContent !== null) {
      await this.revisions.checkpoint(
        target.path,
        currentContent,
        "before-restore",
        "runtime"
      );
    }

    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, selected.markdown, "utf8");
    this.workspaceWatcher?.recordInternalPageWrite(target.path, hashText(selected.markdown));
    await this.workspaceIndex.indexPath(target.path);
    const restored = await this.revisions.checkpoint(
      target.path,
      selected.markdown,
      "restore",
      "runtime",
      selected.revision.revisionId
    );
    const event: RumiEvent = {
      name: "page.changed",
      path: target.path,
      version: restored.contentHash,
      contentHash: restored.contentHash,
      changedBy: "revision.restore",
      affects: ["frontmatter", "body"]
    };
    this.events.publish(event);
    return restored;
  }

  private async readDirectoryTree(relPath: string): Promise<WorkspaceNode> {
    const absolutePath = this.resolveAbsolutePath(relPath);
    const entries = await fs.readdir(absolutePath, { withFileTypes: true });
    const normalized = normalizeWorkspacePath(relPath);
    const directoryName = normalized === "" ? this.name : path.posix.basename(normalized);
    const dbCompanion = normalized === "" ? null : databaseConfigPathForDirectory(normalized);
    const rootIndexCandidates = normalized === "" ? rootIndexPaths(this.name) : [];
    const entryNames = new Set(entries.map((entry) => entry.name));
    const indexCompanion = normalized === ""
      ? rootIndexCandidates.find((candidate) => entryNames.has(candidate)) ?? null
      : folderIndexPathForDirectory(normalized);
    const hasDbCompanion = dbCompanion ? entryNames.has(path.posix.basename(dbCompanion)) : false;
    const hasIndexCompanion = indexCompanion ? entryNames.has(path.posix.basename(indexCompanion)) : false;
    const kind: WorkspaceNodeKind =
      normalized === "" ? "workspace" : hasDbCompanion ? "database" : "folder";
    const children: WorkspaceNode[] = [];

    for (const entry of entries.sort(compareDirectoryEntries)) {
      const childPath = normalized === "" ? entry.name : path.posix.join(normalized, entry.name);

      if (isHiddenFromTree(childPath)) {
        continue;
      }

      if (
        childPath === dbCompanion ||
        childPath === indexCompanion ||
        rootIndexCandidates.includes(childPath)
      ) {
        continue;
      }

      if (entry.isDirectory()) {
        children.push(await this.readDirectoryTree(childPath));
        continue;
      }

      if (entry.isFile()) {
        children.push({
          path: childPath,
          name: entry.name,
          kind: nodeKindForFile(childPath)
        });
      }
    }

    const node: WorkspaceNode = {
      path: normalized,
      name: directoryName,
      kind,
      children
    };

    if (hasDbCompanion && dbCompanion) {
      node.companionPath = dbCompanion;
    } else if (hasIndexCompanion && indexCompanion) {
      node.companionPath = indexCompanion;
    }

    return node;
  }

  // Tree icons come from the persisted index. A workspace that was never
  // indexed serves its tree immediately; the build announces the icons it
  // finds through onIconsChanged. A failed build is retried on next load.
  private buildIconIndexInBackground(): void {
    if (this.workspaceIndex.isBuilt() || this.iconIndexBuild) return;

    const task: Promise<void> = this.workspaceIndex.ensureBuilt()
      .then(() => undefined, (error: unknown) => {
        console.error("Rumi could not build the workspace index:", error);
      })
      .finally(() => {
        this.iconIndexBuild = null;
        this.backgroundTasks.delete(task);
      });
    this.iconIndexBuild = task;
    this.backgroundTasks.add(task);
  }

  private attachIcons(node: WorkspaceNode): void {
    const icon = this.workspaceIndex.iconFor(node.companionPath ?? node.path);
    if (icon) node.icon = icon;
    for (const child of node.children ?? []) this.attachIcons(child);
  }

  private async iconDocumentPath(inputPath: string): Promise<string> {
    const relPath = normalizeWorkspacePath(inputPath);
    const stat = await fs.stat(this.resolveAbsolutePath(relPath));

    if (!stat.isDirectory()) {
      const kind = classifyFilePath(relPath);
      if (kind !== "page" && kind !== "folder-index" && kind !== "database-config") {
        throw new Error(`Only pages, folders, and databases can have icons: ${relPath}`);
      }
      return relPath;
    }

    if (relPath === "") {
      for (const candidate of rootIndexPaths(this.name)) {
        if (await fileExists(this.resolveAbsolutePath(candidate))) return candidate;
      }
      return "index.md";
    }

    const databaseConfigPath = databaseConfigPathForDirectory(relPath);
    return await fileExists(this.resolveAbsolutePath(databaseConfigPath))
      ? databaseConfigPath
      : folderIndexPathForDirectory(relPath);
  }

  private async ensureRootIndexPage(): Promise<void> {
    for (const candidate of rootIndexPaths(this.name)) {
      if (await fileExists(this.resolveAbsolutePath(candidate))) return;
    }

    const rootIndexPath = "index.md";
    const absolutePath = this.resolveAbsolutePath(rootIndexPath);
    try {
      await fs.writeFile(absolutePath, "", { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") return;
      throw error;
    }
    this.workspaceWatcher?.recordInternalPageWrite(rootIndexPath, hashText(""));

    await this.revisions.checkpoint(rootIndexPath, "", "baseline", "runtime");
    await this.workspaceIndex.indexPath(rootIndexPath);
  }

  private async resolvePageTarget(inputPath: string): Promise<{ path: string; kind: PageDocumentKind }> {
    const relPath = normalizeWorkspacePath(inputPath);
    const absolutePath = this.resolveAbsolutePath(relPath);
    const stat = await fs.stat(absolutePath);
    const rootIndexCandidates = rootIndexPaths(this.name);
    let rootIndexPath: string | null = null;

    for (const candidate of rootIndexCandidates) {
      if (await fileExists(this.resolveAbsolutePath(candidate))) {
        rootIndexPath = candidate;
        break;
      }
    }

    if (stat.isDirectory()) {
      if (relPath === "") {
        if (rootIndexPath) {
          return { path: rootIndexPath, kind: "folder" };
        }

        throw new Error("Workspace root has no Rumi index page");
      }

      const dbConfig = databaseConfigPathForDirectory(relPath);
      const indexPath = folderIndexPathForDirectory(relPath);

      if (await fileExists(this.resolveAbsolutePath(dbConfig))) {
        return { path: dbConfig, kind: "database" };
      }

      if (await fileExists(this.resolveAbsolutePath(indexPath))) {
        return { path: indexPath, kind: "folder" };
      }

      throw new Error(`Directory has no Rumi page companion: ${relPath}`);
    }

    if (rootIndexCandidates.includes(relPath)) {
      return { path: relPath, kind: "folder" };
    }

    const fileKind = classifyFilePath(relPath);

    if (fileKind === "database-config") {
      return { path: relPath, kind: "database" };
    }

    if (fileKind === "folder-index") {
      return { path: relPath, kind: "folder" };
    }

    if (fileKind === "page") {
      return { path: relPath, kind: "page" };
    }

    throw new Error(`Path is not an editable Markdown page: ${relPath}`);
  }

  private resolveAbsolutePath(relPath: string): string {
    const normalized = normalizeWorkspacePath(relPath);
    const resolved = path.resolve(this.rootPath, normalized);
    const rootWithSeparator = this.rootPath.endsWith(path.sep) ? this.rootPath : `${this.rootPath}${path.sep}`;

    if (resolved !== this.rootPath && !resolved.startsWith(rootWithSeparator)) {
      throw new Error(`Workspace path escapes root: ${relPath}`);
    }

    return resolved;
  }

  private publishResultEvents(result: WorkspaceMutationResult): void {
    for (const event of result.events) {
      this.events.publish(event);
    }
  }

  private async databaseContextForPage(pagePath: string): Promise<PageDatabaseContext | null> {
    const databasePath = path.posix.dirname(pagePath);

    if (databasePath === "." || databasePath === "") {
      return null;
    }

    const configPath = databaseConfigPathForDirectory(databasePath);

    if (!(await fileExists(this.resolveAbsolutePath(configPath)))) {
      return null;
    }

    const config = await loadDatabaseConfig(this.rootPath, databasePath);
    return {
      databasePath: config.databasePath,
      schema: config.schema,
      schemaVersion: config.version
    };
  }

  private async readDirectContainerPages(containerPath: string): Promise<Array<{
    path: string;
    content: string;
    frontmatter: FrontmatterRecord;
    markdownBody: string;
  }>> {
    const entries = await fs.readdir(this.resolveAbsolutePath(containerPath), {
      withFileTypes: true
    });
    const pagePaths = entries
      .filter((entry) => entry.isFile())
      .map((entry) => normalizeWorkspacePath(path.posix.join(containerPath, entry.name)))
      .filter((entryPath) => classifyFilePath(entryPath) === "page")
      .sort((left, right) => left.localeCompare(right));

    return Promise.all(
      pagePaths.map(async (pagePath) => {
        const content = await fs.readFile(this.resolveAbsolutePath(pagePath), "utf8");
        const parsed = parseMarkdownFile(content);
        return {
          path: pagePath,
          content,
          frontmatter: parsed.frontmatter,
          markdownBody: parsed.body
        };
      })
    );
  }

  private async checkpointNodeBeforeDelete(
    relPath: string,
    absolutePath: string,
    stat: import("node:fs").Stats
  ): Promise<void> {
    if (stat.isFile()) {
      const kind = classifyFilePath(relPath);

      if (kind === "page" || kind === "folder-index" || kind === "database-config") {
        const content = await fs.readFile(absolutePath, "utf8");
        await this.revisions.checkpoint(relPath, content, "before-delete", "runtime");
      }

      return;
    }

    const entries = await fs.readdir(absolutePath, { withFileTypes: true });

    for (const entry of entries) {
      const childPath = normalizeWorkspacePath(path.posix.join(relPath, entry.name));
      const childAbsolutePath = path.join(absolutePath, entry.name);
      await this.checkpointNodeBeforeDelete(childPath, childAbsolutePath, await fs.stat(childAbsolutePath));
    }
  }

  private scheduleReferenceRepair(previousPath: string, nextPath: string): void {
    let trackedTask: Promise<void>;
    trackedTask = this.repairReferencesAfterMove(previousPath, nextPath)
      .catch((error: unknown) => {
        console.error(
          `Rumi could not finish reference repair after moving ${previousPath} to ${nextPath}:`,
          error
        );
      })
      .finally(() => {
        this.backgroundTasks.delete(trackedTask);
      });
    this.backgroundTasks.add(trackedTask);
  }

  private async repairReferencesAfterMove(previousPath: string, nextPath: string): Promise<void> {
    // A second pass catches a file that was itself moved while the first scan was running.
    for (let pass = 0; pass < 2; pass += 1) {
      const repairs = await planWorkspaceReferenceRepairs(this.rootPath, previousPath, nextPath);

      for (const planned of repairs) {
        const absolutePath = this.resolveAbsolutePath(planned.path);
        const currentMarkdown = await fs.readFile(absolutePath, "utf8").catch((error: unknown) => {
          if (isNodeError(error) && error.code === "ENOENT") return null;
          throw error;
        });
        if (currentMarkdown === null) continue;

        const rewritten = currentMarkdown === planned.previousMarkdown
          ? { markdown: planned.markdown, referenceCount: planned.referenceCount }
          : rewriteMarkdownReferences(currentMarkdown, previousPath, nextPath, planned.path);
        if (rewritten.referenceCount === 0 || rewritten.markdown === currentMarkdown) continue;

        await this.revisions.checkpoint(
          planned.path,
          currentMarkdown,
          "before-reference-repair",
          "runtime"
        );
        await fs.writeFile(absolutePath, rewritten.markdown, "utf8");
        await this.workspaceIndex.indexPath(planned.path);
        this.revisions.noteActivity(planned.path, rewritten.markdown, "runtime");

        const contentHash = hashText(rewritten.markdown);
        this.workspaceWatcher?.recordInternalPageWrite(planned.path, contentHash);
        this.events.publish({
          name: "page.changed",
          path: planned.path,
          referenceRepair: { previousPath, nextPath },
          version: contentHash,
          contentHash,
          changedBy: "reference-repair",
          affects: ["body", "frontmatter", "links", "search"]
        });
      }
    }
  }

  private async getWorkspaceWatcher(): Promise<WorkspaceWatcher> {
    if (!this.workspaceWatcher) {
      this.workspaceWatcher = await WorkspaceWatcher.create({
        rootPath: this.rootPath,
        onEvents: async (events) => {
          await this.syncIndexForEvents(events);
          for (const event of events) {
            if (
              (event.name === "page.moved" || event.name === "asset.changed") &&
              event.previousPath &&
              event.path
            ) {
              await this.presentation.moveWorkspacePath(event.previousPath, event.path);
            }
            this.events.publish(event);
            if (
              event.name === "asset.changed" &&
              event.previousPath &&
              event.path
            ) {
              this.scheduleReferenceRepair(event.previousPath, event.path);
            }
          }
        }
      });
    }

    return this.workspaceWatcher;
  }

  private async syncIndexForEvents(events: RumiEvent[]): Promise<void> {
    for (const event of events) {
      if (event.name === "page.changed" && event.path) {
        await this.workspaceIndex.indexPath(event.path);
      } else if (event.name === "page.deleted" && event.path) {
        await this.workspaceIndex.removePath(event.path);
      } else if (event.name === "page.moved" && event.path && event.previousPath) {
        await this.workspaceIndex.movePath(event.previousPath, event.path);
      }
    }
  }
}

function sanitizeAssetFileName(fileName: string): string {
  const base = path.posix.basename(fileName.replace(/\\/gu, "/"));
  const cleaned = base
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 180);
  if (!cleaned || cleaned.startsWith(".")) throw new Error("Asset file name is invalid");
  return cleaned;
}

export async function createTempWorkspace(prefix = "rumi-runtime-"): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function workspaceSettingsResult(settings: WorkspaceSettings): WorkspaceSettingsResult {
  return {
    settings,
    constraints: {
      uploads: {
        defaultMaxFileSizeMb: DEFAULT_ASSET_FILE_SIZE_MB,
        supportedFileTypes: Object.keys(SUPPORTED_ASSET_CONTENT_TYPES)
      }
    }
  };
}

function nodeKindForFile(relPath: string): WorkspaceNodeKind {
  const fileKind = classifyFilePath(relPath);

  if (fileKind === "asset") {
    return "asset";
  }

  if (fileKind === "page" || fileKind === "folder-index" || fileKind === "database-config") {
    return "page";
  }

  return "file";
}

function compareDirectoryEntries(a: import("node:fs").Dirent, b: import("node:fs").Dirent): number {
  if (a.isDirectory() && !b.isDirectory()) {
    return -1;
  }

  if (!a.isDirectory() && b.isDirectory()) {
    return 1;
  }

  return a.name.localeCompare(b.name);
}

async function fileExists(filePath: string): Promise<boolean> {
  return fs
    .stat(filePath)
    .then((stat) => stat.isFile())
    .catch(() => false);
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashJson(value: unknown): string {
  return hashText(JSON.stringify(sortJson(value)));
}

function ensureMarkdownName(name: string): string {
  return name.toLowerCase().endsWith(".md") ? name : `${name}.md`;
}

async function ensureParentDirectory(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

async function availableWorkspacePath(
  desiredPath: string,
  isDirectory: boolean,
  resolveAbsolutePath: (relPath: string) => string
): Promise<string> {
  const normalized = normalizeWorkspacePath(desiredPath);
  if (!(await pathExists(resolveAbsolutePath(normalized)))) return normalized;

  const directory = path.posix.dirname(normalized);
  const basename = path.posix.basename(normalized);
  const extension = isDirectory ? "" : path.posix.extname(basename);
  const stem = extension ? basename.slice(0, -extension.length) : basename;
  let index = 1;

  while (true) {
    const candidateName = `${stem} (${index})${extension}`;
    const candidate = directory === "." ? candidateName : path.posix.join(directory, candidateName);
    if (!(await pathExists(resolveAbsolutePath(candidate)))) return candidate;
    index += 1;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  return fs
    .stat(filePath)
    .then(() => true)
    .catch((error: unknown) => {
      if (isNodeError(error) && error.code === "ENOENT") return false;
      throw error;
    });
}

async function* toAsyncByteSource(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}

async function writeAll(
  file: Awaited<ReturnType<typeof fs.open>>,
  data: Uint8Array
): Promise<void> {
  let offset = 0;
  while (offset < data.byteLength) {
    const { bytesWritten } = await file.write(data, offset, data.byteLength - offset);
    if (bytesWritten === 0) throw new Error("Asset upload could not be written");
    offset += bytesWritten;
  }
}

function rootIndexPaths(workspaceName: string): string[] {
  return [`${workspaceName}.index.md`, "index.md"];
}

async function failIfExists(filePath: string): Promise<void> {
  const exists = await pathExists(filePath);

  if (exists) {
    const error = new Error(`Path already exists: ${filePath}`) as Error & { statusCode: number };
    error.statusCode = 409;
    throw error;
  }
}

async function renameDirectoryCompanionAfterDirectoryRename(
  newDirPath: string,
  oldDirName: string,
  resolveAbsolutePath: (relPath: string) => string
): Promise<void> {
  const newDirName = path.posix.basename(newDirPath);
  const companionPairs: Array<[string, string]> = [
    [`${oldDirName}.index.md`, `${newDirName}.index.md`],
    [`${oldDirName}.db.md`, `${newDirName}.db.md`]
  ];

  for (const [oldName, newName] of companionPairs) {
    const oldCompanionPath = path.posix.join(newDirPath, oldName);
    const newCompanionPath = path.posix.join(newDirPath, newName);
    const absoluteOld = resolveAbsolutePath(oldCompanionPath);

    if (await fileExists(absoluteOld)) {
      await failIfExists(resolveAbsolutePath(newCompanionPath));
      await fs.rename(absoluteOld, resolveAbsolutePath(newCompanionPath));
    }
  }
}

function mutationResult(
  name: "page.changed" | "page.moved" | "page.deleted" | "folder.childrenChanged",
  relPath: string,
  affects: string[],
  previousPath?: string
): WorkspaceMutationResult {
  return {
    status: "ok",
    path: relPath,
    ...(previousPath ? { previousPath } : {}),
    events: [
      {
        name,
        path: relPath,
        ...(previousPath ? { previousPath } : {}),
        affects
      }
    ]
  };
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, sortJson(item)])
    );
  }

  return value;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function randomDatabasePropertyOptionColor(): (typeof DATABASE_PROPERTY_OPTION_COLORS)[number] {
  const index = Math.floor(Math.random() * DATABASE_PROPERTY_OPTION_COLORS.length);
  return DATABASE_PROPERTY_OPTION_COLORS[index] ?? "neutral";
}

function updateDatabaseOptionReference(
  value: unknown,
  option: string,
  replacement: string | undefined
): unknown {
  if (typeof value === "string") {
    return value === option ? replacement : value;
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      item === option ? (replacement === undefined ? [] : [replacement]) : [item]
    );
  }

  return value;
}

function isDatabasePropertyType(value: unknown): value is DatabasePropertyType {
  return (
    value === "text" ||
    value === "number" ||
    value === "date" ||
    value === "checkbox" ||
    value === "select" ||
    value === "multi-select"
  );
}

function requiredDatabaseSchemaBaseVersion(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new DatabaseRequestError("Database schema base version is required");
  }
  return value;
}

function availableDatabaseViewName(views: readonly DatabaseView[], requested: string): string {
  const names = new Set(views.map((view) => view.name.toLocaleLowerCase()));
  if (!names.has(requested.toLocaleLowerCase())) return requested;
  let suffix = 2;
  while (names.has(`${requested} (${suffix})`.toLocaleLowerCase())) suffix += 1;
  return `${requested} (${suffix})`;
}

function validateDatabaseFilters(
  filters: unknown,
  properties: Record<string, DatabasePropertyDefinition>
): asserts filters is DatabaseFilterItem[] {
  if (!Array.isArray(filters)) {
    throw new DatabaseRequestError("Database filters must be a filter list");
  }

  for (const filter of filters) {
    if (!isRecordValue(filter)) {
      throw new DatabaseRequestError("Database filter is invalid");
    }
    if (Object.prototype.hasOwnProperty.call(filter, "filters")) {
      validateDatabaseFilterMode(filter.filterMode);
      validateDatabaseFilters(filter.filters, properties);
      continue;
    }

    if (typeof filter.property !== "string" || typeof filter.operator !== "string") {
      throw new DatabaseRequestError("Database filter rule is invalid");
    }
    const definition = databasePropertyDefinition(filter.property, properties);
    if (!definition) {
      throw new DatabaseRequestError(`Database property does not exist: ${filter.property}`);
    }

    const commonEmpty = ["is-empty", "is-not-empty"];
    const operators: Record<DatabasePropertyType, string[]> = {
      text: ["contains", "not-contains", "equals", "not-equals", ...commonEmpty],
      number: ["equals", "not-equals", "greater-than", "less-than", ...commonEmpty],
      date: ["equals", "not-equals", "greater-than", "less-than", ...commonEmpty],
      checkbox: ["equals", "not-equals"],
      select: ["contains", "not-contains", "equals", "not-equals", ...commonEmpty],
      "multi-select": ["contains", "not-contains", "equals", "not-equals", ...commonEmpty]
    };
    if (!operators[definition.type].includes(filter.operator)) {
      throw new DatabaseRequestError(
        `Unsupported ${definition.type} filter operator: ${filter.operator}`
      );
    }
    if (commonEmpty.includes(filter.operator)) continue;
    if (filter.value === undefined) {
      throw new DatabaseRequestError(`Database filter value is required: ${filter.property}`);
    }

    if (
      definition.type === "text" &&
      (typeof filter.value !== "string" || filter.value.length === 0)
    ) {
      throw new DatabaseRequestError(`Database text filter requires a value: ${filter.property}`);
    }
    if (
      definition.type === "number" &&
      (typeof filter.value !== "number" || !Number.isFinite(filter.value))
    ) {
      throw new DatabaseRequestError(
        `Database number filter requires a numeric value: ${filter.property}`
      );
    }
    if (
      definition.type === "date" &&
      (typeof filter.value !== "string" || !isIsoDate(filter.value))
    ) {
      throw new DatabaseRequestError(
        `Database date filter requires YYYY-MM-DD: ${filter.property}`
      );
    }
    if (definition.type === "checkbox" && typeof filter.value !== "boolean") {
      throw new DatabaseRequestError(
        `Database checkbox filter requires true or false: ${filter.property}`
      );
    }
    if (definition.type === "select" || definition.type === "multi-select") {
      const equality = filter.operator === "equals" || filter.operator === "not-equals";
      if (definition.type === "select" && typeof filter.value !== "string") {
        throw new DatabaseRequestError(
          `Database select filter requires one option: ${filter.property}`
        );
      }
      if (
        definition.type === "multi-select" &&
        ((equality && !Array.isArray(filter.value)) ||
          (!equality && typeof filter.value !== "string"))
      ) {
        throw new DatabaseRequestError(
          equality
            ? `Database multi-select equality requires an option list: ${filter.property}`
            : `Database multi-select membership requires one option: ${filter.property}`
        );
      }
      const values = Array.isArray(filter.value) ? filter.value : [filter.value];
      const optionNames = new Set(
        (definition.options ?? []).map((option) => option.name.toLocaleLowerCase())
      );
      if (
        values.length === 0 ||
        values.some(
          (value: unknown) => (
            typeof value !== "string" || !optionNames.has(value.toLocaleLowerCase())
          )
        )
      ) {
        throw new DatabaseRequestError(
          `Database filter must use an option from ${filter.property}`
        );
      }
    }
  }
}

function validateDatabaseFilterMode(value: unknown): void {
  if (value !== undefined && value !== "and" && value !== "or") {
    throw new DatabaseRequestError('Database filter mode must be "and" or "or"');
  }
}

function validateDatabaseQueryFilters(
  filters: unknown
): asserts filters is DatabaseFilterItem[] {
  if (!Array.isArray(filters)) {
    throw new DatabaseRequestError("Database filters must be a filter list");
  }
  const operators = new Set([
    "equals",
    "not-equals",
    "contains",
    "not-contains",
    "is-empty",
    "is-not-empty",
    "greater-than",
    "less-than"
  ]);
  for (const filter of filters) {
    if (!isRecordValue(filter)) {
      throw new DatabaseRequestError("Database filter is invalid");
    }
    if (Object.prototype.hasOwnProperty.call(filter, "filters")) {
      validateDatabaseFilterMode(filter.filterMode);
      validateDatabaseQueryFilters(filter.filters);
      continue;
    }
    if (
      typeof filter.property !== "string"
      || typeof filter.operator !== "string"
      || !operators.has(filter.operator)
    ) {
      throw new DatabaseRequestError("Database filter rule is invalid");
    }
  }
}

function validateDatabaseSorts(
  sorts: unknown,
  properties: Record<string, DatabasePropertyDefinition>,
  allowUnknownProperties = false
): asserts sorts is DatabaseSort[] {
  if (!Array.isArray(sorts)) {
    throw new DatabaseRequestError("Database sorts must be a sort list");
  }
  for (const sort of sorts) {
    if (
      !isRecordValue(sort)
      || typeof sort.property !== "string"
      || (sort.direction !== "asc" && sort.direction !== "desc")
    ) {
      throw new DatabaseRequestError("Database sort is invalid");
    }
    if (
      !allowUnknownProperties
      && !databasePropertyDefinition(sort.property, properties)
    ) {
      throw new DatabaseRequestError(`Database property does not exist: ${sort.property}`);
    }
  }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function databaseFilterRuleIsValid(
  filter: DatabaseFilterItem,
  properties: Record<string, DatabasePropertyDefinition>
): boolean {
  if (isDatabaseFilterGroup(filter)) return false;
  try {
    validateDatabaseFilters([filter], properties);
    return true;
  } catch (error) {
    if (error instanceof DatabaseRequestError) return false;
    throw error;
  }
}

function databasePropertyDefinitionForType(
  type: DatabasePropertyType,
  current: DatabasePropertyDefinition,
  values: unknown[]
): DatabasePropertyDefinition {
  if (type !== "select" && type !== "multi-select") {
    return { type };
  }

  const existingOptions = current.type === "select" || current.type === "multi-select"
    ? [...(current.options ?? [])]
    : [];
  const optionNames = new Set(existingOptions.map((option) => option.name.toLowerCase()));
  const valueNames = values.flatMap((value) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && Boolean(item))
      : typeof value === "string" && value
        ? [value]
        : []
  );

  for (const name of valueNames) {
    if (optionNames.has(name.toLowerCase())) continue;
    existingOptions.push({ name, color: randomDatabasePropertyOptionColor() });
    optionNames.add(name.toLowerCase());
  }

  return { type, options: existingOptions };
}

function convertDatabasePropertyValue(value: unknown, type: DatabasePropertyType): unknown {
  if (value === undefined || value === null || value === "") return undefined;

  switch (type) {
    case "text":
      return typeof value === "string"
        ? value
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
    case "number": {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      const number = typeof value === "string" ? Number(value) : Number.NaN;
      return Number.isFinite(number) ? number : undefined;
    }
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : undefined;
    case "checkbox":
      if (typeof value === "boolean") return value;
      if (typeof value === "string") {
        return ["true", "yes", "1"].includes(value.trim().toLowerCase());
      }
      return Boolean(value);
    case "select":
      if (Array.isArray(value)) {
        return value.find((item): item is string => typeof item === "string" && Boolean(item));
      }
      return typeof value === "string" ? value : String(value);
    case "multi-select":
      return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && Boolean(item))
        : [typeof value === "string" ? value : String(value)];
  }
}

function inferMergedDatabaseProperties(
  frontmatters: FrontmatterRecord[]
): Record<string, DatabasePropertyDefinition> {
  const propertyNames = [...new Set(frontmatters.flatMap((frontmatter) => Object.keys(frontmatter)))]
    .sort((left, right) => left.localeCompare(right));

  return Object.fromEntries(
    propertyNames.map((property) => {
      const values = frontmatters
        .map((frontmatter) => frontmatter[property])
        .filter((value) => value !== undefined && value !== null && value !== "");
      return [property, inferDatabasePropertyDefinition(values)];
    })
  );
}

function inferDatabasePropertyDefinition(values: unknown[]): DatabasePropertyDefinition {
  if (values.length === 0) return { type: "text" };
  if (values.every((value) => typeof value === "boolean")) return { type: "checkbox" };
  if (values.every((value) => typeof value === "number" && Number.isFinite(value))) {
    return { type: "number" };
  }
  if (
    values.every(
      (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    )
  ) {
    return { type: "date" };
  }
  if (
    values.every(
      (value) => Array.isArray(value) && value.every((item) => typeof item === "string")
    )
  ) {
    const optionNames = [...new Set(values.flatMap((value) => value as string[]).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right));
    return {
      type: "multi-select",
      options: optionNames.map((name) => ({ name }))
    };
  }
  return { type: "text" };
}

function normalizeConvertedDatabaseValue(value: unknown, type: DatabasePropertyType): unknown {
  const converted = convertDatabasePropertyValue(value, type);
  if (converted !== undefined) return converted;
  if (type === "checkbox") return false;
  if (type === "multi-select") return [];
  return null;
}

function saveSource(reason: SavePageRequest["reason"]): "editor" | "api" | "cli" | "runtime" {
  if (reason === "editor-autosave" || reason === "property-edit" || reason === "manual-save") {
    return "editor";
  }

  return reason === "cli" ? "cli" : reason === "api" ? "api" : "runtime";
}

/** Adds Markdown below the existing body; every existing byte before it stays. */
function appendMarkdown(content: string, markdown: string): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const added = `${markdown.replace(/\n/gu, eol)}${content === "" || content.endsWith("\n") ? eol : ""}`;
  if (content.trim() === "") return withoutFrontmatterOpening(added);
  if (parseMarkdownFile(content).body.trim() === "") return `${content.trimEnd()}${eol}${added}`;
  return `${content.replace(/(?:\r?\n)+$/u, "")}${eol}${eol}${added}`;
}

// A page that starts with a divider would read as frontmatter.
function withoutFrontmatterOpening(markdown: string): string {
  return /^---\r?\n/u.test(markdown) ? `\n${markdown}` : markdown;
}
