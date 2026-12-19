// Scope the inherited property to controls that stay the same size on screen.
// Setting it on the stage invalidates every SVG path and preview on each zoom.
export function zoomStyle(scale: number) {
  return { '--canvas-inverse-zoom': 1 / scale }
}
