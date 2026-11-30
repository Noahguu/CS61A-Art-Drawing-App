//// The library of saved drawings. A drawing is a name, the source of its draw
//// function, and any flood-fill colour seeds. The whole library is one JSON
//// string under a single localStorage key.

import examples
import gleam/dynamic/decode
import gleam/int
import gleam/json
import gleam/list
import gleam/result

/// localStorage key for the full drawings library (JSON).
pub const library_key = "animator-drawings"

/// One flood-fill seed in world coordinates (canvas centre is 0,0).
pub type FillSeed {
  FillSeed(x: Float, y: Float, color: String)
}

/// A named drawing: code plus optional painted fills.
pub type SavedDrawing {
  SavedDrawing(name: String, source: String, fills: List(FillSeed))
}

// ── localStorage (data_ffi.mjs) ───────────────────────────────────────────────

/// The string stored in localStorage under key, or an Error if there isn't one.
@external(javascript, "./data_ffi.mjs", "storageGet")
pub fn storage_get(key: String) -> Result(String, Nil)

/// Store value in localStorage under key, replacing anything already there. If that
/// isn't possible, this logs the reason to the browser console.
@external(javascript, "./data_ffi.mjs", "storageSet")
pub fn storage_set(key: String, value: String) -> Nil

// ── The new-drawing prompt (data_ffi.mjs) ─────────────────────────────────────

/// Prompt the user to name a new drawing; "" (empty string) means they
/// cancelled or left it blank.
@external(javascript, "./data_ffi.mjs", "promptDrawingName")
pub fn prompt_drawing_name() -> String

/// Ask whether to delete the drawing named `name`.
@external(javascript, "./data_ffi.mjs", "confirmDeleteDrawing")
pub fn confirm_delete_drawing(name: String) -> Bool

// ── Library JSON ──────────────────────────────────────────────────────────────

fn fill_json(seed: FillSeed) -> json.Json {
  json.object([
    #("x", json.float(seed.x)),
    #("y", json.float(seed.y)),
    #("color", json.string(seed.color)),
  ])
}

/// JSON numbers from JS are often ints (`0` not `0.0`); accept either.
fn json_number() -> decode.Decoder(Float) {
  decode.one_of(decode.float, or: [
    decode.map(decode.int, int.to_float),
  ])
}

fn fill_decoder() -> decode.Decoder(FillSeed) {
  use x <- decode.field("x", json_number())
  use y <- decode.field("y", json_number())
  use color <- decode.field("color", decode.string)
  decode.success(FillSeed(x, y, color))
}

fn drawing_json(entry: SavedDrawing) -> json.Json {
  json.object([
    #("name", json.string(entry.name)),
    #("source", json.string(entry.source)),
    #("fills", json.array(entry.fills, fill_json)),
  ])
}

fn drawing_decoder() -> decode.Decoder(SavedDrawing) {
  use name <- decode.field("name", decode.string)
  use source <- decode.field("source", decode.string)
  // Older libraries omit fills — treat as unpainted.
  use fills <- decode.optional_field("fills", [], decode.list(fill_decoder()))
  decode.success(SavedDrawing(name, source, fills))
}

