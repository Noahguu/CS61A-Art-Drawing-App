//// Animator -- an application for program-generated drawings.

import builtins
import data
import drawing
import editor
import errors
import examples
import gleam/float
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import lustre
import lustre/attribute as attr
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/element/keyed
import lustre/event
import parser
import render
import shape.{type Path}

/// Your app's public address, once you've deployed it in Problem 13, such as
/// "https://your-username.github.io/animator/".
pub const public_url = "https://Noahguu.github.io/CS61A-Art-Drawing-App/"

/// Set to True if you would like your app's URL included in the course gallery.
pub const include_app_in_gallery = False

/// A link to your video from Problem 14, which anyone with the link can watch.
pub const video_url = ""

/// Set to True if you would like your video included in the course gallery.
pub const include_video_in_gallery = False

/// Sentinel value for the "New drawing…" option in the drawings menu.
const new_drawing_value = "__new__"

/// Fresh starter source for a newly named drawing.
const blank_drawing = "fn draw(shape_slider: Int) -> List(Path) {
  []
}
"

/// Stroke colour for animated paths.
const path_color = "#e8d8b0"

/// Sentinel paint mode that clears a clicked region instead of filling it.
const erase_color = "__erase__"

/// Default selected swatch when the app opens.
const default_paint_color = "#e85d4c"

/// Canvas interaction mode: paint fills, or drag-to-draw a shape into code.
const tool_paint = "paint"
const tool_line = "line"
const tool_circle = "circle"
const tool_bezier = "bezier"
/// Click near a Path(...) stroke in the draw list to remove it from source.
const tool_erase_stroke = "erase_stroke"

const default_draw_tool = tool_paint

/// How close a click must be to a stroke (world units) to erase it.
const erase_stroke_threshold = 28.0

/// Palette swatches shown in the top-right of the canvas (hex colours).
const palette_colors = [
  "#e85d4c", "#f0a202", "#f5e663", "#7dcfb6", "#3bceac", "#14919b",
  "#0b6e4f", "#5c6bc0", "#9b59b6", "#f7f3e3", "#a67c52",
]

/// shape_slider range is [0, 100]; start in the middle.
const default_shape_slider = 50

/// Speed slider sits at 0.0 (paused). Moving toward either end plays faster
/// (positive = forward, negative = reverse).
const default_speed = 0.0

// ── Model ──────────────────────────────────────────────────────────────────────

pub type Model {
  Model(
    // The code in the editor.
    source: String,
    // Whether the code editor is shown.
    code_open: Bool,
    // Parse/eval error to show over the canvas; None while the drawing is valid.
    error: Option(String),
    // Value passed into draw as shape_slider (also used for thickness in the demo).
    shape_slider: Int,
    // Speed slider position: 0.0 is paused; ± ends play faster.
    speed: Float,
    // Whether the animation is currently playing.
    playing: Bool,
    // Saved drawings (source + fills), starting from examples.all.
    drawings: List(data.SavedDrawing),
    // Name of the drawing currently selected in the drop-down.
    current_drawing: String,
    // Bumped when the library membership changes so the <select> remounts
    // cleanly (avoids spurious change events when an option is removed).
    menu_epoch: Int,
    // Selected palette colour, or `erase_color` for the eraser.
    paint_color: String,
    // `"paint"` | `"line"` | `"circle"` | `"bezier"` | `"erase_stroke"`.
    draw_tool: String,
  )
}

