import { Injectable, inject } from '@angular/core';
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
import { TagService } from './tag.service';

interface CreateTagFields {
  title: string;
  color?: string | null;
  icon?: string | null;
}

const WRITABLE_KEYS: ReadonlySet<string> = new Set(['title', 'color', 'icon']);

/** Local REST API write routes under `/tags` (list is served by the router). */
@Injectable()
export class LocalRestApiTagRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _tagService = inject(TagService);

  async handle(
    request: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    const { method, requestId, body } = request;
    const segments = request.path.split('/').filter(Boolean);
    if (segments[0] !== 'tags' || segments.length !== 1 || method !== 'POST') {
      return undefined;
    }

    const parsed = parseLocalRestApiBody(
      requestId,
      body,
      WRITABLE_KEYS,
      (b) => typia.validate<CreateTagFields>(b),
      'tag',
    );
    if (!parsed.ok) {
      return parsed.response;
    }

    const title = parsed.value.title.trim();
    if (!title) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Tag title must be a non-empty string',
      );
    }

    const existingTags = await firstValueFrom(this._tagService.tags$);
    const duplicate = existingTags.find(
      (t) => t.title.toLowerCase() === title.toLowerCase(),
    );
    if (duplicate) {
      return createErrorResponse(
        requestId,
        409,
        'TAG_ALREADY_EXISTS',
        `Tag "${duplicate.title}" already exists`,
      );
    }

    const id = this._tagService.addTag({
      title,
      ...(parsed.value.color !== undefined ? { color: parsed.value.color } : {}),
      ...(parsed.value.icon !== undefined ? { icon: parsed.value.icon } : {}),
    });

    const tags = await firstValueFrom(this._tagService.tags$);
    const created = tags.find((t) => t.id === id);
    return createSuccessResponse(requestId, 201, created);
  }
}
