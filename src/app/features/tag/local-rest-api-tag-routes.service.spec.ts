import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { LocalRestApiTagRoutesService } from './local-rest-api-tag-routes.service';
import { Tag } from './tag.model';
import { TagService } from './tag.service';

describe('LocalRestApiTagRoutesService', () => {
  let service: LocalRestApiTagRoutesService;
  let tagServiceMock: jasmine.SpyObj<TagService>;
  let tags$: BehaviorSubject<Tag[]>;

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
    const res = await service.handle(req);
    if (!res) {
      throw new Error(`Route not handled: ${req.method} ${req.path}`);
    }
    return res;
  };

  beforeEach(() => {
    tags$ = new BehaviorSubject<Tag[]>([
      { id: 'TODAY', title: 'Today' } as Tag,
      { id: 'tag-1', title: 'Learning' } as Tag,
    ]);
    tagServiceMock = jasmine.createSpyObj<TagService>('TagService', ['addTag'], {
      tags$,
    });
    tagServiceMock.addTag.and.callFake((tag: Partial<Tag>) => {
      const created = { id: 'new-tag-id', title: tag.title || '', ...tag } as Tag;
      tags$.next([...tags$.value, created]);
      return created.id;
    });

    TestBed.configureTestingModule({
      providers: [
        LocalRestApiTagRoutesService,
        { provide: TagService, useValue: tagServiceMock },
      ],
    });
    service = TestBed.inject(LocalRestApiTagRoutesService);
  });

  it('creates a new tag on POST /tags', async () => {
    const res = await handle(
      request('POST', '/tags', { title: 'quick', color: '#22c55e' }),
    );
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    if (res.body.ok) {
      expect(res.body.data).toEqual(
        jasmine.objectContaining({ id: 'new-tag-id', title: 'quick' }),
      );
    }
  });

  it('rejects duplicate tag title (case-insensitive) with 409', async () => {
    const res = await handle(request('POST', '/tags', { title: 'learning' }));
    expect(res.status).toBe(409);
    expect(res.body.ok).toBe(false);
    if (!res.body.ok) {
      expect(res.body.error.code).toBe('TAG_ALREADY_EXISTS');
    }
    expect(tagServiceMock.addTag).not.toHaveBeenCalled();
  });

  it('leaves GET /tags and unrelated routes to other handlers', async () => {
    expect(await service.handle(request('GET', '/tags'))).toBeUndefined();
    expect(await service.handle(request('GET', '/tasks'))).toBeUndefined();
  });
});
