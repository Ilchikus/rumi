import type {
  AppInfoResult,
  AppUpdateResult,
  AppendToPageRequest,
  AppendToPageResult,
  AssetListResult,
  AuthLoginRequest,
  AuthSessionResult,
  CheckpointRequest,
  ChangeDatabasePropertyTypeRequest,
  ConvertContainerRequest,
  CreateDatabasePropertyRequest,
  CreateDatabasePropertyOptionRequest,
  CreateDatabaseRecordRequest,
  CreateDatabaseRequest,
  CreateDatabaseViewRequest,
  CreateFolderRequest,
  CreatePageRequest,
  DeleteNodeRequest,
  DeleteNodeResult,
  DeleteTrashItemResult,
  DeleteDatabasePropertyRequest,
  DeleteDatabaseViewRequest,
  MoveNodeRequest,
  OpenWorkspaceResult,
  PageDocument,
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
  SavePageRequest,
  SavePageResult,
  SaveAssetResult,
  SearchWorkspaceRequest,
  SearchWorkspaceResult,
  SetDatabaseRecordPagePropertyVisibilityRequest,
  SetWorkspaceItemIconRequest,
  TrashListResult,
  TrashPageResult,
  UpdateImagePresentationRequest,
  UpdateImagePresentationResult,
  UpdateDatabaseRecordPropertyRequest,
  UpdateDatabasePropertyOptionRequest,
  UpdateDatabaseSchemaRequest,
  UpdateDatabaseViewRequest,
  WorkspaceMutationResult,
  WorkspaceNode,
  WorkspaceSettings,
  WorkspaceSettingsResult
} from "@rumi/contracts";
import { RUMI_EVENT_NAMES } from "@rumi/contracts";

export interface RumiApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  eventSourceImpl?: typeof EventSource;
  clientId?: string;
  /** Called before the request rejects when the server reports a missing or expired session. */
  onAuthenticationRequired?: () => void;
}

export class RumiApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** The response's `error` object, for route-specific fields such as an update command. */
  readonly details?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "RumiApiError";
    this.status = status;
    if (code) this.code = code;
    if (details) this.details = details;
  }
}

export function isAuthenticationRequiredError(error: unknown): boolean {
  return error instanceof RumiApiError && error.code === "authentication_required";
}

export class RumiApiClient {
  readonly clientId: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly eventSourceImpl?: typeof EventSource;
  private readonly onAuthenticationRequired?: () => void;

  constructor(options: RumiApiClientOptions = {}) {
    this.clientId = options.clientId ?? createClientId();
    this.baseUrl = options.baseUrl ?? "";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.eventSourceImpl = options.eventSourceImpl ?? globalThis.EventSource;
    if (options.onAuthenticationRequired) {
      this.onAuthenticationRequired = options.onAuthenticationRequired;
    }
  }

  async getAuthSession(): Promise<AuthSessionResult> {
    return this.request<AuthSessionResult>("/api/auth/session");
  }

