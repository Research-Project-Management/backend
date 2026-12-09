/**
 * modules/pages/clsi/domain/word-count-preprocessor.helper.ts
 * Single-pass O(N) TeX comment, `%TC:` directive, `\verb`, and primitive `\if...` preprocessor.
 */

const NESTED_PRIMITIVE_IFS = new Set([
  'iffalse',
  'iftrue',
  'ifx',
  'ifnum',
  'ifdim',
  'ifmmode',
  'ifcat',
  'ifodd',
  'ifcase',
  'ifeof',
  'ifvoid',
  'ifhbox',
  'ifvbox',
]);

const isAsciiLetter = (c: number): boolean =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

function skipVerbCommand(text: string, cmdEnd: number): number {
  const len = text.length;
  let p = cmdEnd < len && text.charCodeAt(cmdEnd) === 42 ? cmdEnd + 1 : cmdEnd;
  if (p < len) {
    const delim = text.charCodeAt(p);
    if (delim !== 10 && delim !== 32 && delim !== 9 && !isAsciiLetter(delim)) {
      p++;
      while (
        p < len &&
        text.charCodeAt(p) !== delim &&
        text.charCodeAt(p) !== 10
      ) {
        p++;
      }
      if (p < len && text.charCodeAt(p) === delim) p++;
    }
  }
  return p;
}

function applyConditionalMacro(
  cmd: string,
  condStack: Array<{ active: boolean }>,
): boolean {
  if (cmd === 'iffalse') {
    condStack.push({ active: false });
    return true;
  }
  if (
    cmd === 'iftrue' ||
    (condStack.length > 0 && NESTED_PRIMITIVE_IFS.has(cmd))
  ) {
    const parent =
      condStack.length === 0 || condStack[condStack.length - 1]!.active;
    condStack.push({ active: parent });
    return true;
  }
  if (condStack.length > 0 && cmd === 'else') {
    const top = condStack[condStack.length - 1]!;
    const parent =
      condStack.length <= 1 || condStack[condStack.length - 2]!.active;
    top.active = parent && !top.active;
    return true;
  }
  if (condStack.length > 0 && cmd === 'fi') {
    condStack.pop();
    return true;
  }
  return false;
}

export function preprocessTexSource(rawSource: string): {
  cleanedText: string;
  cleanedLines: string[];
  hasTcIncbib: boolean;
} {
  const text = (rawSource || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const len = text.length;
  const out: string[] = [];
  const condStack: Array<{ active: boolean }> = [];
  let inTcIgnore = false;
  let hasTcIncbib = false;
  let isLineStart = true;
  let prevCmd = '';
  let copyStart = 0;

  const isActive = (): boolean =>
    !inTcIgnore &&
    (condStack.length === 0 || condStack[condStack.length - 1]!.active);
  const flush = (endIdx: number): void => {
    if (copyStart !== -1 && endIdx > copyStart) {
      out.push(text.slice(copyStart, endIdx));
    }
    copyStart = -1;
  };
  const sync = (nextIdx: number): void => {
    copyStart = isActive() ? nextIdx : -1;
  };

  let i = 0;
  while (i < len) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      prevCmd = '';
      isLineStart = true;
      if (copyStart === -1) out.push('\n');
      i++;
    } else if (code === 37) {
      flush(i);
      const nl = text.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      const comment = text.slice(i, end);
      if (/^%+\s*TC:\s*ignore\b/i.test(comment)) inTcIgnore = true;
      else if (/^%+\s*TC:\s*endignore\b/i.test(comment)) inTcIgnore = false;
      else if (
        !inTcIgnore &&
        isLineStart &&
        /^%+\s*TC:\s*incbib\b/i.test(comment)
      ) {
        hasTcIncbib = true;
      }
      prevCmd = '';
      i = end;
      sync(i);
    } else if (code === 92) {
      isLineStart = false;
      if (i + 1 >= len) {
        i++;
        continue;
      }
      const nextCode = text.charCodeAt(i + 1);
      if (!isAsciiLetter(nextCode)) {
        if (nextCode === 10) i++;
        else {
          prevCmd = '';
          i += 2;
        }
        continue;
      }
      let cmdEnd = i + 2;
      while (cmdEnd < len && isAsciiLetter(text.charCodeAt(cmdEnd))) cmdEnd++;
      const cmd = text.slice(i + 1, cmdEnd);

      if (!inTcIgnore && cmd === 'verb') {
        flush(i);
        i = skipVerbCommand(text, cmdEnd);
        if (isActive()) out.push(' ');
        prevCmd = '';
        sync(i);
      } else if (!inTcIgnore && cmd === 'newif') {
        prevCmd = 'newif';
        i = cmdEnd;
      } else if (
        !inTcIgnore &&
        prevCmd !== 'newif' &&
        (cmd === 'iffalse' || cmd === 'iftrue' || condStack.length > 0)
      ) {
        const prevTopActive =
          condStack.length > 0 ? condStack[condStack.length - 1]!.active : true;
        if (applyConditionalMacro(cmd, condStack)) {
          if (copyStart !== -1 && i > copyStart && prevTopActive) {
            out.push(text.slice(copyStart, i));
          }
          copyStart = -1;
          if (cmd !== 'iffalse' && isActive()) out.push(' ');
          prevCmd = '';
          i = cmdEnd;
          sync(i);
        } else {
          prevCmd = cmd;
          i = cmdEnd;
        }
      } else {
        prevCmd = cmd;
        i = cmdEnd;
      }
    } else {
      if (code !== 32 && code !== 9) {
        isLineStart = false;
        prevCmd = '';
      }
      i++;
    }
  }

  flush(len);
  const cleanedText = out.join('');
  return { cleanedText, cleanedLines: cleanedText.split('\n'), hasTcIncbib };
}
