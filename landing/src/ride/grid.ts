/** What every baked picture comes with: a grid laid over it, one knot of distance after the other, then a bit for each cell that holds anything. */

export function unpack(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Distances of the knots, metres. `near`: the nearest of them. */
export function depths(bytes: Uint8Array, at: number, [nx, ny]: readonly [number, number], near: number): Float32Array {
  return Float32Array.from(new Uint16Array(bytes.buffer, at, nx * ny), (v) => (near * 65535) / v);
}

/** Two triangles for each cell with something in it. */
export function faces(bytes: Uint8Array, at: number, [nx, ny]: readonly [number, number]): Uint16Array {
  const list: number[] = [];
  const bits = at + nx * ny * 2;
  for (let c = 0; c < (nx - 1) * (ny - 1); c++) {
    if (!((bytes[bits + (c >> 3)]! >> (c & 7)) & 1)) continue;
    const a = c + Math.floor(c / (nx - 1));
    list.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
  }
  return new Uint16Array(list);
}
