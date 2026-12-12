import type http from "node:http";
import {
  isPhaseDeletionRequest,
  isUserPhaseStatusOverrideRequest,
  type NotesPhase,
  type PhaseDeletionOutcome,
  type UserPhaseStatusOverrideOutcome,
} from "@kenkaiiii/gg-core/project-notes";
import {
  AppSidecarJsonBodyError,
  isExactRecord,
  readJsonBody,
  requestPathname,
} from "./app-sidecar-http-json.js";
import type { ProjectNotesStorageDiagnostics } from "@kenkaiiii/gg-core/project-notes-diagnostics";
import type { StorageDiagnosticsSessionContext } from "./app-sidecar-storage-diagnostics.js";
import {
  type NotesValidationError,
  type ProjectNotesLoadOutcome,
  type ProjectNotesMigrationOutcome,
  type ProjectNotesRepository,
  type ProjectNotesRoadmapBlockerResolutionOutcome,
  type ProjectNotesRoadmapBlockerResolutionRequest,
  type ProjectNotesSaveOutcome,
  type ProjectNotesSnapshot,
} from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";

export const NOTES_REQUEST_BODY_MAX_BYTES = 4 * 1024 * 1024;

export interface AppSidecarNotesHandlerOptions {
  repository: Pick<
    ProjectNotesRepository,
    "load" | "migrate" | "save" | "resolveRoadmapBlocker" | "recordUserPhaseStatusOverride"
  >;
  phaseDeletion?: {
    execute(
      input: unknown,
      context: StorageDiagnosticsSessionContext,
    ): Promise<PhaseDeletionOutcome>;
  };
  diagnostics: {
    inspect(context: StorageDiagnosticsSessionContext): Promise<ProjectNotesStorageDiagnostics>;
  };
  /** Whether the session linked to this phase is running right now. */
  isPhaseRunLive?(phase: NotesPhase): boolean;
  /** Runs a manual Done write only while no other process holds a live lease on the phase. */
  fenceManualDone?<T>(
    cwd: string,
    phaseId: string,
    operation: () => Promise<T>,
  ): Promise<
    { status: "executed"; value: T } | { status: "conflicting-lease" | "ambiguous-lease" }
  >;
  onCommittedSnapshot(snapshot: ProjectNotesSnapshot): void;
  onError?: (error: unknown) => void;
}

export interface AppSidecarNotesHandler {
  handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    context: StorageDiagnosticsSessionContext,
    requestUrl: string,
    method: string,
  ): boolean;
}

type InvalidResponse = { status: "invalid"; error: NotesValidationError };
type ErrorResponse = { status: "error"; message: "notes request failed" };

