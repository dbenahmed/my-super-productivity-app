import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import typia from 'typia';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { parseLocalRestApiBody } from '../../core/electron/local-rest-api-body';
import { LocalRestApiFeatureRoutes } from '../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../core/electron/local-rest-api-response';
import {
  BoardCfg,
  BoardMatchMode,
  BoardPanelCfg,
  BoardPanelCfgScheduledState,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
  BoardSortField,
} from './boards.model';
import { normalizeBoardForSave } from './boards.util';
import { BoardsActions } from './store/boards.actions';
import { selectAllBoards } from './store/boards.selectors';

interface UpdateBoardPanelFields {
  id: string;
  title: string;
  includedTagIds: string[];
  excludedTagIds: string[];
  includedTagsMatch?: BoardMatchMode;
  excludedTagsMatch?: BoardMatchMode;
  projectIds?: string[];
  taskDoneState: BoardPanelCfgTaskDoneState;
  scheduledState: BoardPanelCfgScheduledState;
  isParentTasksOnly: boolean;
  sortBy?: BoardSortField;
  sortDir?: 'asc' | 'desc';
  backlogState?: BoardPanelCfgTaskTypeFilter;
  dueState?: string;
  deadlineState?: string;
  estimateRule?: string;
  timeSpentRule?: string;
  priorityRule?: string;
  isUntagged?: boolean;
  sortKey?: string;
  taskIds?: string[];
}

interface UpdateBoardFields {
  title?: string;
  cols?: number;
  boardCols?: number;
  panels?: UpdateBoardPanelFields[];
}

const WRITABLE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'cols',
  'boardCols',
  'panels',
]);

const VALID_PRIORITY_RULES: ReadonlySet<string> = new Set(['none', '1', '2', '3']);

/** Local REST API routes under `/boards`. */
@Injectable()
export class LocalRestApiBoardsRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _store = inject(Store);

  async handle(
    request: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    const { method, requestId, body } = request;
    const segments = request.path.split('/').filter(Boolean);
    if (segments[0] !== 'boards') {
      return undefined;
    }

    if (segments.length === 1 && method === 'GET') {
      const boards = await firstValueFrom(this._store.select(selectAllBoards));
      return createSuccessResponse(requestId, 200, boards);
    }

    if (segments.length === 2) {
      const boardId = segments[1];
      if (method === 'GET') {
        return this._handleGet(requestId, boardId);
      }
      if (method === 'PATCH') {
        return this._handleUpdate(requestId, boardId, body);
      }
    }

    return undefined;
  }

  private async _handleGet(
    requestId: string,
    boardId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const board = await this._getBoard(boardId);
    if (!board) {
      return this._boardNotFound(requestId);
    }
    return createSuccessResponse(requestId, 200, board);
  }

  private async _handleUpdate(
    requestId: string,
    boardId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    const parsed = parseLocalRestApiBody(
      requestId,
      body,
      WRITABLE_KEYS,
      (b) => typia.validate<UpdateBoardFields>(b),
      'board',
    );
    if (!parsed.ok) {
      return parsed.response;
    }
    const fields = parsed.value;

    const existing = await this._getBoard(boardId);
    if (!existing) {
      return this._boardNotFound(requestId);
    }

    if (fields.title !== undefined && !fields.title.trim()) {
      return this._invalid(requestId, 'title must be a non-empty string');
    }
    if (
      fields.cols !== undefined &&
      (!Number.isInteger(fields.cols) || fields.cols < 1)
    ) {
      return this._invalid(requestId, 'cols must be an integer >= 1');
    }
    if (
      fields.boardCols !== undefined &&
      (!Number.isInteger(fields.boardCols) || fields.boardCols < 2)
    ) {
      return this._invalid(requestId, 'boardCols must be an integer >= 2');
    }

    const updates: Partial<BoardCfg> = {};
    if (fields.title !== undefined) {
      updates.title = fields.title;
    }
    if (fields.cols !== undefined) {
      updates.cols = fields.cols;
    }
    if (fields.boardCols !== undefined) {
      updates.boardCols = fields.boardCols;
    }
    if (fields.panels !== undefined) {
      const panelError = this._validatePanels(fields.panels);
      if (panelError) {
        return this._invalid(requestId, panelError);
      }
      const nextPanels: BoardPanelCfg[] = fields.panels.map((p) => ({
        ...p,
        taskIds: p.taskIds ?? [],
      }));
      const normalized = normalizeBoardForSave({
        ...existing,
        ...updates,
        panels: nextPanels,
      });
      updates.panels = normalized.panels;
    }

    if (Object.keys(updates).length > 0) {
      this._store.dispatch(BoardsActions.updateBoard({ id: boardId, updates }));
    }

    return createSuccessResponse(requestId, 200, await this._getBoard(boardId));
  }

  private _validatePanels(panels: UpdateBoardPanelFields[]): string | undefined {
    const seenIds = new Set<string>();
    for (const panel of panels) {
      if (!panel.id.trim()) {
        return 'Each panel must have a non-empty id';
      }
      if (seenIds.has(panel.id)) {
        return `Duplicate panel id: ${panel.id}`;
      }
      seenIds.add(panel.id);
      if (
        panel.priorityRule !== undefined &&
        panel.priorityRule !== '' &&
        !VALID_PRIORITY_RULES.has(panel.priorityRule)
      ) {
        return `Invalid priorityRule: ${panel.priorityRule} (expected 'none', '1', '2', or '3')`;
      }
    }
    return undefined;
  }

  private async _getBoard(boardId: string): Promise<BoardCfg | undefined> {
    const boards = await firstValueFrom(this._store.select(selectAllBoards));
    return boards.find((board) => board.id === boardId);
  }

  private _invalid(requestId: string, message: string): LocalRestApiResponsePayload {
    return createErrorResponse(requestId, 400, 'INVALID_INPUT', message);
  }

  private _boardNotFound(requestId: string): LocalRestApiResponsePayload {
    return createErrorResponse(requestId, 404, 'BOARD_NOT_FOUND', 'Board not found');
  }
}