  async login(request: AuthLoginRequest): Promise<AuthSessionResult> {
    return this.request<AuthSessionResult>("/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(request)
    });
  }

  async logout(): Promise<AuthSessionResult> {
    return this.request<AuthSessionResult>("/api/auth/logout", {
      method: "POST"
    });
  }

  async getAppInfo(): Promise<AppInfoResult> {
    return this.request<AppInfoResult>("/api/app");
  }

  /** Installs the latest release; the server restarts after replying. */
  async updateApp(): Promise<AppUpdateResult> {
    return this.request<AppUpdateResult>("/api/app/update", { method: "POST" });
  }

  async getWorkspace(): Promise<OpenWorkspaceResult> {
    return this.request<OpenWorkspaceResult>("/api/workspace");
  }

  async getWorkspaceSettings(): Promise<WorkspaceSettingsResult> {
    return this.request<WorkspaceSettingsResult>("/api/workspace/settings");
  }

  async updateWorkspaceSettings(
    settings: WorkspaceSettings
  ): Promise<WorkspaceSettingsResult> {
    return this.request<WorkspaceSettingsResult>("/api/workspace/settings", {
      method: "PUT",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(settings)
    });
  }

  async getTree(): Promise<WorkspaceNode> {
    return this.request<WorkspaceNode>("/api/tree");
  }

  async openPage(path: string): Promise<PageDocument> {
    const search = new URLSearchParams({ path });
    return this.request<PageDocument>(`/api/page?${search.toString()}`);
  }

  async savePage(request: SavePageRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/page/save", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(request)
    });
  }

  async appendToPage(request: AppendToPageRequest): Promise<AppendToPageResult> {
    return this.request<AppendToPageResult>("/api/page/append", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(request)
    });
  }

  async updateImagePresentation(
    request: UpdateImagePresentationRequest
  ): Promise<UpdateImagePresentationResult> {
    return this.request<UpdateImagePresentationResult>("/api/page/image-presentation", {
      method: "PUT",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(request)
    });
  }

  async uploadAsset(fileName: string, data: BodyInit): Promise<SaveAssetResult> {
    const search = new URLSearchParams({ fileName });
    return this.request<SaveAssetResult>(`/api/assets?${search.toString()}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: data
    });
  }

  async listAssets(): Promise<AssetListResult> {
    return this.request<AssetListResult>("/api/assets");
  }

  async listRevisions(path: string): Promise<RevisionEntry[]> {
    const search = new URLSearchParams({ path });
    return this.request<RevisionEntry[]>(`/api/revisions?${search.toString()}`);
  }

  async getRevision(revisionId: string): Promise<RevisionContentResult> {
    return this.request<RevisionContentResult>(`/api/revisions/${encodeURIComponent(revisionId)}`);
  }

  async checkpointNow(request: CheckpointRequest): Promise<RevisionEntry> {
    return this.request<RevisionEntry>("/api/revisions/checkpoint", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async restoreRevision(request: RestoreRevisionRequest): Promise<RevisionEntry> {
    return this.request<RevisionEntry>("/api/revisions/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async searchWorkspace(request: SearchWorkspaceRequest): Promise<SearchWorkspaceResult> {
    return this.request<SearchWorkspaceResult>("/api/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createPage(request: CreatePageRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/pages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createFolder(request: CreateFolderRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/folders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createDatabase(request: CreateDatabaseRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/databases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async convertContainer(request: ConvertContainerRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/nodes/convert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async queryDatabase(request: QueryDatabaseRequest): Promise<QueryDatabaseResult> {
    return this.request<QueryDatabaseResult>("/api/database/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Days of file times are the reader's days, wherever the server runs.
      body: JSON.stringify({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...request })
    });
  }

  async createDatabaseRecord(
    request: CreateDatabaseRecordRequest
  ): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/database/records", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async updateDatabaseRecordProperty(
    request: UpdateDatabaseRecordPropertyRequest
  ): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/records/property", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async updateDatabaseSchema(request: UpdateDatabaseSchemaRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createDatabaseProperty(request: CreateDatabasePropertyRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createDatabaseView(request: CreateDatabaseViewRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/views", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async updateDatabaseView(request: UpdateDatabaseViewRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/views/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async deleteDatabaseView(request: DeleteDatabaseViewRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/views/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async setDatabaseRecordPagePropertyVisibility(
    request: SetDatabaseRecordPagePropertyVisibilityRequest
  ): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/record-page/property-visibility", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async createDatabasePropertyOption(
    request: CreateDatabasePropertyOptionRequest
  ): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async updateDatabasePropertyOption(
    request: UpdateDatabasePropertyOptionRequest
  ): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property/options/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async renameDatabaseProperty(request: RenameDatabasePropertyRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async changeDatabasePropertyType(
    request: ChangeDatabasePropertyTypeRequest
  ): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property/type", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async deleteDatabaseProperty(request: DeleteDatabasePropertyRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/database/schema/property/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async renameNode(request: RenameNodeRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/nodes/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async setWorkspaceItemIcon(request: SetWorkspaceItemIconRequest): Promise<SavePageResult> {
    return this.request<SavePageResult>("/api/nodes/icon", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async moveNode(request: MoveNodeRequest): Promise<WorkspaceMutationResult> {
    return this.request<WorkspaceMutationResult>("/api/nodes/move", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async deleteNode(request: DeleteNodeRequest): Promise<DeleteNodeResult> {
    return this.request<DeleteNodeResult>("/api/nodes/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async listTrash(): Promise<TrashListResult> {
    return this.request<TrashListResult>("/api/trash");
  }

  async openTrashPage(id: string, originalPagePath?: string): Promise<TrashPageResult> {
    const search = originalPagePath
      ? `?${new URLSearchParams({ path: originalPagePath }).toString()}`
      : "";
    return this.request<TrashPageResult>(`/api/trash/${encodeURIComponent(id)}${search}`);
  }

  async restoreTrashItem(request: RestoreTrashItemRequest): Promise<RestoreTrashItemResult> {
    return this.request<RestoreTrashItemResult>("/api/trash/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request)
    });
  }

  async deleteTrashItem(id: string): Promise<DeleteTrashItemResult> {
    return this.request<DeleteTrashItemResult>(`/api/trash/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });
  }

  subscribeEvents(onEvent: (event: RumiEvent) => void, onError?: (error: Event) => void): () => void {
    if (!this.eventSourceImpl) {
      throw new Error("EventSource is not available in this environment");
    }

    const eventSource = new this.eventSourceImpl(`${this.baseUrl}/api/events`);
    const handleMessage = (message: MessageEvent<string>) => {
      const event = parseRumiEvent(message.data);

      if (event) {
        onEvent(event);
      }
    };

    for (const eventName of RUMI_EVENT_NAMES) {
      eventSource.addEventListener(eventName, handleMessage as EventListener);
    }

    if (onError) {
      eventSource.addEventListener("error", onError);
    }

    return () => {
      for (const eventName of RUMI_EVENT_NAMES) {
        eventSource.removeEventListener(eventName, handleMessage as EventListener);
      }

      if (onError) {
        eventSource.removeEventListener("error", onError);
      }

      eventSource.close();
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set("x-rumi-client-id", this.clientId);
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      credentials: "include",
      ...init,
      headers
    });
    const data = (await response.json()) as unknown;

    if (!response.ok) {
      if (response.status === 409 && isObject(data) && data.status === "conflict") {
        return data as T;
      }

      const errorBody = isObject(data) && isObject(data.error) ? data.error : null;
      const message =
        typeof errorBody?.message === "string"
          ? errorBody.message
          : `Request failed with status ${response.status}`;
      const code = typeof errorBody?.code === "string" ? errorBody.code : undefined;
      const error = new RumiApiError(message, response.status, code, errorBody ?? undefined);

      if (response.status === 401 && isAuthenticationRequiredError(error)) {
        this.onAuthenticationRequired?.();
      }

      throw error;
    }

    return data as T;
  }
}

function createClientId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (randomUuid) return randomUuid();
  return `rumi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseRumiEvent(data: string): RumiEvent | null {
  try {
    const value = JSON.parse(data) as unknown;

    if (isRumiEvent(value)) {
      return value;
    }
  } catch {
    return null;
  }

  return null;
}

function isRumiEvent(value: unknown): value is RumiEvent {
  return (
    isObject(value) &&
    typeof value.name === "string" &&
    (RUMI_EVENT_NAMES as readonly string[]).includes(value.name)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
