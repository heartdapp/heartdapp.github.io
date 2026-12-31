/**
 * Geometry for the ConnectKit QR renderer.
 *
 * Used by the QR view in `src/vendor/connectkit/index.js`.
 *
 * The vendored component maps these descriptors straight to SVG elements; it
 * owns no geometry of its own. Every number here is in SVG user units unless
 * its name says modules.
 *
 * STYLE (2026-09-06): data modules are full-diameter circles and the three
 * finder patterns are rounded glyphs, following the renderer Uniswap ships in
 * `packages/ui/src/components/QRCode/QRCode.tsx`. Two notes on why this is not
 * a return to the pre-fix circles:
 *
 *   - The old renderer drew radius `cellSize / 3`, so a dot covered 2/3 of its
 *     cell width and about 35% of its area, leaving every module ringed by
 *     background. These are radius `cellSize / 2`: neighbouring dots are
 *     tangent, coverage is pi/4 (78.5%), and a run of adjacent modules reads as
 *     one continuous bar through its middle, which is where a decoder samples.
 *   - The finder proportions are ISO/IEC 18004 exact (a 1-module ring, a 3x3
 *     pupil inset by 2 modules) rather than eyeballed, so the 1:1:3:1:1 run
 *     ratio a decoder locates the symbol by is preserved. Only the corner radii
 *     are decorative.
 */

/** ISO/IEC 18004 requires a 4-module light border on every side of a symbol. */
export const QUIET_ZONE_MODULES = 4;

/**
 * Fraction of the *container* width taken by the centered wallet logo overlay.
 * Mirrors `LogoIcon`'s `width: 28%` in the vendored stylesheet; the cleared
 * square is derived from it so the two cannot drift apart.
 */
export const CENTER_LOGO_FRACTION = 0.28;

/** A finder pattern occupies a 7x7 block at three corners of the symbol. */
export const FINDER_MODULES = 7;

/** Thickness of the finder's outer ring. Fixed at 1 module by the spec. */
export const FINDER_RING_MODULES = 1;

/** The finder's dark centre: a 3x3 block inset 2 modules. Fixed by the spec. */
export const FINDER_PUPIL_MODULES = 3;
export const FINDER_PUPIL_INSET_MODULES = 2;

/**
 * Decorative corner radii, in modules. These are the only free parameters in
 * the finder geometry; everything else above is spec.
 */
export const FINDER_OUTER_RADIUS_MODULES = 2;
export const FINDER_PUPIL_RADIUS_MODULES = 1;

/**
 * Dot radius as a fraction of the cell. 0.5 makes neighbouring dots tangent;
 * anything less reintroduces the background rings the pre-fix renderer had.
 */
export const DOT_RADIUS_FRACTION = 0.5;

/** One drawn data module. `row`/`col` are kept so tests can pin placement. */
export interface QrDot {
  row: number;
  col: number;
  cx: number;
  cy: number;
}

/** One finder pattern, as a rounded ring plus a rounded pupil. */
export interface QrEye {
  /** Top-left of the 7x7 block. */
  x: number;
  y: number;
  /** Edge length of the 7x7 block. */
  size: number;
  /** Ring thickness (1 module). */
  thickness: number;
  /** Corner radius of the ring's outer edge. */
  outerRadius: number;
  /** Corner radius of the ring's inner edge, kept concentric with the outer. */
  innerRadius: number;
  pupilX: number;
  pupilY: number;
  pupilSize: number;
  pupilRadius: number;
}

export interface QrLayout {
  /** Edge length of the square viewBox, in user units. */
  size: number;
  /** Side of one module, in user units. */
  cellSize: number;
  /** Distance from the viewBox edge to the symbol, in user units. */
  quietOffset: number;
  /** Width of the cleared center square, in modules (0 when no logo). */
  clearArenaSize: number;
  /** Radius of a data dot, in user units. */
  dotRadius: number;
  /** Every drawn data module. Excludes finder blocks and the cleared centre. */
  dots: QrDot[];
  /** The three finder patterns: top-left, top-right, bottom-left. */
  eyes: QrEye[];
}

/**
 * `matrix[row][col]` — row-major, matching the `qrcode` package's BitMatrix
 * (`get(row, col) => data[row * size + col]`).
 */
export type QrMatrix = ArrayLike<ArrayLike<number | boolean>>;

/**
 * Chunk a `qrcode` BitMatrix's flat `modules.data` into row-major rows.
 */
export function toRows(data: ArrayLike<number>): number[][] {
  const flat = Array.prototype.slice.call(data, 0) as number[];
  const size = Math.sqrt(flat.length);
  if (!Number.isInteger(size)) {
    throw new Error(`QR module data is not square: ${flat.length} entries`);
  }
  const rows: number[][] = [];
  for (let i = 0; i < size; i++) {
    rows.push(flat.slice(i * size, (i + 1) * size));
  }
  return rows;
}

/**
 * Build the drawable geometry for a QR symbol.
 *
 * @param matrix row-major module matrix
 * @param size   edge length of the SVG viewBox, in user units
 * @param hasCenterLogo whether a logo is overlaid on the symbol's center, in
 *   which case the modules beneath it are cleared rather than drawn under an
 *   opaque box
 */
