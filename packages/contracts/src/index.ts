export type FrontmatterRecord = Record<string, unknown>;

export type WorkspaceNodeKind =
  | "workspace"
  | "folder"
  | "database"
  | "page"
  | "asset"
  | "file";

export interface WorkspaceNode {
  path: string;
  name: string;
  kind: WorkspaceNodeKind;
  children?: WorkspaceNode[];
  companionPath?: string;
  /** Raw frontmatter `icon` of the node's page or companion; see WORKSPACE_ICON_KEY. */
  icon?: string;
}

/**
 * Reserved frontmatter key holding an item's icon: one emoji, `ph:<name>` or
 * `ph:<name>:<color>` for a Phosphor icon, or a workspace asset path such as
 * `.assets/logo.png`.
 */
export const WORKSPACE_ICON_KEY = "icon";
export const MAX_WORKSPACE_ICON_LENGTH = 512;

/** When a Markdown file was created and last changed, as ISO timestamps. */
export interface FileTimes {
  createdAt: string;
  changedAt: string;
}

/**
 * Properties every page and database item has without storing them. They come
 * from the file and its history, and can be shown, sorted, and filtered by, but
 * not edited.
 */
export const FILE_TIME_PROPERTIES = ["file.created", "file.changed"] as const;
export type FileTimeProperty = (typeof FILE_TIME_PROPERTIES)[number];

export function isFileTimeProperty(name: string): name is FileTimeProperty {
  return (FILE_TIME_PROPERTIES as readonly string[]).includes(name);
}

export function fileTimeValue(times: Partial<FileTimes>, property: FileTimeProperty): string | undefined {
  return property === "file.created" ? times.createdAt : times.changedAt;
}

/** The logical `title`, file times, and the database's own properties. */
export function databasePropertyDefinition(
  property: string,
  properties: Readonly<Record<string, DatabasePropertyDefinition>>
): DatabasePropertyDefinition | undefined {
  if (property === "title") return { type: "text" };
  if (isFileTimeProperty(property)) return { type: "date" };
  return Object.prototype.hasOwnProperty.call(properties, property) ? properties[property] : undefined;
}

/** Names, in any letter case, that never are an ordinary or database property. */
export function isReservedPropertyName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return normalized === WORKSPACE_ICON_KEY || isFileTimeProperty(normalized);
}

export function reservedPropertyNameMessage(name: string): string {
  return isFileTimeProperty(name.trim().toLowerCase())
    ? `“${name.trim()}” is reserved for the file's own times.`
    : `“${WORKSPACE_ICON_KEY}” is reserved for the item icon.`;
}

export interface SetWorkspaceItemIconRequest {
  /** Workspace node path: a page, folder, database, or "" for the workspace. */
  path: string;
  /** New icon value, or null to remove it. */
  icon: string | null;
}

export interface CreatePageRequest {
  parentPath: string;
  name: string;
  markdownBody?: string;
  frontmatter?: FrontmatterRecord;
}

export interface CreateFolderRequest {
  parentPath: string;
  name: string;
  markdownBody?: string;
}

export type DatabasePropertyType =
  | "text"
  | "number"
  | "date"
  | "checkbox"
  | "select"
  | "multi-select";

export const DATABASE_PROPERTY_OPTION_COLORS = [
  "neutral",
  "blue",
  "orange",
  "rose",
  "yellow",
  "teal",
  "violet",
  "lime",
  "cyan",
  "fuchsia"
] as const;

export type DatabasePropertyOptionColor = (typeof DATABASE_PROPERTY_OPTION_COLORS)[number];

export interface DatabasePropertyOption {
  name: string;
  color?: string;
}

export interface DatabasePropertyDefinition {
  type: DatabasePropertyType;
  options?: DatabasePropertyOption[];
}

export interface DatabaseFilterRule {
  property: string;
  operator:
    | "equals"
    | "not-equals"
    | "contains"
    | "not-contains"
    | "is-empty"
    | "is-not-empty"
    | "greater-than"
    | "less-than";
  value?: unknown;
}

export interface DatabaseFilterGroup {
  filters: DatabaseFilterItem[];
  filterMode?: "and" | "or";
}

export type DatabaseFilterItem = DatabaseFilterRule | DatabaseFilterGroup;
export type DatabaseFilter = DatabaseFilterRule;

