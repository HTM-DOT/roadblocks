// Compact zero-dependency QR Code generator (Byte mode, ECC Level L, Versions 1..14)
// Used for serverless offline LAN / P2P WebRTC SDP invite codes.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGenerator(ecLen: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// Level L table: [totalCodewords, ecPerBlock, numBlocks, alignCenters]
interface VersionSpec {
  total: number;
  ec: number;
  blocks: number;
  align: number[];
}

const VERSIONS: VersionSpec[] = [
  { total: 0, ec: 0, blocks: 0, align: [] }, // 0 unused
  { total: 26, ec: 7, blocks: 1, align: [] },
  { total: 44, ec: 10, blocks: 1, align: [6, 18] },
  { total: 70, ec: 15, blocks: 1, align: [6, 22] },
  { total: 100, ec: 20, blocks: 1, align: [6, 26] },
  { total: 134, ec: 26, blocks: 1, align: [6, 30] },
  { total: 172, ec: 18, blocks: 2, align: [6, 34] },
  { total: 196, ec: 20, blocks: 2, align: [6, 22, 38] },
  { total: 242, ec: 24, blocks: 2, align: [6, 24, 42] },
  { total: 292, ec: 30, blocks: 2, align: [6, 26, 46] },
  { total: 346, ec: 18, blocks: 4, align: [6, 28, 50] },
  { total: 404, ec: 20, blocks: 4, align: [6, 30, 54] },
  { total: 466, ec: 24, blocks: 4, align: [6, 32, 58] },
  { total: 532, ec: 26, blocks: 4, align: [6, 34, 62] },
  { total: 581, ec: 30, blocks: 4, align: [6, 26, 46, 66] },
];

export interface QRMatrix {
  size: number;
  modules: Uint8Array;
}

export function encodeQR(text: string): QRMatrix {
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  for (; ver < VERSIONS.length; ver++) {
    const spec = VERSIONS[ver];
    const dataCap = spec.total - spec.ec * spec.blocks;
    const headerBytes = ver >= 10 ? 3 : 2;
    if (bytes.length + headerBytes <= dataCap) break;
  }
  if (ver >= VERSIONS.length) {
    const maxSpec = VERSIONS[VERSIONS.length - 1];
    const maxCap = maxSpec.total - maxSpec.ec * maxSpec.blocks - 3;
    throw new RangeError(
      `QR payload too large: ${bytes.length} bytes exceeds maximum capacity of ${maxCap} bytes (Version ${VERSIONS.length - 1}, ECC Level L)`
    );
  }
  const spec = VERSIONS[ver];
  const dataCap = spec.total - spec.ec * spec.blocks;
  const payload = bytes;

  // Pack bits (Mode 0100 Byte + length + data + terminator)
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, ver >= 10 ? 16 : 8);
  for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8);
  const targetBits = dataCap * 8;
  for (let i = 0; i < 4 && bits.length < targetBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataWords[i] = b;
  }
  let padIdx = 0;
  for (let i = bits.length / 8; i < dataCap; i++) {
    dataWords[i] = padIdx++ % 2 === 0 ? 0xec : 0x11;
  }

  // Split into blocks & interleave with Reed-Solomon ECC
  const shortBlockLen = Math.floor(dataCap / spec.blocks);
  const longBlocks = dataCap % spec.blocks;
  const shortBlocks = spec.blocks - longBlocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b++) {
    const len = shortBlockLen + (b >= shortBlocks ? 1 : 0);
    const blk = dataWords.subarray(offset, offset + len);
    offset += len;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, spec.ec));
  }

  const finalWords = new Uint8Array(spec.total);
  let fw = 0;
  const maxBlockLen = shortBlockLen + (longBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxBlockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      if (i < dataBlocks[b].length) finalWords[fw++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < spec.ec; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      finalWords[fw++] = ecBlocks[b][i];
    }
  }

  const size = ver * 4 + 17;
  const modules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);
  const setFunc = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y * size + x] = dark ? 1 : 0;
    isFunc[y * size + x] = 1;
  };

  // Finder patterns
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Timing patterns
  for (let i = 0; i < size; i++) {
    if (!isFunc[6 * size + i]) setFunc(i, 6, i % 2 === 0);
    if (!isFunc[i * size + 6]) setFunc(6, i, i % 2 === 0);
  }

  // Alignment patterns
  const al = spec.align;
  for (let i = 0; i < al.length; i++) {
    for (let j = 0; j < al.length; j++) {
      const cx = al[i], cy = al[j];
      if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserve format & version info (skip i === 6 to preserve timing pattern modules (8, 6) and (6, 8))
  for (let i = 0; i <= 8; i++) {
    if (i === 6) continue;
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(size - 1 - i, 8, false);
    setFunc(8, size - 1 - i, false);
  }
  setFunc(8, size - 8, true);

  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits with mask 0 ((x + y) % 2 === 0)
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunc[y * size + x]) {
          let dark = false;
          if (bitIdx < finalWords.length * 8) {
            dark = ((finalWords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          }
          bitIdx++;
          if ((x + y) % 2 === 0) dark = !dark;
          modules[y * size + x] = dark ? 1 : 0;
        }
      }
    }
  }

  // Format bits for ECC Level L (01) + Mask 0 (000) => data = 0b01000 = 8
  const fmtData = (0b01 << 3) | 0b000;
  let rem = fmtData;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const fmtBits = ((fmtData << 10) | rem) ^ 0x5412;
  for (let i = 0; i <= 5; i++) setFunc(8, i, ((fmtBits >>> i) & 1) !== 0);
  setFunc(8, 7, ((fmtBits >>> 6) & 1) !== 0);
  setFunc(8, 8, ((fmtBits >>> 7) & 1) !== 0);
  setFunc(7, 8, ((fmtBits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fmtBits >>> i) & 1) !== 0);
  for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, ((fmtBits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, ((fmtBits >>> i) & 1) !== 0);

  return { size, modules };
}

export function drawQRToCanvas(canvas: HTMLCanvasElement, text: string): void {
  const qr = encodeQR(text);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const quiet = 3;
  const total = qr.size + quiet * 2;
  const w = canvas.width;
  const scale = w / total;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, w);
  ctx.fillStyle = '#111418';
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.modules[y * qr.size + x]) {
        ctx.fillRect(
          Math.floor((x + quiet) * scale),
          Math.floor((y + quiet) * scale),
          Math.ceil(scale),
          Math.ceil(scale)
        );
      }
    }
  }
}
