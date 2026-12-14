import { BadRequestException, NotFoundException } from '@nestjs/common';
import { isStateCompleted } from '@/modules/project/work-item/state/utils/state.util';
import { WORK_ITEM_REDIS_KEYS } from '@/modules/project/work-item/common/constants/redis.constant';
import { QueryWorkItemDto, ReorderWorkItemDto } from '../dto/core.dto';
import { calculateWorkItemAnalytics, formatWorkItem } from '../utils/core.util';
import type { WorkItemResponse } from '../types/core.types';
import type { CoreServiceHelperDeps } from './core.helper-types';

export async function executeGetProjectWorkItems(
  deps: CoreServiceHelperDeps,
  projectId: string,
  filter?: QueryWorkItemDto,
): Promise<WorkItemResponse[]> {
  const isUnfiltered =
    !filter || (typeof filter === 'object' && Object.keys(filter).length === 0);
  const cacheKey = WORK_ITEM_REDIS_KEYS.projectWorkItems(projectId);

  const fetchWorkItems = async () => {
    let resolvedFilterLabels: string | string[] | undefined = filter?.labels;
    if (filter?.labels) {
      const rawTokens = Array.isArray(filter.labels)
        ? filter.labels
        : [filter.labels];
      const expanded = await deps.resolveLabelTokensToNames(
        projectId,
        rawTokens,
      );
      resolvedFilterLabels = Array.from(new Set([...rawTokens, ...expanded]));
    }

    const filterOptions = filter
      ? {
          workItems: filter.workItems || filter.ids,
          columnId: filter.columnId || filter.state,
          stateGroup: filter.stateGroup,
          priority: filter.priority,
          assigneeId: filter.assigneeId || filter.assignees,
          mentions: filter.mentions,
          labels: resolvedFilterLabels,
          attach: filter.attach,
          createdById: filter.createdById || filter.authorId,
          parentWorkItemId:
            filter.parentWorkItemId !== undefined
              ? filter.parentWorkItemId
              : filter.parent,
          dueDate: filter.dueDate,
          startDate: filter.startDate,
          createdAt: filter.createdAt,
          updatedAt: filter.updatedAt,
          orderBy: filter.orderBy || filter.sort,
          orderDirection: filter.orderDirection || filter.order,
          completed: filter.completed,
          archived: filter.archived,
          search: filter.search,
          limit: filter.limit,
          offset:
            filter.page && filter.limit
              ? (filter.page - 1) * filter.limit
              : undefined,
        }
      : undefined;

    const records = await deps.coreRepository.findProjectWorkItems(
      projectId,
      filterOptions,
    );
    const needsLookup = records.some(
      (r) =>
        Array.isArray(r.labels) &&
        r.labels.length > 0 &&
        (!r.labelAssignments || r.labelAssignments.length === 0),
    );

    let labelLookup = new Map<string, { name: string; color: string }>();
    if (needsLookup) {
      const allLabelNamesOrIds = Array.from(
        new Set(
          records.flatMap((r) => (Array.isArray(r.labels) ? r.labels : [])),
        ),
      );
      labelLookup = await deps.buildLabelLookup(projectId, allLabelNamesOrIds);
    }

    return records
      .map((record) => formatWorkItem(record, labelLookup))
      .filter((item): item is WorkItemResponse => item !== null);
  };

  if (deps.cache && isUnfiltered) {
    const cached = await deps.cache.get<WorkItemResponse[]>(cacheKey);
    if (cached) return cached;

    const existing = deps.inflightProjectQueries.get(cacheKey);
    if (existing) return existing;

    const promise = fetchWorkItems()
      .then(async (result) => {
        await deps.cache?.set(cacheKey, result, 120);
        return result;
      })
      .finally(() => {
        deps.inflightProjectQueries.delete(cacheKey);
      });

    deps.inflightProjectQueries.set(cacheKey, promise);
    return promise;
  }

  return fetchWorkItems();
}

export async function executeGetUserWorkItems(
  deps: CoreServiceHelperDeps,
  userId: string,
  query?: QueryWorkItemDto,
) {
  const take = query?.limit ? Number(query.limit) : 50;
  const skip =
    query?.page && query?.limit
      ? (Number(query.page) - 1) * Number(query.limit)
      : 0;

  const records = await deps.coreRepository.findWorkItemsByAssignee(
    userId,
    query?.projectId,
    take,
    skip,
  );

  const projectIds = Array.from(new Set(records.map((r) => r.projectId)));
  const allLabelNamesOrIds = Array.from(
    new Set(records.flatMap((r) => (Array.isArray(r.labels) ? r.labels : []))),
  );
  const labelLookup = await deps.buildLabelLookup(
    projectIds,
    allLabelNamesOrIds,
  );

  return records.map((record) => formatWorkItem(record, labelLookup));
}