export interface DatabaseSort {
  property: string;
  direction: "asc" | "desc";
}

export interface DatabaseTableView {
  id: string;
  name: string;
  type: "table";
  columns: string[];
  filters?: DatabaseFilterItem[];
  filterMode?: "and" | "or";
  sorts?: DatabaseSort[];
}

export type DatabaseView = DatabaseTableView;

export interface DatabaseRecordPageConfig {
  hiddenProperties: string[];
}

export interface DatabaseSchema {
  type: "database";
  properties: Record<string, DatabasePropertyDefinition>;
  unsupportedProperties: string[];
  unsupportedViews: unknown[];
  recordPage: DatabaseRecordPageConfig;
  views: DatabaseView[];
}

export interface DatabaseRecord extends FileTimes {
  path: string;
  title: string;
  frontmatter: FrontmatterRecord;
  version: string;
}

export interface CreateDatabaseRequest {
  parentPath: string;
  name: string;
  markdownBody?: string;
}

export interface ConvertContainerRequest {
  path: string;
  targetKind: "folder" | "database";
}

export interface CreateDatabaseRecordRequest {
  databasePath: string;
  name?: string;
  frontmatter?: FrontmatterRecord;
  markdownBody?: string;
  /** The document `markdownBody` moves from; its relative links are rebased. */
  sourcePath?: string;
}

export interface QueryDatabaseRequest {
  databasePath: string;
  viewId?: string;
  filters?: DatabaseFilterItem[];
  filterMode?: "and" | "or";
  sorts?: DatabaseSort[];
  /** IANA time zone in which file times fall on a day. Defaults to the server's. */
  timeZone?: string;
}

export interface QueryDatabaseResult {
  databasePath: string;
  configPath: string;
  schema: DatabaseSchema;
  schemaVersion: string;
  records: DatabaseRecord[];
}

export interface UpdateDatabaseRecordPropertyRequest {
  databasePath: string;
  recordPath: string;
  property: string;
  value?: unknown;
  baseVersion?: string;
}

export interface UpdateDatabaseSchemaRequest {
  databasePath: string;
  properties: Record<string, DatabasePropertyDefinition>;
  views: DatabaseView[];
  recordPage?: DatabaseRecordPageConfig;
  baseVersion?: string;
}

export interface CreateDatabasePropertyRequest {
  databasePath: string;
  property: string;
  type: DatabasePropertyType;
  viewId?: string;
  baseVersion: string;
}

export interface CreateDatabaseViewRequest {
  databasePath: string;
  name: string;
  type: "table";
  sourceViewId?: string;
  baseVersion: string;
}

export interface UpdateDatabaseViewRequest {
  databasePath: string;
  viewId: string;
  name: string;
  columns: string[];
  filters?: DatabaseFilterItem[];
  filterMode?: "and" | "or";
  sorts?: DatabaseSort[];
  baseVersion: string;
}

export interface DeleteDatabaseViewRequest {
  databasePath: string;
  viewId: string;
  baseVersion: string;
}

export interface SetDatabaseRecordPagePropertyVisibilityRequest {
  databasePath: string;
  property: string;
  visible: boolean;
  baseVersion: string;
}

export interface CreateDatabasePropertyOptionRequest {
  databasePath: string;
  property: string;
  option: string;
  color?: DatabasePropertyOptionColor;
  baseVersion?: string;
}

interface UpdateDatabasePropertyOptionBaseRequest {
  databasePath: string;
  property: string;
  option: string;
  baseVersion?: string;
}

export type UpdateDatabasePropertyOptionRequest =
  | (UpdateDatabasePropertyOptionBaseRequest & {
      action: "rename";
      newName: string;
    })
  | (UpdateDatabasePropertyOptionBaseRequest & {
      action: "change-color";
      color: DatabasePropertyOptionColor;
    })
  | (UpdateDatabasePropertyOptionBaseRequest & {
      action: "delete";
    });

export interface RenameDatabasePropertyRequest {
  databasePath: string;
  property: string;
  newName: string;
  baseVersion?: string;
}

export interface ChangeDatabasePropertyTypeRequest {
  databasePath: string;
  property: string;
  type: DatabasePropertyType;
  baseVersion?: string;
}

