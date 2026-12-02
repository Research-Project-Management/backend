import type {
  WeeklyProgressReport,
  WeeklyReportInput,
} from '../types/analytics.types';

function toDateStr(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Pure formatter generating an academic-ready Markdown weekly progress report
 * from real cross-entity project data (Milestones, Work Items, Library, Pages).
 */
export function buildWeeklyProgressReport(
  input: WeeklyReportInput,
  now: Date = new Date(),
): WeeklyProgressReport {
  const fromStr = toDateStr(input.from);
  const toStr = toDateStr(input.to);
  const { health, assets, milestones, attentionItems } = input.summary;

  const lines: string[] = [
    `# Progress Report: ${input.projectName}`,
    `**Period:** ${fromStr} → ${toStr} (${input.rangeDays} days)`,
    '',
    '## 1. Research Overview',
    `- **Tasks:** ${health.completedItems} / ${health.totalItems} completed (${health.completionRate}%), ${health.overdueItems} overdue, ${health.blockedItems} blocked`,
    `- **Pages:** ${assets.pagesCount} pages, ${assets.openReviewComments} open review comments`,
    `- **Library:** ${assets.libraryItemsCount} items, ${assets.annotationsCount} annotations`,
    '',
  ];

  lines.push('## 2. Milestones');
  if (milestones.length === 0) {
    lines.push('- No active milestones.');
  } else {
    for (const ms of milestones.slice(0, 6)) {
      const due =
        ms.daysRemaining === null
          ? 'No due date'
          : ms.daysRemaining < 0
            ? `${Math.abs(ms.daysRemaining)}d overdue`
            : `${ms.daysRemaining}d left`;
      lines.push(
        `- **${ms.title}**: ${ms.completedItems}/${ms.totalItems} (${ms.completionRate}%) — ${due}`,
      );
    }
  }
  lines.push('');

  lines.push(`## 3. Completed Tasks (Last ${input.rangeDays} Days)`);
  if (input.completedWorkItems.length === 0) {
    lines.push('- None recorded in this period.');
  } else {
    for (const item of input.completedWorkItems.slice(0, 15)) {
      const prefix = item.identifier ? `\`${item.identifier}\` ` : '';
      lines.push(`- ${prefix}${item.title}`);
    }
  }
  lines.push('');

  lines.push(`## 4. Library & Pages Updated`);
  if (
    input.recentLibraryItems.length === 0 &&
    input.updatedPages.length === 0
  ) {
    lines.push('- No new library items or page updates in this period.');
  } else {
    for (const paper of input.recentLibraryItems.slice(0, 10)) {
      const year = paper.year ? ` (${paper.year})` : '';
      lines.push(`- [Library] ${paper.title}${year}`);
    }
    for (const page of input.updatedPages.slice(0, 10)) {
      lines.push(`- [Page] ${page.title} (${page.status})`);
    }
  }
  lines.push('');

  lines.push('## 5. Attention Needed (Overdue / Blocked)');
  if (attentionItems.length === 0) {
    lines.push('- No overdue or blocked items.');
  } else {
    for (const item of attentionItems) {
      const prefix = item.identifier ? `\`${item.identifier}\` ` : '';
      const detail =
        item.reason === 'overdue' && item.daysOverdue
          ? `${item.daysOverdue}d overdue`
          : 'blocked';
      const owner = item.assigneeName ? ` — ${item.assigneeName}` : '';
      lines.push(`- ${prefix}${item.title} (${detail})${owner}`);
    }
  }

  return {
    projectId: input.projectId,
    projectName: input.projectName,
    rangeDays: input.rangeDays,
    from: fromStr,
    to: toStr,
    generatedAt: now.toISOString(),
    markdown: lines.join('\n'),
  };
}
