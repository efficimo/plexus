/** Lecture et écriture des signaux binaires. Toute entrée incohérente lève `MalformedSignal`. */

export class MalformedSignal extends Error {
  constructor(detail: string) {
    super(`Malformed signal: ${detail}`);
    this.name = "MalformedSignal";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text);

export function fromUtf8(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new MalformedSignal("invalid text");
  }
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

export class ByteWriter {
  private readonly parts: Uint8Array[] = [];

  /** Entier non signé, gros-boutiste, sur `size` octets (6 au plus). */
  uint(value: number, size: number): this {
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** (8 * size)) {
      throw new RangeError(`${value} does not fit in ${size} byte(s)`);
    }
    const bytes = new Uint8Array(size);
    let rest = value;
    for (let i = size - 1; i >= 0; i--) {
      bytes[i] = rest % 256;
      rest = Math.floor(rest / 256);
    }
    return this.raw(bytes);
  }

  raw(bytes: Uint8Array): this {
    this.parts.push(bytes);
    return this;
  }

  /** Octets précédés de leur longueur, écrite sur `size` octets. */
  sized(bytes: Uint8Array, size: number): this {
    return this.uint(bytes.length, size).raw(bytes);
  }

  done(): Uint8Array<ArrayBuffer> {
    return concatBytes(...this.parts);
  }
}

export class ByteReader {
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  get position(): number {
    return this.offset;
  }

  raw(size: number): Uint8Array<ArrayBuffer> {
    if (this.offset + size > this.bytes.length) throw new MalformedSignal("truncated");
    const part = this.bytes.slice(this.offset, this.offset + size);
    this.offset += size;
    return part;
  }

  uint(size: number): number {
    return this.raw(size).reduce((value, byte) => value * 256 + byte, 0);
  }

  sized(size: number): Uint8Array<ArrayBuffer> {
    return this.raw(this.uint(size));
  }

  rest(): Uint8Array<ArrayBuffer> {
    return this.raw(this.bytes.length - this.offset);
  }

  end(): void {
    if (this.offset !== this.bytes.length) throw new MalformedSignal("unexpected trailing bytes");
  }
}