pub type Msg {
  SetCode(String)
  SetShapeSlider(Int)
  SetSpeed(Float)
  // User picked an entry in the drawings menu (name, or new_drawing_value).
  SelectDrawing(String)
  // Result of data.prompt_drawing_name after choosing "New drawing…".
  ConfirmNewDrawing(String)
  // User clicked the delete button beside the drawings menu.
  RequestDeleteDrawing
  // User confirmed deleting the current drawing.
  ConfirmDeleteDrawing
  // Toggle start/stop playback.
  TogglePlay
  // Jump the animation clock back to the start.
  ResetPlayback
  // User picked a palette swatch (hex) or the erase tool.
  SetPaintColor(String)
  // User picked a canvas tool (paint / line / circle / bezier).
  SetDrawTool(String)
  // Drag-to-draw produced a Path(...) expression to insert into source.
  AppendDrawnPath(String)
  // Stroke-eraser tool clicked at world (x, y).
  EraseStrokeAt(Float, Float)
  // Canvas paint/erase-fill changed; JSON array of {x,y,color}.
  SetFillsJson(String)

  // Layout controls
  ToggleCode
}

// ── Init ───────────────────────────────────────────────────────────────────────

/// Persist the drawings library under one localStorage key.
fn persist(model: Model) -> Effect(Msg) {
  effect.from(fn(_dispatch) {
    data.save_library(model.current_drawing, model.drawings)
  })
}

/// Push saved fills onto the canvas (`animate` = staggered colour reveal).
fn load_fills(fills: List(data.FillSeed), animate: Bool) -> Effect(Msg) {
  effect.from(fn(_dispatch) {
    render.set_fills_json(data.fills_to_json(fills), animate)
  })
}

pub fn init(_flags: Nil) -> #(Model, Effect(Msg)) {
  let #(stored_current, drawings) = data.load_library(examples.all)
  let #(current, source, fills) = data.resolve(stored_current, drawings)
  #(
    Model(
      source: source,
      code_open: True,
      error: None,
      shape_slider: default_shape_slider,
      speed: default_speed,
      playing: False,
      drawings: drawings,
      current_drawing: current,
      menu_epoch: 0,
      paint_color: default_paint_color,
      draw_tool: default_draw_tool,
    ),
    // Mount CodeMirror with the saved (or seeded) source, then animate it.
    effect.batch([
      editor.mount(source, SetCode),
      effect.from(fn(dispatch) { dispatch(SetCode(source)) }),
      sync_paint_color(default_paint_color),
      sync_draw_tool(default_draw_tool),
      bind_canvas_callbacks(),
      load_fills(fills, True),
    ]),
  )
}

fn sync_paint_color(color: String) -> Effect(Msg) {
  effect.from(fn(_dispatch) { render.set_paint_color(color) })
}

fn sync_draw_tool(tool: String) -> Effect(Msg) {
  effect.from(fn(_dispatch) { render.set_draw_tool(tool) })
}

fn bind_canvas_callbacks() -> Effect(Msg) {
  effect.from(fn(dispatch) {
    render.set_on_shape_drawn(fn(expr) { dispatch(AppendDrawnPath(expr)) })
    render.set_on_erase_stroke(fn(x, y) { dispatch(EraseStrokeAt(x, y)) })
    render.set_on_fills_changed(fn(json) { dispatch(SetFillsJson(json)) })
  })
}

/// Push new source into the editor, canvas, library, and keep the clock at end.
fn apply_source_edit(model: Model, source: String) -> #(Model, Effect(Msg)) {
  let drawings =
    data.put_source(model.drawings, model.current_drawing, source)
  let model = Model(..model, drawings: drawings, source: source)
  let #(model, anim) = refresh_from_source(model, source, False)
  #(
    model,
    effect.batch([
      editor.set_text(source),
      anim,
      effect.from(fn(_dispatch) { render.jump_clock_to_end() }),
      persist(model),
    ]),
  )
}

fn clear_canvas_fills() -> Effect(Msg) {
  effect.from(fn(_dispatch) { render.clear_fills() })
}

// Parse and evaluate a draw function at the given shape-slider value, returning
// the rendered paths on success, or a human-readable message on failure.
fn run_source(shape_slider: Int, source: String) -> Result(List(Path), String) {
  case parser.parse_program(source, builtins.global_frame()) {
    Error(msg) -> Error(msg)
    Ok(program) ->
      drawing.try_draw(shape_slider, program)
      // Convert Error(EvalError) to Error(String) with a useful error message.
      |> result.map_error(errors.error_message)
  }
}

