import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import {
  BoardCfg,
  BoardPanelCfg,
  BoardPanelCfgScheduledState,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
} from './boards.model';
import { LocalRestApiBoardsRoutesService } from './local-rest-api-boards-routes.service';
import { BoardsActions } from './store/boards.actions';
import { selectAllBoards } from './store/boards.selectors';

describe('LocalRestApiBoardsRoutesService', () => {
  let service: LocalRestApiBoardsRoutesService;
  let store: MockStore;
  let dispatchSpy: jasmine.Spy;

  const sampleBoard: BoardCfg = {
    id: 'EISENHOWER_MATRIX',
    title: 'Eisenhower Matrix',
    cols: 2,
    panels: [
      {
        id: 'URGENT_AND_IMPORTANT',
        title: 'High',
        includedTagIds: ['EM_IMPORTANT', 'EM_URGENT'],
        excludedTagIds: [],
        taskIds: ['t1'],
        taskDoneState: BoardPanelCfgTaskDoneState.All,
        scheduledState: BoardPanelCfgScheduledState.All,
        backlogState: BoardPanelCfgTaskTypeFilter.All,
        isParentTasksOnly: true,
        projectIds: [''],
      },
    ],
  };

  const request = (
    method: string,
    path: string,
    body?: unknown,
  ): LocalRestApiRequestPayload => ({
    requestId: 'test-request-id',
    method,
    path,
    query: {},
    body,
  });

  const handle = async (
    req: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload> => {
    const response = await service.handle(req);
    if (!response) {
      throw new Error(`Route not handled: ${req.method} ${req.path}`);
    }
    return response;
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        LocalRestApiBoardsRoutesService,
        provideMockStore({
          selectors: [{ selector: selectAllBoards, value: [sampleBoard] }],
        }),
      ],
    });
    store = TestBed.inject(MockStore);
    dispatchSpy = spyOn(store, 'dispatch').and.callThrough();
    service = TestBed.inject(LocalRestApiBoardsRoutesService);
  });

  it('lists boards on GET /boards', async () => {
    const res = await handle(request('GET', '/boards'));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    if (res.body.ok) {
      expect(res.body.data).toEqual([sampleBoard]);
    }
  });

  it('returns 404 BOARD_NOT_FOUND for unknown board', async () => {
    const res = await handle(request('GET', '/boards/missing'));
    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    if (!res.body.ok) {
      expect(res.body.error.code).toBe('BOARD_NOT_FOUND');
    }
  });

  it('updates board panels with priorityRule on PATCH /boards/:id', async () => {
    const nextPanels = [
      {
        ...sampleBoard.panels[0],
        includedTagIds: [],
        excludedTagIds: [],
        priorityRule: '3',
      },
    ];
    const res = await handle(
      request('PATCH', '/boards/EISENHOWER_MATRIX', { panels: nextPanels }),
    );
    expect(res.status).toBe(200);
    expect(dispatchSpy).toHaveBeenCalledWith(
      BoardsActions.updateBoard({
        id: 'EISENHOWER_MATRIX',
        updates: {
          panels: [
            jasmine.objectContaining({
              id: 'URGENT_AND_IMPORTANT',
              includedTagIds: [],
              excludedTagIds: [],
              priorityRule: '3',
            }) as unknown as BoardPanelCfg,
          ],
        },
      }),
    );
  });

  it('rejects invalid priorityRule with 400 INVALID_INPUT', async () => {
    const res = await handle(
      request('PATCH', '/boards/EISENHOWER_MATRIX', {
        panels: [{ ...sampleBoard.panels[0], priorityRule: '9' }],
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    if (!res.body.ok) {
      expect(res.body.error.code).toBe('INVALID_INPUT');
    }
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('leaves unrelated routes undefined', async () => {
    expect(await service.handle(request('GET', '/tasks'))).toBeUndefined();
    expect(await service.handle(request('POST', '/boards'))).toBeUndefined();
  });
});
