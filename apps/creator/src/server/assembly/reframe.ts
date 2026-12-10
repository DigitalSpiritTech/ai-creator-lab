/**
 * The 9:16 crop of a horizontal clip for a Short (PRD F14): a box as tall as the clip, 9/16 of its
 * height wide, centered on `focusX` (0 the left edge, 1 the right) and clamped inside the frame.
 * Used by the export (a reframed beat, cropped before it is scaled to 1080 x 1920) and by the
 * upscale path's local crop. Pure.
 * @packageDocumentation
 */

/** A crop box in source pixels. */
export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);

/** The 9:16 box at `focusX` in a `width` x `height` frame: full height, even sizes, never past an edge. */
export function reframeBox(width: number, height: number, focusX: number): CropBox {
  const boxWidth = Math.min(even(width), even((height * 9) / 16));
  const boxHeight = even(height);
  const center = Math.min(1, Math.max(0, focusX)) * width;
  const x = Math.round(Math.min(width - boxWidth, Math.max(0, center - boxWidth / 2)));
  return { x, y: 0, width: boxWidth, height: boxHeight };
}

/**
 * The ffmpeg crop for a reframed source. With the source size known the box is exact
 * (`crop=w:h:x:0`); otherwise the expression form keeps x inside the frame
 * (`crop=ih*9/16:ih:x=clip(focusX*iw-ow/2,0,iw-ow):y=0`).
 */
export function reframeFilter(focusX: number, size?: { width?: number; height?: number }): string {
  if (size?.width && size.height) {
    const box = reframeBox(size.width, size.height, focusX);
    return `crop=${box.width}:${box.height}:${box.x}:${box.y}`;
  }
  const focus = Math.min(1, Math.max(0, focusX)).toFixed(4);
  return `crop=w=trunc(ih*9/16/2)*2:h=trunc(ih/2)*2:x='clip(${focus}*iw-ow/2,0,iw-ow)':y=0`;
}