export function createAppSidecarNotesHandler(
  options: AppSidecarNotesHandlerOptions,
): AppSidecarNotesHandler {
  const { repository, diagnostics, onCommittedSnapshot, onError } = options;

  return {
    handle(req, res, context, requestUrl, method) {
      const pathname = requestPathname(requestUrl);
      const isNotesRoute =
        pathname === "/notes" ||
        pathname === "/notes/diagnostics" ||
        pathname === "/notes/phase-deletion" ||
        pathname === "/notes/phase-status" ||
        pathname === "/notes/migrate" ||
        pathname === "/notes/roadmap/blocker-resolution";
      if (!isNotesRoute) return false;

      if (method === "POST" && pathname === "/notes/phase-deletion") {
        void readJsonBody(req, 16 * 1024)
          .then(async (body) => {
            if (!isPhaseDeletionRequest(body)) {
              sendJson(res, 400, invalidBody());
              return;
            }
            const outcome: PhaseDeletionOutcome = options.phaseDeletion
              ? await options.phaseDeletion.execute(body, context)
              : {
                  status: "unavailable",
                  message: "Phase deletion is unavailable in this session.",
                };
            sendJson(res, 200, outcome);
          })
          .catch((error) => sendBodyReadError(res, error, onError));
        return true;
      }

      if (method === "POST" && pathname === "/notes/phase-status") {
        void readJsonBody(req, 16 * 1024)
          .then(async (body) => {
            if (!isUserPhaseStatusOverrideRequest(body)) {
              sendJson(res, 400, invalidBody());
              return;
            }
            const record = () =>
              repository.recordUserPhaseStatusOverride(context.cwd, body, options.isPhaseRunLive);
            let outcome: UserPhaseStatusOverrideOutcome;
            if (body.status === "done" && options.fenceManualDone) {
              const fenced = await options.fenceManualDone(context.cwd, body.phaseId, record);
              outcome =
                fenced.status === "executed"
                  ? fenced.value
                  : {
                      status: "refused",
                      reason: "active-execution",
                      message:
                        "Another session is still working on this phase. Wait for it to finish or cancel the run first.",
                    };
            } else {
              outcome = await record();
            }
            if (outcome.status === "committed") onCommittedSnapshot(outcome.snapshot);
            sendPhaseStatusOverrideOutcome(res, outcome);
          })
          .catch((error) => sendBodyReadError(res, error, onError));
        return true;
      }

      if (method === "GET" && pathname === "/notes/diagnostics") {
        void diagnostics
          .inspect(context)
          .then((outcome) => sendJson(res, 200, outcome))
          .catch((error) => sendUnexpectedError(res, error, onError));
        return true;
      }

      if (method === "GET" && pathname === "/notes") {
        void repository
          .load(context.cwd)
          .then((outcome) => sendLoadOutcome(res, outcome))
          .catch((error) => sendUnexpectedError(res, error, onError));
        return true;
      }

      if (method === "POST" && pathname === "/notes/migrate") {
        void readJsonBody(req, NOTES_REQUEST_BODY_MAX_BYTES)
          .then(async (body) => {
            if (!isMigrationBody(body)) {
              sendJson(res, 400, invalidBody());
              return;
            }
            const outcome = await repository.migrate(context.cwd, body.document);
            if (outcome.status === "ok" && outcome.migrated) {
              onCommittedSnapshot(outcome.snapshot);
            }
            sendMigrationOutcome(res, outcome);
          })
          .catch((error) => sendBodyReadError(res, error, onError));
        return true;
      }

      if (method === "POST" && pathname === "/notes/roadmap/blocker-resolution") {
        void readJsonBody(req, NOTES_REQUEST_BODY_MAX_BYTES)
          .then(async (body) => {
            if (!isBlockerResolutionBody(body)) {
              sendJson(res, 400, invalidBody());
              return;
            }
            const outcome = await repository.resolveRoadmapBlocker(context.cwd, body);
            if (outcome.status === "committed") onCommittedSnapshot(outcome.snapshot);
            sendBlockerResolutionOutcome(res, outcome);
          })
          .catch((error) => sendBodyReadError(res, error, onError));
        return true;
      }

      if (method === "PUT" && pathname === "/notes") {
        void readJsonBody(req, NOTES_REQUEST_BODY_MAX_BYTES)
          .then(async (body) => {
            if (!isSaveBody(body)) {
              sendJson(res, 400, invalidBody());
              return;
            }
            const outcome = await repository.save(
              context.cwd,
              body.expectedRevision,
              body.document,
            );
            if (outcome.status === "ok") {
              onCommittedSnapshot(outcome.snapshot);
            }
            sendSaveOutcome(res, outcome);
          })
          .catch((error) => sendBodyReadError(res, error, onError));
        return true;
      }

      sendJson(res, 405, { status: "invalid", reason: "method-not-allowed" });
      return true;
    },
  };
}

function sendLoadOutcome(res: http.ServerResponse, outcome: ProjectNotesLoadOutcome): void {
  sendJson(
    res,
    outcome.status === "unsupported" || outcome.status === "corrupt" ? 409 : 200,
    outcome,
  );
}

function sendMigrationOutcome(
  res: http.ServerResponse,
  outcome: ProjectNotesMigrationOutcome,
): void {
  const status =
    outcome.status === "invalid"
      ? 400
      : outcome.status === "unsupported" || outcome.status === "corrupt"
        ? 409
        : 200;
  sendJson(res, status, outcome);
}