export interface DeleteDatabasePropertyRequest {
  databasePath: string;
  property: string;
  baseVersion?: string;
}

export interface RenameNodeRequest {
  path: string;
  newName: string;
}

export interface MoveNodeRequest {
  path: string;
  newParentPath: string;
}

export interface DeleteNodeRequest {
  path: string;
  recursive?: boolean;
}

export type TrashItemKind = "page" | "folder" | "database" | "asset" | "file";

export interface TrashItem {
  id: string;
  name: string;
  kind: TrashItemKind;
  originalPath: string;
  deletedAt: string;
}

export interface TrashListResult {
  items: TrashItem[];
}

export interface TrashPageResult {
  item: TrashItem;
  page: PageDocument;
}

export interface RestoreTrashItemRequest {
  id: string;
}

export interface RestoreTrashItemResult {
  status: "ok";
  item: TrashItem;
  path: string;
  originalPath: string;
  restoredToOriginalPath: boolean;
  events: RumiEvent[];
}

export interface DeleteTrashItemRequest {
  id: string;
}

export interface DeleteTrashItemResult {
  status: "ok";
  item: TrashItem;
  events: RumiEvent[];
}

export interface WorkspaceMutationResult {
  status: "ok";
  path: string;
  previousPath?: string;
  events: RumiEvent[];
}

export interface DeleteNodeResult extends WorkspaceMutationResult {
  trashItem: TrashItem;
}

export interface SaveAssetResult {
  status: "saved";
  path: string;
  fileName: string;
  contentType: string;
  events: RumiEvent[];
}

export interface AssetListItem {
  path: string;
  fileName: string;
  contentType: string;
  size: number;
  modifiedAt: string;
}

export interface AssetListResult {
  items: AssetListItem[];
}

export interface OpenWorkspaceResult {
  rootPath: string;
  name: string;
}

export interface WorkspaceUploadSettings {
  maxFileSizeMb: number | null;
  allowedFileTypes: string[];
}

export type EditorToolbarMode = "floating" | "top" | "bottom" | "none";
/** @deprecated Use EditorToolbarMode. */
export type InlineToolbarMode = EditorToolbarMode;

export interface WorkspaceEditorSettings {
  highlightMisspellings: boolean;
  inlineReplacements: boolean;
  emojiSuggestions: boolean;
  inlineToolbar: EditorToolbarMode;
}

export interface WorkspaceSettings {
  uploads: WorkspaceUploadSettings;
  editor: WorkspaceEditorSettings;
}

export interface WorkspaceSettingsConstraints {
  uploads: {
    defaultMaxFileSizeMb: number;
    supportedFileTypes: string[];
  };
}

export interface WorkspaceSettingsResult {
  settings: WorkspaceSettings;
  constraints: WorkspaceSettingsConstraints;
}

export type PageDocumentKind = "page" | "folder" | "database";

export interface PageDatabaseContext {
  databasePath: string;
  schema: DatabaseSchema;
  schemaVersion: string;
}

export const MIN_IMAGE_PRESENTATION_WIDTH_PX = 96;
export const MAX_IMAGE_PRESENTATION_WIDTH_PX = 2400;

export type ImageAlignment = "left" | "center" | "full";

export interface ImagePresentation {
  widthPx?: number;
  alignment?: ImageAlignment;
}

export interface PagePresentation {
  images: Record<string, ImagePresentation>;
}

export interface PageDocument extends Partial<FileTimes> {
  path: string;
  kind: PageDocumentKind;
  frontmatter: FrontmatterRecord;
  markdownBody: string;
  contentHash: string;
  frontmatterHash: string;
  version: string;
  presentation?: PagePresentation;
  presentationVersion?: string;
  database?: PageDatabaseContext;
}

export interface UpdateImagePresentationRequest {
  path: string;
  imageSrc: string;
  widthPx?: number;
  alignment?: ImageAlignment;
  basePresentationVersion?: string;
}

export interface UpdateImagePresentationSavedResult {
  status: "saved";
  path: string;
  presentation: PagePresentation;
  presentationVersion: string;
  events: RumiEvent[];
}

export interface UpdateImagePresentationConflictResult {
  status: "conflict";
  path: string;
  presentation: PagePresentation;
  currentPresentationVersion: string;
  attemptedBasePresentationVersion?: string;
}

