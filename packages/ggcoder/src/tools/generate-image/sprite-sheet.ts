/** Frames of a sprite sheet, laid out left to right, top to bottom. */
export type SpriteGrid = {
  frames: number;
  cols: number;
  rows: number;
  /** Sheet size to ask for, so each cell keeps the requested frame shape. */
  size: string;
};

const SHEET_LONG_EDGE = 1536;

/** The most square grid that holds `frames` cells, sized for the requested frame shape. */
export function spriteGrid(frames: number, frameSize: string | undefined): SpriteGrid {
  const cols = Math.ceil(Math.sqrt(frames));
  const rows = Math.ceil(frames / cols);
  const match = frameSize ? /^(\d+)x(\d+)$/.exec(frameSize) : null;
  const frameAspect = match ? Number(match[1]) / Number(match[2]) : 1;
  // The backend caps the long:short ratio at 3:1.
  const aspect = Math.min(3, Math.max(1 / 3, (cols * frameAspect) / rows));
  const snap = (edge: number): number => Math.max(16, Math.round(edge / 16) * 16);
  const width = aspect >= 1 ? SHEET_LONG_EDGE : snap(SHEET_LONG_EDGE * aspect);
  const height = aspect >= 1 ? snap(SHEET_LONG_EDGE / aspect) : SHEET_LONG_EDGE;
  return { frames, cols, rows, size: `${width}x${height}` };
}

/** The still request that asks for every frame of the animation on one sheet. */
export function spriteSheetRequest(
  request: Record<string, unknown>,
  grid: SpriteGrid,
): Record<string, unknown> {
  const { output_format: _format, frame_count: _count, frame_duration_ms: _ms, ...still } = request;
  const spare =
    grid.cols * grid.rows > grid.frames
      ? ` Fill only the first ${grid.frames} cells; leave the rest plain background.`
      : "";
  return {
    ...still,
    size: grid.size,
    prompt:
      `A sprite sheet for a looping animation: ${grid.frames} frames in a ${grid.cols}x` +
      `${grid.rows} grid of equal cells, read left to right, top to bottom.${spare} No gaps, ` +
      "borders, gutters, labels or numbers. Every cell shares the exact same background, " +
      "framing and scale so the frames line up when played in order, and the last frame " +
      `leads smoothly back into the first.\n\nAnimation: ${String(request.prompt)}`,
  };
}

/** Cut a sprite sheet into its cells and play them as a looping GIF. */
export async function gifFromSpriteSheet(
  sheet: Buffer,
  grid: SpriteGrid,
  frameMs: number,
): Promise<Buffer | null> {
  const sharp = (await import("sharp")).default;
  const { width = 0, height = 0 } = await sharp(sheet).metadata();
  const asked = /^(\d+)x(\d+)$/.exec(grid.size);
  // A sheet whose shape is far from the one asked for was not drawn on the grid.
  if (asked) {
    const askedAspect = Number(asked[1]) / Number(asked[2]);
    const gotAspect = height > 0 ? width / height : 0;
    if (Math.abs(Math.log(gotAspect / askedAspect)) > Math.log(1.25)) return null;
  }
  const cellW = Math.floor(width / grid.cols);
  const cellH = Math.floor(height / grid.rows);
  // Crop a hair off every edge: the model often draws faint lines between cells.
  const inset = Math.max(2, Math.round(Math.min(cellW, cellH) * 0.012));
  if (cellW <= inset * 2 || cellH <= inset * 2) {
    throw new Error(`The sprite sheet (${width}x${height}) is too small to cut into frames.`);
  }
  const frames: Buffer[] = [];
  for (let i = 0; i < grid.frames; i++) {
    frames.push(
      await sharp(sheet)
        .extract({
          left: (i % grid.cols) * cellW + inset,
          top: Math.floor(i / grid.cols) * cellH + inset,
          width: cellW - inset * 2,
          height: cellH - inset * 2,
        })
        .png()
        .toBuffer(),
    );
  }
  // Identical cells mean one picture rather than frames of a motion: no animation.
  const [first, ...rest] = await Promise.all(
    frames.map((frame) =>
      sharp(frame).resize(16, 16, { fit: "fill" }).greyscale().raw().toBuffer(),
    ),
  );
  const moves = rest.some((cell) => cell.some((v, j) => Math.abs(v - (first![j] ?? 0)) > 24));
  if (!moves) return null;
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: Array<number>(grid.frames).fill(frameMs), loop: 0 })
    .toBuffer();
}