/// HTML range inputs often yield "2" / "-2" without a decimal; Gleam's
/// float.parse rejects those, so fall back to int.parse.
fn parse_speed(raw: String) -> Result(Float, Nil) {
  case float.parse(raw) {
    Ok(n) -> Ok(n)
    Error(Nil) ->
      case int.parse(raw) {
        Ok(n) -> Ok(int.to_float(n))
        Error(Nil) -> Error(Nil)
      }
  }
}

/// Canvas rate while playing: slider value, or 1.0 if the slider is centered.
fn playing_rate(speed: Float) -> Float {
  case speed == 0.0 {
    True -> 1.0
    False -> speed
  }
}

/// Rate to send to the canvas given whether we are playing.
fn canvas_rate(playing: Bool, speed: Float) -> Float {
  case playing {
    True -> playing_rate(speed)
    False -> 0.0
  }
}

/// Push paths to the canvas and apply the current play/pause rate. When
/// `restart` is True, the clock jumps to 0 so a new drawing animates from the start.
fn push_drawing(
  paths: List(Path),
  playing: Bool,
  speed: Float,
  restart: Bool,
) -> Effect(Msg) {
  effect.from(fn(_dispatch) {
    let drawings =
      list.map(paths, fn(path) { render.render_path(path, path_color) })
    render.set_drawing(drawings)
    case restart {
      True -> render.reset_clock()
      False -> Nil
    }
    render.set_speed(canvas_rate(playing, speed))
  })
}

fn apply_rate(rate: Float) -> Effect(Msg) {
  effect.from(fn(_dispatch) { render.set_speed(rate) })
}

fn refresh_from_source(
  model: Model,
  source: String,
  restart: Bool,
) -> #(Model, Effect(Msg)) {
  case run_source(model.shape_slider, source) {
    Ok(paths) -> #(
      Model(..model, error: None, source: source),
      push_drawing(paths, model.playing, model.speed, restart),
    )
    Error(msg) -> #(
      Model(..model, error: Some(msg), source: source),
      effect.none(),
    )
  }
}

// ── Update ─────────────────────────────────────────────────────────────────────

/// Load `source` into the editor via CodeMirror and animate it as `name`,
/// restoring that drawing's saved fills with a short colour reveal.
fn open_drawing(
  model: Model,
  name: String,
  source: String,
  fills: List(data.FillSeed),
) -> #(Model, Effect(Msg)) {
  let model = Model(..model, current_drawing: name, source: source)
  let #(model, anim) = refresh_from_source(model, source, True)
  #(
    model,
    effect.batch([
      editor.mount(source, SetCode),
      anim,
      load_fills(fills, True),
      persist(model),
    ]),
  )
}

