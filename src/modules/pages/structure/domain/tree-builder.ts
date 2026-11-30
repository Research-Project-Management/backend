/**
 * structure/domain/tree-builder.ts
 * Pure, side-effect-free domain functions for building hierarchical file trees,
 * detecting root compilation documents (Overleaf _rootDocSort), and validating path rules.
 */

import { PageNodeEntity, SerializedTreeNode } from './node.entity';
import { LatexOutlineExtractor } from './latex-outline.extractor';
import { MaxProjectFilesExceededError } from './structure.errors';

export type TreeNode = SerializedTreeNode;

export const DEFAULT_MAX_PROJECT_FILES = 2000;

const NAME_COLLATOR = new Intl.Collator();

const DOCCLASS_MATCH_RE = /\\documentclass\s*(?:\[[\s\S]*?\])?\s*\{([^}]+)\}/i;
const DOCCLASS_START_RE = /\\documentclass\b/i;
const BEGIN_DOCUMENT_RE = /\\begin\s*\{\s*document\s*\}/i;
const CONDITIONAL_TOKEN_RE = /\\(iffalse|iftrue|ifx|ifnum|ifdim|ifmmode|ifcat|ifodd|ifcase|ifeof|ifvoid|ifhbox|ifvbox|fi|newif)\b/g;

function stripIffalseOnLine(
  cleanLine: string,
  state: { depth: number; prevNewif: boolean },
): string {
  if (state.depth === 0 && cleanLine.indexOf('\\if') === -1) {
    state.prevNewif = cleanLine.indexOf('\\newif') !== -1;
    return cleanLine;
  }

  CONDITIONAL_TOKEN_RE.lastIndex = 0;
  let out = '';
  let copyFrom = state.depth === 0 ? 0 : -1;
  let m: RegExpExecArray | null;

  while ((m = CONDITIONAL_TOKEN_RE.exec(cleanLine)) !== null) {
    const tok = m[1]!;
    if (tok === 'newif') {
      state.prevNewif = true;
      continue;
    }
    if (state.prevNewif) {
      state.prevNewif = false;
      continue;
    }
    if (tok === 'iffalse') {
      if (state.depth === 0 && copyFrom !== -1 && m.index > copyFrom) {
        out += cleanLine.slice(copyFrom, m.index);
      }
      state.depth++;
      copyFrom = -1;
    } else if (tok === 'fi') {
      if (state.depth > 0) {
        state.depth--;
        if (state.depth === 0) {
          copyFrom = m.index + m[0].length;
        }
      }
    } else if (state.depth > 0) {
      state.depth++;
    }
  }

  state.prevNewif = false;
  if (state.depth === 0 && copyFrom !== -1 && copyFrom < cleanLine.length) {
    out += cleanLine.slice(copyFrom);
  }
  return out;
}

export class FileTreeBuilder {
  /**
   * Transforms flat PageNodeEntity[] into a sorted recursive TreeNode[] hierarchy in O(F log F).
   * Uses a 3-color memoized cycle state (`0=unvisited, 1=visiting, 2=acyclic, 3=cyclic`)
   * so parent-cycle verification across all nodes runs in O(F) time with zero per-node Set allocations.
   */
  public static buildTreeHierarchy(
    nodes: readonly PageNodeEntity[],
  ): TreeNode[] {
    const count = nodes.length;
    if (count === 0) return [];

    const treeNodes = new Array<TreeNode>(count);
    const indexById = new Map<string, number>();
    const pathToIndexMap = new Map<string, number>();

    for (let i = 0; i < count; i++) {
      const node = nodes[i]!;
      treeNodes[i] = node.toTreeNode();
      indexById.set(node.id, i);
      pathToIndexMap.set(node.path, i);
    }

    const parentIdx = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      const pid = nodes[i]!.parentId;
      const resolved = pid ? indexById.get(pid) : undefined;
      parentIdx[i] = resolved !== undefined ? resolved : -1;
    }

    // 3-color state: 0 = unvisited, 1 = visiting, 2 = verified_acyclic, 3 = cyclic
    const color = new Uint8Array(count);
    const rootOf = new Int32Array(count);
    const walkStack: number[] = [];

    const evaluateChain = (startIdx: number): number => {
      if (color[startIdx] !== 0) return color[startIdx]!;
      walkStack.length = 0;
      let curr = startIdx;

      while (curr !== -1 && color[curr] === 0) {
        color[curr] = 1;
        walkStack.push(curr);
        curr = parentIdx[curr]!;
      }

      let finalColor = 2;
      let terminalRoot = -1;
      if (curr === -1) {
        finalColor = 2;
        terminalRoot = walkStack[walkStack.length - 1]!;
      } else if (color[curr] === 2) {
        finalColor = 2;
        terminalRoot = rootOf[curr]!;
      } else {
        finalColor = 3;
      }

      for (let k = 0; k < walkStack.length; k++) {
        const idx = walkStack[k]!;
        color[idx] = finalColor;
        rootOf[idx] = terminalRoot;
      }
      return finalColor;
    };