function sendBlockerResolutionOutcome(
  res: http.ServerResponse,
  outcome: ProjectNotesRoadmapBlockerResolutionOutcome,
): void {
  const status =
    outcome.status === "missing" || outcome.status === "phase-not-found"
      ? 404
      : outcome.status === "stale-revision" ||
          outcome.status === "stale-session" ||
          outcome.status === "duplicate-id-conflict" ||
          outcome.status === "unsupported" ||
          outcome.status === "corrupt"
        ? 409
        : 200;
  sendJson(res, status, outcome);
}

/** Every typed outcome, including refusals, is a successful exchange (like phase deletion). */
function sendPhaseStatusOverrideOutcome(
  res: http.ServerResponse,
  outcome: UserPhaseStatusOverrideOutcome,
): void {
  sendJson(res, 200, outcome);
}

function sendSaveOutcome(res: http.ServerResponse, outcome: ProjectNotesSaveOutcome): void {
  const status =
    outcome.status === "invalid"
      ? 400
      : outcome.status === "missing"
        ? 404
        : outcome.status === "conflict" ||
            outcome.status === "unsupported" ||
            outcome.status === "corrupt"
          ? 409
          : 200;
  sendJson(res, status, outcome);
}

function isMigrationBody(value: unknown): value is { document: unknown } {
  return isExactRecord(value, ["document"]);
}

function isBlockerResolutionBody(
  value: unknown,
): value is ProjectNotesRoadmapBlockerResolutionRequest {
  if (
    !isExactRecord(value, [
      "resolutionId",
      "phaseId",
      "blockerUpdateId",
      "expectedRevision",
      "expectedSession",
      "resolver",
      "timestamp",
    ])
  ) {
    return false;
  }
  const session = value.expectedSession;
  return (
    typeof value.resolutionId === "string" &&
    value.resolutionId.length > 0 &&
    typeof value.phaseId === "string" &&
    value.phaseId.length > 0 &&
    typeof value.blockerUpdateId === "string" &&
    value.blockerUpdateId.length > 0 &&
    Number.isInteger(value.expectedRevision) &&
    (value.expectedRevision as number) >= 0 &&
    (session === null ||
      (isExactRecord(session, ["sessionId", "sessionPath"]) &&
        typeof session.sessionId === "string" &&
        session.sessionId.length > 0 &&
        (session.sessionPath === null ||
          (typeof session.sessionPath === "string" && session.sessionPath.length > 0)))) &&
    value.resolver === "user" &&
    typeof value.timestamp === "string" &&
    Number.isFinite(Date.parse(value.timestamp))
  );
}

function isSaveBody(value: unknown): value is { expectedRevision: number; document: unknown } {
  return (
    isExactRecord(value, ["expectedRevision", "document"]) &&
    Number.isInteger(value.expectedRevision) &&
    (value.expectedRevision as number) >= 0
  );
}

function invalidBody(): InvalidResponse {
  return { status: "invalid", error: { path: "$", message: "invalid request body" } };
}

function malformedJson(): InvalidResponse {
  return { status: "invalid", error: { path: "$", message: "malformed JSON request body" } };
}

function requestBodyTooLarge(): InvalidResponse {
  return {
    status: "invalid",
    error: {
      path: "$",
      message: `notes request body exceeds ${NOTES_REQUEST_BODY_MAX_BYTES} bytes`,
    },
  };
}

function sendBodyReadError(
  res: http.ServerResponse,
  error: unknown,
  onError: ((error: unknown) => void) | undefined,
): void {
  if (error instanceof AppSidecarJsonBodyError && error.kind === "malformed") {
    sendJson(res, 400, malformedJson());
  } else if (error instanceof AppSidecarJsonBodyError && error.kind === "too-large") {
    sendJson(res, 413, requestBodyTooLarge());
  } else {
    sendUnexpectedError(res, error, onError);
  }
}

function sendUnexpectedError(
  res: http.ServerResponse,
  error: unknown,
  onError: ((error: unknown) => void) | undefined,
): void {
  onError?.(error);
  const body: ErrorResponse = { status: "error", message: "notes request failed" };
  sendJson(res, 500, body);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(body));
}
