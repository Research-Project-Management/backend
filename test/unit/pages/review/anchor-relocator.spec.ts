import {
  AnchorRelocator,
  LineSpanMatcher,
} from '@/modules/pages/review/domain/anchor-relocator.domain';
import { TrackChange } from '@/modules/pages/review/domain/change.domain';
import { LinePatcher } from '@/modules/pages/review/domain/patcher.domain';
import { StaleAnchorError } from '@/modules/pages/review/domain/review.errors';
import { TextRange } from '@/modules/pages/review/domain/text-range.domain';

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

describe('AnchorRelocator Chain of Responsibility & LinePatcher.applyDecisionBatch', () => {
  it('evaluates ExactSpan -> ExactStartCoord -> NeighborhoodWindow -> DocumentWideUnique rules in order', () => {
    const lines = [
      '\\section{Introduction}',
      'Alpha beta gamma delta.',
      'Second paragraph line one',
      'continues on line two.',
      ...Array.from({ length: 15 }, (_, idx) => `% Filler line ${idx}`),
      'Unique distant theorem statement.',
    ];

    expect(
      AnchorRelocator.relocate(
        lines,
        { startLine: 1, startCol: 6, endLine: 1, endCol: 10 },
        'beta',
      ),
    ).toEqual({
      status: 'matched',
      rule: 'exact-span',
      range: { startLine: 1, startCol: 6, endLine: 1, endCol: 10 },
    });

    expect(
      AnchorRelocator.relocate(
        lines,
        { startLine: 1, startCol: 6, endLine: 1, endCol: 6 },
        'beta',
      ),
    ).toEqual({
      status: 'matched',
      rule: 'exact-start-coord',
      range: { startLine: 1, startCol: 6, endLine: 1, endCol: 10 },
    });

    expect(
      AnchorRelocator.relocate(
        lines,
        { startLine: 0, startCol: 12, endLine: 0, endCol: 17 },
        'gamma',
      ),
    ).toEqual({
      status: 'matched',
      rule: 'neighborhood-window',
      range: { startLine: 1, startCol: 11, endLine: 1, endCol: 16 },
    });

    expect(
      AnchorRelocator.relocate(
        lines,
        { startLine: 0, startCol: 0, endLine: 0, endCol: 10 },
        'Unique distant theorem',
      ),
    ).toEqual({
      status: 'matched',
      rule: 'document-wide-unique',
      range: { startLine: 19, startCol: 0, endLine: 19, endCol: 22 },
    });

    expect(
      LineSpanMatcher.matchesAt(
        lines,
        2,
        17,
        'line one\ncontinues on',
      ),
    ).toEqual({
      startLine: 2,
      startCol: 17,
      endLine: 3,
      endCol: 12,
    });

    expect(
      AnchorRelocator.relocate(
        ['header', 'dup word and dup word'],
        { startLine: 0, startCol: 0, endLine: 0, endCol: 3 },
        'dup',
      ),
    ).toEqual({
      status: 'ambiguous',
      rule: 'neighborhood-window',
    });

    expect(
      AnchorRelocator.relocate(
        lines,
        { startLine: 0, startCol: 0, endLine: 0, endCol: 4 },
        'nonexistent_token',
      ),
    ).toEqual({ status: 'not-found' });
  });

  it('relocates cold anchorStart replace pairs across groupId and sorts relocated changes bottom-up', () => {
    const initialLines = [
      '% Added preamble line 1',
      '% Added preamble line 2',
      '% Added preamble line 3',
      'First sentence with legacy_bound.',
      'Middle invariant line.',
      'Later sentence with draft_metric.',
    ];

    const coldAnchorBytes = new Uint8Array([42, 1, 0, 9]);
    const groupEarly = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const groupLate = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

    // Note: groupLate had stale startLine=1 (above groupEarly's stale startLine=2),
    // but in actual document lines groupLate is at line 5 (BELOW groupEarly at line 3)!
    const changes = [
      TrackChange.create({
        id: 'chg-ins-early',
        spaceId: SPACE_ID,
        docId: DOC_ID,
        groupId: groupEarly,
        type: 'insert',
        text: 'tight_bound\n% multi-line note',
        anchorStart: coldAnchorBytes,
        range: TextRange.create({
          startLine: 2,
          startCol: 20,
          endLine: 2,
          endCol: 20,
        }),
      }),
      TrackChange.create({
        id: 'chg-del-early',
        spaceId: SPACE_ID,
        docId: DOC_ID,
        groupId: groupEarly,
        type: 'delete',
        text: 'legacy_bound',
        anchorStart: coldAnchorBytes,
        range: TextRange.create({
          startLine: 2,
          startCol: 20,
          endLine: 2,
          endCol: 32,
        }),
      }),
      TrackChange.create({
        id: 'chg-del-late',
        spaceId: SPACE_ID,
        docId: DOC_ID,
        groupId: groupLate,
        type: 'delete',
        text: 'draft_metric',
        anchorStart: coldAnchorBytes,
        range: TextRange.create({
          startLine: 1,
          startCol: 20,
          endLine: 1,
          endCol: 32,
        }),
      }),
      TrackChange.create({
        id: 'chg-ins-late',
        spaceId: SPACE_ID,
        docId: DOC_ID,
        groupId: groupLate,
        type: 'insert',
        text: 'verified_metric',
        anchorStart: coldAnchorBytes,
        range: TextRange.create({
          startLine: 1,
          startCol: 32,
          endLine: 1,
          endCol: 47,
        }),
      }),
    ];

    const accepted = LinePatcher.applyDecisionBatch(
      initialLines,
      changes,
      'accept',
      new Map(),
    );
    expect(accepted.mutated).toBe(true);
    expect(accepted.lines).toEqual([
      '% Added preamble line 1',
      '% Added preamble line 2',
      '% Added preamble line 3',
      'First sentence with tight_bound',
      '% multi-line note.',
      'Middle invariant line.',
      'Later sentence with verified_metric.',
    ]);

    // Rejecting a live-applied replace pair removes the inserted text and restores the deleted text
    const rejected = LinePatcher.applyDecisionBatch(
      ['% p1', '% p2', 'Later sentence with verified_metric.'],
      [
        TrackChange.create({
          id: 'chg-rej-del',
          spaceId: SPACE_ID,
          docId: DOC_ID,
          groupId: groupLate,
          type: 'delete',
          text: 'draft_metric',
          anchorStart: coldAnchorBytes,
          range: TextRange.create({
            startLine: 0,
            startCol: 20,
            endLine: 0,
            endCol: 32,
          }),
        }),
        TrackChange.create({
          id: 'chg-rej-ins',
          spaceId: SPACE_ID,
          docId: DOC_ID,
          groupId: groupLate,
          type: 'insert',
          text: 'verified_metric',
          anchorStart: coldAnchorBytes,
          range: TextRange.create({
            startLine: 0,
            startCol: 20,
            endLine: 0,
            endCol: 35,
          }),
        }),
      ],
      'reject',
      new Map(),
    );
    expect(rejected.mutated).toBe(true);
    expect(rejected.lines).toEqual([
      '% p1',
      '% p2',
      'Later sentence with draft_metric.',
    ]);

    expect(() =>
      LinePatcher.applyDecisionBatch(
        ['completely unrelated content'],
        [changes[1]],
        'accept',
        new Map(),
      ),
    ).toThrow(StaleAnchorError);
  });
});