fn library_decoder() -> decode.Decoder(#(String, List(SavedDrawing))) {
  use current <- decode.field("current", decode.string)
  use drawings <- decode.field("drawings", decode.list(drawing_decoder()))
  decode.success(#(current, drawings))
}

/// Turn example `#(name, source)` pairs into saved drawings with no fills.
pub fn from_examples(seed: List(#(String, String))) -> List(SavedDrawing) {
  list.map(seed, fn(entry) { SavedDrawing(entry.0, entry.1, []) })
}

/// Write the library to localStorage under `library_key`.
pub fn save_library(current: String, drawings: List(SavedDrawing)) -> Nil {
  json.object([
    #("current", json.string(current)),
    #("drawings", json.array(drawings, drawing_json)),
  ])
  |> json.to_string
  |> storage_set(library_key, _)
}

fn seed_library(seed: List(#(String, String))) -> #(String, List(SavedDrawing)) {
  let drawings = case seed {
    [] -> from_examples(examples.all)
    _ -> from_examples(seed)
  }
  let current = case drawings {
    [SavedDrawing(name, _, _), ..] -> name
    [] -> "untitled"
  }
  save_library(current, drawings)
  #(current, drawings)
}

/// Put back any default drawings from `seed` that are missing (e.g. after they
/// were deleted). Existing names — including edited sources and fills — are left alone.
fn merge_missing_examples(
  drawings: List(SavedDrawing),
  seed: List(#(String, String)),
) -> List(SavedDrawing) {
  list.fold(seed, drawings, fn(acc, example) {
    case find_drawing(acc, example.0) {
      Ok(_) -> acc
      Error(Nil) -> list.append(acc, [SavedDrawing(example.0, example.1, [])])
    }
  })
}

/// Load the library from localStorage, or seed from `seed` when missing/corrupt.
/// Missing defaults from `seed` are merged back in on each load.
pub fn load_library(
  seed: List(#(String, String)),
) -> #(String, List(SavedDrawing)) {
  storage_get(library_key)
  |> result.try(fn(raw) {
    json.parse(raw, library_decoder())
    |> result.replace_error(Nil)
  })
  |> result.try(fn(lib) {
    case lib.1 {
      [] -> Error(Nil)
      _ -> Ok(lib)
    }
  })
  |> result.map(fn(lib) {
    let #(current, drawings) = lib
    let drawings = merge_missing_examples(drawings, seed)
    save_library(current, drawings)
    #(current, drawings)
  })
  |> result.unwrap(seed_library(seed))
}

/// The saved drawing named `name`, if present.
pub fn find_drawing(
  drawings: List(SavedDrawing),
  name: String,
) -> Result(SavedDrawing, Nil) {
  list.find(drawings, fn(entry) { entry.name == name })
}

/// Source for `name` in the library, if present.
pub fn source_of(
  drawings: List(SavedDrawing),
  name: String,
) -> Result(String, Nil) {
  find_drawing(drawings, name)
  |> result.map(fn(entry) { entry.source })
}

/// Fills for `name` in the library, if present.
pub fn fills_of(
  drawings: List(SavedDrawing),
  name: String,
) -> List(FillSeed) {
  case find_drawing(drawings, name) {
    Ok(entry) -> entry.fills
    Error(Nil) -> []
  }
}

/// Prefer `current` if it exists in `drawings`, otherwise the first entry.
pub fn resolve(
  current: String,
  drawings: List(SavedDrawing),
) -> #(String, String, List(FillSeed)) {
  case find_drawing(drawings, current) {
    Ok(entry) -> #(entry.name, entry.source, entry.fills)
    Error(Nil) ->
      case drawings {
        [SavedDrawing(name, source, fills), ..] -> #(name, source, fills)
        [] -> #(
          "untitled",
          "fn draw(shape_slider: Int) -> List(Path) {\n  []\n}\n",
          [],
        )
      }
  }
}

/// Replace the source for `name`, keeping its fills.
pub fn put_source(
  drawings: List(SavedDrawing),
  name: String,
  source: String,
) -> List(SavedDrawing) {
  list.map(drawings, fn(entry) {
    case entry.name == name {
      True -> SavedDrawing(..entry, source: source)
      False -> entry
    }
  })
}

/// Replace the fills for `name`, keeping its source.
pub fn put_fills(
  drawings: List(SavedDrawing),
  name: String,
  fills: List(FillSeed),
) -> List(SavedDrawing) {
  list.map(drawings, fn(entry) {
    case entry.name == name {
      True -> SavedDrawing(..entry, fills: fills)
      False -> entry
    }
  })
}

/// Encode fill seeds for the canvas FFI.
pub fn fills_to_json(fills: List(FillSeed)) -> String {
  json.array(fills, fill_json) |> json.to_string
}

/// Decode fill seeds from the canvas FFI / a JSON array string.
pub fn fills_from_json(raw: String) -> List(FillSeed) {
  case json.parse(raw, decode.list(fill_decoder())) {
    Ok(fills) -> fills
    Error(_) -> []
  }
}