export async function executeGetWorkItemById(
  deps: CoreServiceHelperDeps,
  workItemId: string,
) {
  if (deps.cache) {
    const cached = await deps.cache.get<Record<string, unknown>>(
      WORK_ITEM_REDIS_KEYS.workItem(workItemId),
    );
    if (cached) {
      return {
        ...cached,
        workItem: cached,
        item: cached,
      };
    }
  }

  const item = await deps.coreRepository.findWorkItemById(workItemId);
  if (!item) throw new NotFoundException('WorkItem not found');
  const labelLookup = await deps.buildLabelLookup(
    item.projectId,
    item.labels || [],
  );
  const formatted = formatWorkItem(item, labelLookup);
  if (deps.cache) {
    await deps.cache.set(WORK_ITEM_REDIS_KEYS.workItem(item.id), formatted, 60);
  }
  return {
    ...formatted,
    workItem: formatted,
    item: formatted,
  };
}

export async function executeReorderWorkItem(
  deps: CoreServiceHelperDeps,
  workItemId: string,
  reorderDto: ReorderWorkItemDto,
  userId?: string,
) {
  const item = await deps.coreRepository.findWorkItemById(workItemId);
  if (!item) throw new NotFoundException('WorkItem not found');

  const requestedColumn = reorderDto.columnId ?? reorderDto.stateId;
  const targetColumn = requestedColumn || item.columnId;
  const targetRank = typeof reorderDto.rank === 'number' ? reorderDto.rank : 0;

  let targetStateDone: boolean | undefined;
  if (typeof deps.coreRepository.findStateById === 'function') {
    const targetState = await deps.coreRepository
      .findStateById(targetColumn, item.projectId)
      .catch((_err) => null);
    if (requestedColumn && !targetState) {
      throw new BadRequestException(
        'Invalid columnId/stateId: state does not belong to this project',
      );
    }
    if (targetState) {
      targetStateDone = targetState.group === 'completed';
    }
  }

  const columnItems =
    typeof deps.coreRepository.findStateWorkItemsForRank === 'function'
      ? await deps.coreRepository.findStateWorkItemsForRank(
          item.projectId,
          targetColumn,
        )
      : await deps.coreRepository.findStateWorkItems(
          item.projectId,
          targetColumn,
        );

  const checkColDone = (col?: string | null) =>
    targetStateDone !== undefined ? targetStateDone : isStateCompleted(col);

  const othersInCol = columnItems.filter((c) => c.id !== item.id);
  const clampedIdx = Math.max(0, Math.min(targetRank, othersInCol.length));
  const prevRank = clampedIdx > 0 ? othersInCol[clampedIdx - 1]?.rank : null;
  const nextRank =
    clampedIdx < othersInCol.length ? othersInCol[clampedIdx]?.rank : null;

  const updates =
    typeof deps.rankHandler.calculateFractionalReorder === 'function'
      ? deps.rankHandler.calculateFractionalReorder(
          columnItems,
          item.id,
          targetColumn,
          prevRank,
          nextRank,
          checkColDone,
          item,
        ).updates
      : deps.rankHandler.calculateReorder(
          columnItems,
          item.id,
          targetColumn,
          targetRank,
          checkColDone,
          item,
        );

  if (updates.length > 0) {
    await deps.coreRepository.updateWorkItemsRank(updates);
    await deps.invalidateCache(item.projectId, item.id);
  }

  deps.eventHandler.emitWorkItemReordered({
    workItemId: item.id,
    projectId: item.projectId,
    columnId: targetColumn,
    rank: targetRank,
    actorId: userId,
  });

  return { message: 'WorkItem reordered successfully' };
}

export async function executeGetWorkItemAnalytics(
  deps: CoreServiceHelperDeps,
  projectId: string,
) {
  const cacheKey = WORK_ITEM_REDIS_KEYS.analyticsProjectInsights(projectId);
  if (deps.cache) {
    const cached =
      await deps.cache.get<ReturnType<typeof calculateWorkItemAnalytics>>(
        cacheKey,
      );
    if (cached) return cached;
  }
  const analytics =
    typeof deps.coreRepository.getWorkItemAnalyticsSummary === 'function'
      ? await deps.coreRepository.getWorkItemAnalyticsSummary(projectId)
      : calculateWorkItemAnalytics(
          await executeGetProjectWorkItems(deps, projectId),
        );
  if (deps.cache) {
    await deps.cache.set(cacheKey, analytics, 60);
  }
  return analytics;
}