    const rootNodes: TreeNode[] = [];
    for (let i = 0; i < count; i++) {
      const node = nodes[i]!;
      const treeNode = treeNodes[i]!;
      const pIdx = parentIdx[i]!;

      if (pIdx !== -1 && evaluateChain(i) === 2) {
        treeNodes[pIdx]!.children.push(treeNode);
        continue;
      }

      const lastSlash = node.path.lastIndexOf('/');
      if (lastSlash > 0) {
        const parentPath = node.path.slice(0, lastSlash);
        const folderIdx = pathToIndexMap.get(parentPath);
        if (folderIdx !== undefined && folderIdx !== i) {
          const folderTreeNode = treeNodes[folderIdx]!;
          if (
            folderTreeNode.type === 'FOLDER' &&
            evaluateChain(folderIdx) === 2 &&
            (pIdx !== -1 || rootOf[folderIdx] !== i)
          ) {
            folderTreeNode.children.push(treeNode);
            continue;
          }
        }
      }

      rootNodes.push(treeNode);
    }

    const sortFn = (a: TreeNode, b: TreeNode): number => {
      if (a.type === 'FOLDER' && b.type !== 'FOLDER') return -1;
      if (a.type !== 'FOLDER' && b.type === 'FOLDER') return 1;
      if (a.isRootDoc && !b.isRootDoc) return -1;
      if (!a.isRootDoc && b.isRootDoc) return 1;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return NAME_COLLATOR.compare(a.name, b.name);
    };

    const sortedVisited = new Uint8Array(count);
    const sortRecursively = (list: TreeNode[]) => {
      list.sort(sortFn);
      for (const item of list) {
        const idx = indexById.get(item.id);
        if (idx !== undefined) {
          if (sortedVisited[idx]) continue;
          sortedVisited[idx] = 1;
        }
        if (item.children.length > 0) {
          sortRecursively(item.children);
        }
      }
    };

    sortRecursively(rootNodes);
    return rootNodes;
  }

  /**
   * Overleaf-grade heuristic algorithm (_rootDocSort) to automatically detect
   * the main LaTeX compilation document.
   */
  public static detectRootDoc(
    nodes: readonly PageNodeEntity[],
    docContents: Map<string, string[]>,
  ): PageNodeEntity | null {
    const candidates = nodes.filter((n) => n.canBeRootDoc());
    if (candidates.length === 0) return null;

    const sorted = [...candidates].sort((a, b) =>
      FileTreeBuilder.rootDocSort(a, b),
    );

    let subfileFallback: PageNodeEntity | null = null;
    for (const candidate of sorted) {
      const lines =
        docContents.get(candidate.id) ||
        (candidate.docId ? docContents.get(candidate.docId) : undefined);
      if (lines) {
        const docClass = FileTreeBuilder.extractDocumentclass(lines);
        if (docClass) {
          if (docClass.toLowerCase() !== 'subfiles') {
            return candidate;
          }
          if (!subfileFallback) {
            subfileFallback = candidate;
          }
        }
      }
    }

    return subfileFallback ?? sorted[0] ?? null;
  }

  public static rootDocSort(a: PageNodeEntity, b: PageNodeEntity): number {
    if (a.depth !== b.depth) return a.depth - b.depth;

    const aLower = a.name.toLowerCase();
    const bLower = b.name.toLowerCase();
    if (aLower === 'main.tex' && bLower !== 'main.tex') return -1;
    if (aLower !== 'main.tex' && bLower === 'main.tex') return 1;

    if (a.sizeBytes !== b.sizeBytes) return a.sizeBytes - b.sizeBytes;
    return NAME_COLLATOR.compare(a.path, b.path);
  }

  /**
   * O(L_preamble) streaming preamble iterator:
   * Tracks `\iffalse..\fi` depth line-by-line and halts immediately at `\documentclass`
   * or `\begin{document}` without allocating or scanning the document body.
   */
  public static extractDocumentclass(lines: readonly string[]): string | null {
    const condState = { depth: 0, prevNewif: false };
    let pendingDocClass = '';

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i] ?? '';
      if (
        condState.depth === 0 &&
        pendingDocClass.length === 0 &&
        rawLine.indexOf('\\') === -1
      ) {
        continue;
      }

      const clean = LatexOutlineExtractor.stripComment(rawLine);
      if (!clean && pendingDocClass.length === 0) continue;

      const active = stripIffalseOnLine(clean, condState);
      if (!active) continue;

      if (pendingDocClass.length > 0 || DOCCLASS_START_RE.test(active)) {
        pendingDocClass = pendingDocClass
          ? `${pendingDocClass}\n${active}`
          : active;
        const match = DOCCLASS_MATCH_RE.exec(pendingDocClass);
        if (match?.[1]) {
          return match[1].trim();
        }
        if (pendingDocClass.length > 4096) {
          pendingDocClass = '';
        }
      }

      if (pendingDocClass.length === 0 && BEGIN_DOCUMENT_RE.test(active)) {
        return null;
      }
    }

    return null;
  }

  public static validateProjectFileLimit(
    currentCount: number,
    maxFiles = DEFAULT_MAX_PROJECT_FILES,
  ): void {
    if (currentCount >= maxFiles) {
      throw new MaxProjectFilesExceededError(maxFiles);
    }
  }
}