pub fn update(model: Model, msg: Msg) -> #(Model, Effect(Msg)) {
  case msg {
    ToggleCode -> #(Model(..model, code_open: !model.code_open), effect.none())

    // After each keystroke, update the library entry, animate, and persist.
    SetCode(text) -> {
      let drawings =
        data.put_source(model.drawings, model.current_drawing, text)
      let model = Model(..model, drawings: drawings)
      let #(model, anim) = refresh_from_source(model, text, True)
      #(model, effect.batch([anim, persist(model)]))
    }

    // Shape slider: re-run draw with the new value, keeping the clock so paths
    // are added or removed in place instead of replaying the whole drawing.
    SetShapeSlider(value) -> {
      let model = Model(..model, shape_slider: value)
      refresh_from_source(model, model.source, False)
    }

    // Always push the slider value to the canvas (autograder checks this).
    SetSpeed(value) -> #(
      Model(..model, speed: value, playing: value != 0.0),
      apply_rate(value),
    )

    TogglePlay ->
      case model.playing {
        True -> #(
          Model(..model, playing: False),
          apply_rate(0.0),
        )
        False -> {
          // Centered slider → start at normal speed (1.0) and nudge the slider.
          let speed = playing_rate(model.speed)
          #(
            Model(..model, playing: True, speed: speed),
            apply_rate(speed),
          )
        }
      }

    ResetPlayback -> {
      let drawings =
        data.put_fills(model.drawings, model.current_drawing, [])
      let model =
        Model(
          ..model,
          drawings: drawings,
          shape_slider: default_shape_slider,
          speed: default_speed,
          playing: False,
        )
      let #(model, redraw) = refresh_from_source(model, model.source, True)
      #(
        model,
        effect.batch([
          redraw,
          apply_rate(0.0),
          clear_canvas_fills(),
          persist(model),
        ]),
      )
    }

    SetFillsJson(json) -> {
      let fills = data.fills_from_json(json)
      let drawings =
        data.put_fills(model.drawings, model.current_drawing, fills)
      let model = Model(..model, drawings: drawings)
      #(model, persist(model))
    }

    SetPaintColor(color) -> #(
      Model(..model, paint_color: color, draw_tool: tool_paint),
      effect.batch([sync_paint_color(color), sync_draw_tool(tool_paint)]),
    )

    SetDrawTool(tool) -> #(
      Model(..model, draw_tool: tool),
      sync_draw_tool(tool),
    )

    AppendDrawnPath(expr) ->
      apply_source_edit(model, render.append_draw_path(model.source, expr))

    EraseStrokeAt(x, y) -> {
      let source =
        render.erase_path_near(
          model.source,
          x,
          y,
          erase_stroke_threshold,
        )
      case source == model.source {
        True -> #(model, effect.none())
        False -> apply_source_edit(model, source)
      }
    }

    SelectDrawing(name) ->
      case name == new_drawing_value {
        True -> #(
          model,
          effect.from(fn(dispatch) {
            dispatch(ConfirmNewDrawing(data.prompt_drawing_name()))
          }),
        )
        False ->
          case data.find_drawing(model.drawings, name) {
            Ok(data.SavedDrawing(n, source, fills)) ->
              open_drawing(model, n, source, fills)
            Error(Nil) -> #(model, effect.none())
          }
      }

    // Empty string means the user cancelled or left the name blank.
    // Re-render so the <select> snaps back off "New drawing…".
    ConfirmNewDrawing("") -> #(model, effect.none())

    ConfirmNewDrawing(name) ->
      case data.find_drawing(model.drawings, name) {
        // Name already exists: open that drawing.
        Ok(data.SavedDrawing(n, source, fills)) ->
          open_drawing(model, n, source, fills)
        // Brand-new name: blank editor, select it in the menu, persist.
        Error(Nil) -> {
          let drawings =
            list.append(model.drawings, [
              data.SavedDrawing(name, blank_drawing, []),
            ])
          let model =
            Model(
              ..model,
              drawings: drawings,
              menu_epoch: model.menu_epoch + 1,
            )
          open_drawing(model, name, blank_drawing, [])
        }
      }

    RequestDeleteDrawing -> #(
      model,
      effect.from(fn(dispatch) {
        case data.confirm_delete_drawing(model.current_drawing) {
          True -> dispatch(ConfirmDeleteDrawing)
          False -> Nil
        }
      }),
    )

    ConfirmDeleteDrawing -> {
      let remaining =
        list.filter(model.drawings, fn(entry) {
          entry.name != model.current_drawing
        })
      // If nothing is left, start a fresh blank drawing so the app stays usable.
      let #(drawings, name, source, fills) = case remaining {
        [data.SavedDrawing(name, source, fills), ..] -> #(
          remaining,
          name,
          source,
          fills,
        )
        [] -> #(
          [data.SavedDrawing("untitled", blank_drawing, [])],
          "untitled",
          blank_drawing,
          [],
        )
      }
      let model =
        Model(..model, drawings: drawings, menu_epoch: model.menu_epoch + 1)
      open_drawing(model, name, source, fills)
    }
  }
}

