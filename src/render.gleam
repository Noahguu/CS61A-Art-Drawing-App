//// Convert each shape into a list of points called a RenderPath.

import gleam/int
import gleam/list
import shape.{type Path, type Point, Bezier, Circle, Line, Point}

/// One path as canvas.mjs setDrawing consumes it (field by field): the
/// polyline, stroke colour/width, and the start and end times (in tenths of a second)
/// between which the reveal runs — so the renderer's clock needs no shape
/// knowledge.
pub type RenderPath {
  RenderPath(
    points: List(Point),
    thickness: Float,
    color: String,
    start: Float,
    end: Float,
  )
}

// ── The canvas (canvas.mjs) ───────────────────────────────────────────────────

/// Replace the drawing being animated in the page's
/// `<canvas id="animation-canvas">` element. If that element doesn't appear within
/// about 10 seconds, this logs an error to the browser console. This keeps the
/// current time, so a drawing that replaces a finished one appears complete. To
/// animate it from the start, also call reset_clock.
@external(javascript, "./canvas.mjs", "setDrawing")
pub fn set_drawing(paths: List(RenderPath)) -> Nil

/// Set the animation's speed, as a multiple of its normal speed: 1.0 is normal and
/// is where it starts, 0.0 pauses, and a negative rate plays it backward.
/// Time stops at the start of the drawing and when its last path finishes, so
/// playing a finished drawing again takes a call to reset_clock.
@external(javascript, "./canvas.mjs", "setSpeed")
pub fn set_speed(rate: Float) -> Nil

/// Jump the animation back to its start, where the canvas is empty.
@external(javascript, "./canvas.mjs", "resetClock")
pub fn reset_clock() -> Nil

/// Active paint colour for canvas clicks: a CSS hex string, `"__erase__"` to
/// erase a region, or `""` to turn painting off.
@external(javascript, "./canvas.mjs", "setPaintColor")
pub fn set_paint_color(color: String) -> Nil

/// Clear every flood-fill seed (used by Reset / switching drawings).
@external(javascript, "./canvas.mjs", "clearFills")
pub fn clear_fills() -> Nil

/// Current fill seeds as a JSON array of `{ x, y, color }`.
@external(javascript, "./canvas.mjs", "getFillsJson")
pub fn get_fills_json() -> String

/// Replace fill seeds from a JSON array. `animate` staggers them on load.
@external(javascript, "./canvas.mjs", "setFillsJson")
pub fn set_fills_json(seeds_json: String, animate: Bool) -> Nil

/// Callback whenever the user changes fills; argument is fills JSON.
@external(javascript, "./canvas.mjs", "setOnFillsChangedJson")
pub fn set_on_fills_changed(callback: fn(String) -> Nil) -> Nil

/// Sketch tool: `"line"`, `"circle"`, `"bezier"`, or `"paint"`.
@external(javascript, "./canvas.mjs", "setDrawTool")
pub fn set_draw_tool(tool: String) -> Nil

/// Callback receiving a `Path(...)` source snippet after a drag completes.
@external(javascript, "./canvas.mjs", "setOnShapeDrawn")
pub fn set_on_shape_drawn(callback: fn(String) -> Nil) -> Nil

/// Callback for the stroke-eraser tool: world coordinates of the click.
@external(javascript, "./canvas.mjs", "setOnEraseStroke")
pub fn set_on_erase_stroke(callback: fn(Float, Float) -> Nil) -> Nil

/// Jump the reveal clock to the end of the current drawing.
@external(javascript, "./canvas.mjs", "jumpClockToEnd")
pub fn jump_clock_to_end() -> Nil

@external(javascript, "./sketch_ffi.mjs", "appendDrawPath")
pub fn append_draw_path(source: String, path_expr: String) -> String

/// Remove a Path literal near (wx, wy) if one is within threshold; otherwise
/// returns `source` unchanged.
@external(javascript, "./sketch_ffi.mjs", "erasePathNear")
pub fn erase_path_near(
  source: String,
  wx: Float,
  wy: Float,
  threshold: Float,
) -> String

@external(javascript, "./math_ffi.mjs", "sin")
fn sin(x: Float) -> Float

@external(javascript, "./math_ffi.mjs", "cos")
fn cos(x: Float) -> Float

/// How many segments to use when turning a circle or Bézier into a polyline.
const curve_segments = 48

pub fn render_path(path: Path, color: String) -> RenderPath {
  case path.shape {
    Line(a, b) ->
      RenderPath([a, b], path.thickness, color, path.start, path.end)
    Circle(center, radius) ->
      RenderPath(
        circle_points(center, radius),
        path.thickness,
        color,
        path.start,
        path.end,
      )
    Bezier(start, control, end) ->
      RenderPath(
        bezier_points(start, control, end),
        path.thickness,
        color,
        path.start,
        path.end,
      )
  }
}

fn circle_points(center: Point, radius: Float) -> List(Point) {
  let two_pi = 2.0 *. 3.141592653589793
  // Inclusive of the closing point so the polyline returns to the start.
  sample_indices(0, curve_segments)
  |> list.map(fn(i) {
    let t = int.to_float(i) /. int.to_float(curve_segments)
    let angle = t *. two_pi
    Point(center.x +. radius *. cos(angle), center.y +. radius *. sin(angle))
  })
}

fn bezier_points(start: Point, control: Point, end: Point) -> List(Point) {
  sample_indices(0, curve_segments)
  |> list.map(fn(i) {
    let t = int.to_float(i) /. int.to_float(curve_segments)
    quadratic_bezier(start, control, end, t)
  })
}

fn sample_indices(from: Int, to: Int) -> List(Int) {
  case from > to {
    True -> []
    False -> [from, ..sample_indices(from + 1, to)]
  }
}

fn quadratic_bezier(p0: Point, p1: Point, p2: Point, t: Float) -> Point {
  let u = 1.0 -. t
  let uu = u *. u
  let tt = t *. t
  let ut2 = 2.0 *. u *. t
  Point(
    uu *. p0.x +. ut2 *. p1.x +. tt *. p2.x,
    uu *. p0.y +. ut2 *. p1.y +. tt *. p2.y,
  )
}