export type UpdateImagePresentationResult =
  | UpdateImagePresentationSavedResult
  | UpdateImagePresentationConflictResult;

export type SavePageReason =
  | "editor-autosave"
  | "manual-save"
  | "property-edit"
  | "api"
  | "cli";

export interface SavePageRequest {
  path: string;
  baseVersion?: string;
  frontmatter: FrontmatterRecord;
  markdownBody: string;
  reason: SavePageReason;
}

/** Adds Markdown to the end of a page, folder, or database page. */
export interface AppendToPageRequest {
  path: string;
  markdownBody: string;
  /** The document the Markdown moves from; its relative links are rebased. */
  sourcePath?: string;
}

export interface AppendToPageResult {
  status: "ok";
  /** The Markdown file that was written. */
  path: string;
  version: string;
  events: RumiEvent[];
}

export const RUMI_EVENT_NAMES = [
  "workspace.treeChanged",
  "trash.changed",
  "page.changed",
  "page.moved",
  "page.deleted",
  "folder.childrenChanged",
  "database.schemaChanged",
  "database.recordsChanged",
  "asset.changed",
  "index.rebuilt",
  "server.statusChanged"
] as const;

export type RumiEventName = (typeof RUMI_EVENT_NAMES)[number];

export interface RumiEvent {
  name: RumiEventName;
  path?: string;
  previousPath?: string;
  referenceRepair?: {
    previousPath: string;
    nextPath: string;
  };
  version?: string;
  contentHash?: string;
  changedBy?: string;
  sourceClientId?: string;
  trashItemId?: string;
  affects?: string[];
}

export interface RumiEventEnvelope {
  id: number;
  emittedAt: string;
  event: RumiEvent;
}

export interface SavePageSavedResult {
  status: "saved";
  path: string;
  version: string;
  contentHash: string;
  changedAt: string;
  changedIndexes: string[];
  events: RumiEvent[];
}

export interface SavePageConflictResult {
  status: "conflict";
  path: string;
  currentVersion: string;
  attemptedBaseVersion?: string;
}

export type SavePageResult = SavePageSavedResult | SavePageConflictResult;

export type RevisionReason =
  | "baseline"
  | "idle-checkpoint"
  | "manual-checkpoint"
  | "before-container-conversion"
  | "container-conversion"
  | "before-reference-repair"
  | "before-delete"
  | "before-restore"
  | "restore";

export type RevisionSource = "editor" | "api" | "cli" | "filesystem" | "runtime";

export interface RevisionEntry {
  revisionId: string;
  type: "revision.checkpoint" | "revision.restored";
  objectId: string;
  objectPath: string;
  contentPath: string;
  contentRole: "page" | "folder-index" | "database-config";
  contentHash: string;
  previousContentHash?: string;
  reason: RevisionReason;
  source: RevisionSource;
  createdAt: string;
  restoredFromRevisionId?: string;
}

export interface RevisionContentResult {
  revision: RevisionEntry;
  markdown: string;
}

export interface CheckpointRequest {
  path: string;
  reason?: "manual-checkpoint";
}

export interface RestoreRevisionRequest {
  revisionId: string;
  targetPath?: string;
}

export interface SearchWorkspaceRequest {
  query: string;
  kinds?: WorkspaceNodeKind[];
  limit?: number;
}

export interface SearchWorkspaceResultItem {
  path: string;
  title: string;
  kind: PageDocumentKind;
  snippet: string;
  score: number;
}

export interface SearchWorkspaceResult {
  query: string;
  items: SearchWorkspaceResultItem[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export type AuthMode = "none" | "password";

export interface AuthUser {
  username: string;
}

export interface AuthSessionResult {
  mode: AuthMode;
  authenticated: boolean;
  user?: AuthUser;
}

export interface AuthLoginRequest {
  username: string;
  password: string;
}

/**
 * `self`: this server can install the latest npm release and restart itself.
 * `manual`: the operator updates with `command`. `disabled`: no update checks.
 */
export type AppUpdateMode = "self" | "manual" | "disabled";

export interface AppInfoResult {
  /** Installed `@rumi-md/server` version, or null for a development server. */
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  update: {
    mode: AppUpdateMode;
    command?: string;
  };
}

export interface AppUpdateResult {
  status: "restarting";
  version: string;
}