// ── View ──────────────────────────────────────────────────────────────────
//
// Two side-by-side panes: the code editor on the left and its rendered output on
// the right. The code column can be hidden to expand the right pane.

pub fn view(model: Model) -> Element(Msg) {
  let app_class = case model.code_open {
    True -> "app"
    False -> "app code-hidden"
  }
  // The code column still exists even when hidden (CSS collapses it) so the
  // mounted CodeMirror editor keeps its state across show/hide.
  html.div([attr.class(app_class)], [
    html.div([attr.class("code-col")], [
      editor.view_panel(ToggleCode, view_drawing_menu(model)),
    ]),
    view_anim(model),
  ])
}

fn view_drawing_menu(model: Model) -> Element(Msg) {
  let options =
    list.map(model.drawings, fn(entry) {
      let name = entry.name
      let selected = name == model.current_drawing
      html.option(
        [attr.value(name), attr.selected(selected)],
        name,
      )
    })
  let select =
    html.select(
      [
        attr.class("drawing-select"),
        attr.attribute("data-test-id", "drawing-select"),
        attr.value(model.current_drawing),
        event.on_change(SelectDrawing),
      ],
      list.append(options, [
        html.option(
          [attr.value(new_drawing_value), attr.selected(False)],
          "New drawing…",
        ),
      ]),
    )
  let delete_btn =
    html.button(
      [
        attr.class("icon-btn drawing-delete"),
        attr.attribute("title", "Delete current drawing"),
        attr.type_("button"),
        event.on_click(RequestDeleteDrawing),
      ],
      [html.text("×")],
    )
  // Remount the <select> whenever the library changes so removing an option
  // cannot fire a stray change event that desyncs the menu from the editor.
  keyed.div([attr.class("drawing-menu")], [
    #(
      int.to_string(model.menu_epoch) <> ":" <> model.current_drawing,
      select,
    ),
    #("delete", delete_btn),
  ])
}

fn view_anim(model: Model) -> Element(Msg) {
  html.div([attr.class("canvas-area")], [
    view_reveal_code(model),
    html.canvas([attr.id("animation-canvas"), attr.class("canvas")]),
    view_draw_tools(model),
    view_palette(model),
    view_error(model.error),
    view_sliders(model),
  ])
}

fn tool_button(model: Model, tool: String, label: String) -> Element(Msg) {
  let selected = model.draw_tool == tool
  let class = case selected {
    True -> "tool-btn selected"
    False -> "tool-btn"
  }
  html.button(
    [
      attr.class(class),
      attr.type_("button"),
      attr.attribute("title", label),
      attr.attribute("aria-label", label),
      event.on_click(SetDrawTool(tool)),
    ],
    [html.text(label)],
  )
}

fn view_draw_tools(model: Model) -> Element(Msg) {
  // Starts hidden; canvas.mjs shows it once the line art has fully revealed.
  html.div(
    [
      attr.class("draw-tools draw-tools-waiting"),
      attr.attribute("title", "Draw tools"),
    ],
    [
      tool_button(model, tool_line, "Line"),
      tool_button(model, tool_circle, "Circle"),
      tool_button(model, tool_bezier, "Curve"),
      tool_button(model, tool_erase_stroke, "Erase"),
    ],
  )
}

