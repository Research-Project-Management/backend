/**
 * modules/pages/export-import/domain/text-encoding.codec.ts
 * Unified pure-domain Strategy/Value Codec for archive text detection and decoding.
 * Fixes multi-byte UTF-8 boundary truncation at byte 1024 and unifies UTF-16LE/BE + Windows-1252 detection.
 */

export type ArchiveTextEncoding =
  | 'empty'
  | 'utf-8'
  | 'utf-8-bom'
  | 'utf-16le-bom'
  | 'utf-16be-bom'
  | 'utf-16le'
  | 'utf-16be'
  | 'windows-1252'
  | 'binary';

const TEXT_SAMPLE_WINDOW_BYTES = 1024;

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF16LE_DECODER = new TextDecoder('utf-16le');
const UTF16BE_DECODER = new TextDecoder('utf-16be');
const WIN1252_DECODER = new TextDecoder('windows-1252');

function isAllowedTextControlByte(byte: number): boolean {
  return byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d;
}

function isUndefinedWin1252Byte(byte: number): boolean {
  return (
    byte === 0x81 ||
    byte === 0x8d ||
    byte === 0x8f ||
    byte === 0x90 ||
    byte === 0x9d
  );
}

function detectBomlessUtf16(
  buffer: Buffer,
): 'utf-16le' | 'utf-16be' | null {
  if (buffer.length < 4 || buffer.length % 2 !== 0) return null;

  const sampleEvenLen = Math.min(buffer.length, TEXT_SAMPLE_WINDOW_BYTES) & ~1;
  if (sampleEvenLen < 4) return null;

  const looksLe =
    buffer[0] !== 0 && buffer[1] === 0 && buffer[2] !== 0 && buffer[3] === 0;
  const looksBe =
    buffer[0] === 0 && buffer[1] !== 0 && buffer[2] === 0 && buffer[3] !== 0;
  if (!looksLe && !looksBe) return null;

  const pairCount = sampleEvenLen >> 1;
  let asciiCodeUnits = 0;

  for (let i = 0; i < sampleEvenLen; i += 2) {
    const low = looksLe ? buffer[i]! : buffer[i + 1]!;
    const high = looksLe ? buffer[i + 1]! : buffer[i]!;
    if (low === 0 && high === 0) return null;
    if (high === 0) {
      if (low < 0x20 && !isAllowedTextControlByte(low)) return null;
      if (low === 0x7f) return null;
      asciiCodeUnits++;
    }
  }

  return asciiCodeUnits * 2 >= pairCount
    ? looksLe
      ? 'utf-16le'
      : 'utf-16be'
    : null;
}

/**
 * Trims an incomplete trailing multi-byte UTF-8 sequence at `sampleEnd` when `buffer`
 * extends beyond `sampleEnd`, preventing false-negative fatal decode errors on valid
 * UTF-8 files (e.g. `Makefile`, `.latexmkrc`) when a 2/3/4-byte code point straddles byte 1024.
 */
export function trimIncompleteUtf8SampleEnd(
  buffer: Buffer,
  sampleEnd: number,
): number {
  const clampedEnd = Math.min(buffer.length, Math.max(0, sampleEnd));
  if (clampedEnd === 0 || buffer.length <= clampedEnd) {
    return clampedEnd;
  }

  let k = clampedEnd - 1;
  let continuationBytes = 0;
  while (
    k >= 0 &&
    continuationBytes < 3 &&
    (buffer[k]! & 0xc0) === 0x80
  ) {
    k--;
    continuationBytes++;
  }

  if (k < 0) return clampedEnd;
  const lead = buffer[k]!;

  if ((lead & 0x80) === 0x00) {
    return clampedEnd;
  }
  if ((lead & 0xe0) === 0xc0 && 1 + continuationBytes < 2) {
    return k;
  }
  if ((lead & 0xf0) === 0xe0 && 1 + continuationBytes < 3) {
    return k;
  }
  if ((lead & 0xf8) === 0xf0 && 1 + continuationBytes < 4) {
    return k;
  }
  return clampedEnd;
}

function isPrintableWindows1252Sample(sample: Uint8Array): boolean {
  for (let i = 0; i < sample.length; i++) {
    const byte = sample[i]!;
    if (byte === 0x00 || byte === 0x7f) return false;
    if (byte < 0x20 && !isAllowedTextControlByte(byte)) return false;
    if (isUndefinedWin1252Byte(byte)) return false;
  }
  return true;
}

export const ArchiveTextCodec = {
  detect(buffer: Buffer): ArchiveTextEncoding {
    if (!buffer || buffer.length === 0) return 'empty';

    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return 'utf-16le-bom';
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      return 'utf-16be-bom';
    }
    if (
      buffer.length >= 3 &&
      buffer[0] === 0xef &&
      buffer[1] === 0xbb &&
      buffer[2] === 0xbf
    ) {
      return 'utf-8-bom';
    }

    const bomlessUtf16 = detectBomlessUtf16(buffer);
    if (bomlessUtf16) return bomlessUtf16;

    const rawSampleLen = Math.min(buffer.length, TEXT_SAMPLE_WINDOW_BYTES);
    for (let i = 0; i < rawSampleLen; i++) {
      const byte = buffer[i]!;
      if (byte === 0x00) return 'binary';
      if (byte < 0x20 && !isAllowedTextControlByte(byte)) return 'binary';
      if (byte === 0x7f) return 'binary';
    }

    const safeUtf8End = trimIncompleteUtf8SampleEnd(buffer, rawSampleLen);
    try {
      UTF8_FATAL_DECODER.decode(buffer.subarray(0, safeUtf8End));
      return 'utf-8';
    } catch {
      return isPrintableWindows1252Sample(buffer.subarray(0, rawSampleLen))
        ? 'windows-1252'
        : 'binary';
    }
  },

  isTextBuffer(buffer: Buffer): boolean {
    return ArchiveTextCodec.detect(buffer) !== 'binary';
  },

  decode(buffer: Buffer): string {
    const detected = ArchiveTextCodec.detect(buffer);
    switch (detected) {
      case 'empty':
        return '';
      case 'utf-16le-bom':
        return UTF16LE_DECODER.decode(buffer.subarray(2));
      case 'utf-16be-bom':
        return UTF16BE_DECODER.decode(buffer.subarray(2));
      case 'utf-16le':
        return UTF16LE_DECODER.decode(buffer);
      case 'utf-16be':
        return UTF16BE_DECODER.decode(buffer);
      case 'utf-8-bom': {
        const body = buffer.subarray(3);
        try {
          return UTF8_FATAL_DECODER.decode(body);
        } catch {
          return WIN1252_DECODER.decode(body);
        }
      }
      case 'utf-8': {
        try {
          return UTF8_FATAL_DECODER.decode(buffer);
        } catch {
          return WIN1252_DECODER.decode(buffer);
        }
      }
      case 'windows-1252':
      case 'binary':
        return WIN1252_DECODER.decode(buffer);
    }
  },
};

export function decodeArchiveTextBuffer(buffer: Buffer): string {
  return ArchiveTextCodec.decode(buffer);
}