export function buildQrLayout(
  matrix: QrMatrix,
  size: number,
  hasCenterLogo: boolean,
): QrLayout {
  const moduleCount = matrix.length;
  const span = moduleCount + QUIET_ZONE_MODULES * 2;
  const cellSize = size / span;
  const quietOffset = cellSize * QUIET_ZONE_MODULES;
  const dotRadius = cellSize * DOT_RADIUS_FRACTION;

  // Finder patterns are drawn as one rounded glyph each rather than as
  // individual modules. Their three positions (top-left, top-right,
  // bottom-left) are invariant under transposition, which is why the
  // pre-fix transposed renderer still detected but often failed to decode.
  const thickness = cellSize * FINDER_RING_MODULES;
  const outerRadius = cellSize * FINDER_OUTER_RADIUS_MODULES;
  const eyes: QrEye[] = [
    { col: 0, row: 0 },
    { col: 1, row: 0 },
    { col: 0, row: 1 },
  ].map(({ col, row }) => {
    const x = quietOffset + (moduleCount - FINDER_MODULES) * cellSize * col;
    const y = quietOffset + (moduleCount - FINDER_MODULES) * cellSize * row;
    return {
      x,
      y,
      size: cellSize * FINDER_MODULES,
      thickness,
      outerRadius,
      // Concentric with the outer edge, so the ring keeps an even width all
      // the way round instead of thinning at the corners.
      innerRadius: Math.max(0, outerRadius - thickness),
      pupilX: x + cellSize * FINDER_PUPIL_INSET_MODULES,
      pupilY: y + cellSize * FINDER_PUPIL_INSET_MODULES,
      pupilSize: cellSize * FINDER_PUPIL_MODULES,
      pupilRadius: cellSize * FINDER_PUPIL_RADIUS_MODULES,
    };
  });

  // The cleared square tracks the logo overlay's CSS width so the two cannot
  // drift; +2 modules of bleed covers the overlay's antialiased edge.
  const clearArenaSize = hasCenterLogo
    ? Math.ceil(span * CENTER_LOGO_FRACTION) + 2
    : 0;
  const middleStart = moduleCount / 2 - clearArenaSize / 2;
  const middleEnd = moduleCount / 2 + clearArenaSize / 2 - 1;

  const dots: QrDot[] = [];
  for (let row = 0; row < moduleCount; row++) {
    for (let col = 0; col < moduleCount; col++) {
      if (!matrix[row]?.[col]) continue;

      // Skip the three finder patterns; they are drawn as glyphs above.
      const inFinder =
        (row < FINDER_MODULES && col < FINDER_MODULES) ||
        (row > moduleCount - 8 && col < FINDER_MODULES) ||
        (row < FINDER_MODULES && col > moduleCount - 8);
      if (inFinder) continue;

      if (
        clearArenaSize > 0 &&
        row > middleStart &&
        row < middleEnd &&
        col > middleStart &&
        col < middleEnd
      ) {
        continue;
      }

      // `col` drives the horizontal axis and `row` the vertical. The stock
      // renderer had these swapped, reflecting the symbol across its main
      // diagonal.
      dots.push({
        row,
        col,
        cx: quietOffset + col * cellSize + cellSize / 2,
        cy: quietOffset + row * cellSize + cellSize / 2,
      });
    }
  }

  return { size, cellSize, quietOffset, clearArenaSize, dotRadius, dots, eyes };
}

/** Trim float noise out of emitted path data. */
function n(value: number): string {
  return Number(value.toFixed(3)).toString();
}

/**
 * A rounded rectangle as a closed subpath, drawn clockwise.
 */
function roundedRect(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): string {
  const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
  if (r === 0) {
    return `M${n(x)} ${n(y)}H${n(x + width)}V${n(y + height)}H${n(x)}Z`;
  }
  return (
    `M${n(x + r)} ${n(y)}` +
    `H${n(x + width - r)}` +
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + width)} ${n(y + r)}` +
    `V${n(y + height - r)}` +
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + width - r)} ${n(y + height)}` +
    `H${n(x + r)}` +
    `A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + height - r)}` +
    `V${n(y + r)}` +
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}` +
    `Z`
  );
}

/**
 * Every data module as one path of circles.
 *
 * One path rather than one element per module: a version 12 symbol at ECL Q has
 * roughly a thousand dark modules, and a thousand `<circle>` nodes is a
 * thousand layout objects for the browser to keep alive behind an animated
 * modal.
 */
export function qrDotsPath(layout: QrLayout): string {
  const r = layout.dotRadius;
  let path = "";
  for (const { cx, cy } of layout.dots) {
    // Two half-circle arcs, which is the shortest portable circle subpath.
    path +=
      `M${n(cx - r)} ${n(cy)}` +
      `A${n(r)} ${n(r)} 0 1 0 ${n(cx + r)} ${n(cy)}` +
      `A${n(r)} ${n(r)} 0 1 0 ${n(cx - r)} ${n(cy)}` +
      `Z`;
  }
  return path;
}

/**
 * A finder pattern's two paths. The ring is a rounded square with a rounded
 * square hole, so it must be filled with `fill-rule: evenodd`.
 */
export function qrEyePaths(eye: QrEye): { ring: string; pupil: string } {
  const inner = roundedRect(
    eye.x + eye.thickness,
    eye.y + eye.thickness,
    eye.size - eye.thickness * 2,
    eye.size - eye.thickness * 2,
    eye.innerRadius,
  );
  return {
    ring:
      roundedRect(eye.x, eye.y, eye.size, eye.size, eye.outerRadius) + inner,
    pupil: roundedRect(
      eye.pupilX,
      eye.pupilY,
      eye.pupilSize,
      eye.pupilSize,
      eye.pupilRadius,
    ),
  };
}