fn view_palette(model: Model) -> Element(Msg) {
  let swatches =
    list.map(palette_colors, fn(color) {
      let selected = model.paint_color == color
      let class = case selected {
        True -> "palette-swatch selected"
        False -> "palette-swatch"
      }
      html.button(
        [
          attr.class(class),
          attr.type_("button"),
          attr.attribute("title", color),
          attr.attribute("aria-label", "Paint " <> color),
          attr.style("background-color", color),
          event.on_click(SetPaintColor(color)),
        ],
        [],
      )
    })
  let erase_selected = model.paint_color == erase_color
  let erase_class = case erase_selected {
    True -> "palette-swatch palette-erase selected"
    False -> "palette-swatch palette-erase"
  }
  // Starts hidden (`palette-waiting`); canvas.mjs removes that class once the
  // line art has fully revealed so painting is only offered when it works.
  html.div(
    [
      attr.class("palette palette-waiting"),
      attr.attribute("title", "Paint palette"),
    ],
    [
      html.div(
        [attr.class("palette-swatches")],
        list.append(swatches, [
          html.button(
            [
              attr.class(erase_class),
              attr.type_("button"),
              attr.attribute("title", "Erase fill"),
              attr.attribute("aria-label", "Erase fill"),
              event.on_click(SetPaintColor(erase_color)),
            ],
            [html.text("⌫")],
          ),
        ]),
      ),
    ],
  )
}

fn view_error(error: Option(String)) -> Element(Msg) {
  case error {
    None -> element.none()
    Some(msg) ->
      html.pre([attr.class("error-banner")], [html.text(msg)])
  }
}

fn view_sliders(model: Model) -> Element(Msg) {
  let play_label = case model.playing {
    True -> "Stop"
    False -> "Start"
  }
  html.div([attr.class("sliders")], [
    html.div([attr.class("playback-btns")], [
      html.button(
        [
          attr.class("icon-btn playback-btn"),
          attr.type_("button"),
          attr.attribute("title", play_label),
          event.on_click(TogglePlay),
        ],
        [html.text(play_label)],
      ),
      html.button(
        [
          attr.class("icon-btn playback-btn"),
          attr.type_("button"),
          attr.attribute("title", "Reset"),
          event.on_click(ResetPlayback),
        ],
        [html.text("Reset")],
      ),
    ]),
    html.div([attr.class("slider-stack")], [
      html.label([attr.class("slider-row slider-shape")], [
        html.span([attr.class("slider-label")], [html.text("Shape")]),
        html.input([
          attr.type_("range"),
          attr.min("0"),
          attr.max("100"),
          attr.step("1"),
          attr.value(int.to_string(model.shape_slider)),
          attr.attribute("data-test-id", "shape-slider"),
          attr.attribute("title", "Shape slider (passed to draw as shape_slider)"),
          event.on_input(fn(raw) {
            case int.parse(raw) {
              Ok(n) -> SetShapeSlider(n)
              Error(Nil) -> SetShapeSlider(model.shape_slider)
            }
          }),
        ]),
      ]),
      html.label([attr.class("slider-row slider-speed")], [
        html.span([attr.class("slider-label")], [html.text("Speed")]),
        html.input([
          attr.type_("range"),
          attr.min("-2"),
          attr.max("2"),
          attr.step("0.05"),
          attr.value(float.to_string(model.speed)),
          attr.attribute("data-test-id", "speed-slider"),
          attr.attribute("title", "Speed (middle = pause, ends = faster)"),
          event.on_input(fn(raw) {
            case parse_speed(raw) {
              Ok(n) -> SetSpeed(n)
              Error(Nil) -> SetSpeed(model.speed)
            }
          }),
          event.on_change(fn(raw) {
            case parse_speed(raw) {
              Ok(n) -> SetSpeed(n)
              Error(Nil) -> SetSpeed(model.speed)
            }
          }),
        ]),
      ]),
    ]),
  ])
}

// The button that brings the code column back, overlaid on the top-left of the
// right pane. Nothing is rendered while the column is already showing (its own
// header holds the button that hides it).
fn view_reveal_code(model: Model) -> Element(Msg) {
  case model.code_open {
    True -> element.none()
    False ->
      html.button(
        [
          attr.class("icon-btn reveal-code"),
          attr.attribute("title", "Show code"),
          event.on_click(ToggleCode),
        ],
        [html.text("⟩")],
      )
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────

pub fn main() -> Nil {
  let app = lustre.application(init, update, view)
  let assert Ok(_) = lustre.start(app, "#app", Nil)
  Nil
}
