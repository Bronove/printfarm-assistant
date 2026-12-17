from __future__ import annotations

import collections
import hashlib
import math
import os
import re
import struct
import threading
import zipfile
from array import array
from pathlib import Path
from typing import Any

import numpy as np


_CACHE_LIMIT = 3
_CACHE: collections.OrderedDict[tuple[str, int, int], dict[str, Any]] = (
    collections.OrderedDict()
)
_GCODE_CACHE: collections.OrderedDict[
    tuple[str, int, int], tuple[bytes, list[tuple[int, int, int]]]
] = collections.OrderedDict()
_LAYER_CACHE: collections.OrderedDict[
    tuple[str, int, int, int], dict[str, Any]
] = collections.OrderedDict()
_CUMULATIVE_CACHE: collections.OrderedDict[
    tuple[str, int, int, int], dict[str, Any]
] = collections.OrderedDict()
_PARSE_CACHE: collections.OrderedDict[
    tuple[int, bytes], tuple[array, list[tuple[int, int, float]], array]
] = collections.OrderedDict()
_BINARY_CACHE: collections.OrderedDict[
    tuple[str, int, int], Path
] = collections.OrderedDict()
_LOCK = threading.Lock()
_AXIS_RE = re.compile(
    r"(?:^| )([XYZEFIJR])(-?(?:\d+(?:\.\d*)?|\.\d+))"
)
_FAST_LINEAR_RE = re.compile(
    r"G[01]"
    r"(?: X(-?(?:\d+(?:\.\d*)?|\.\d+)))?"
    r"(?: Y(-?(?:\d+(?:\.\d*)?|\.\d+)))?"
    r"(?: Z(-?(?:\d+(?:\.\d*)?|\.\d+)))?"
    r"(?: E(-?(?:\d+(?:\.\d*)?|\.\d+)))?"
    r"(?: F(-?(?:\d+(?:\.\d*)?|\.\d+)))?"
)
_LAYER_COUNT_RE = re.compile(rb";\s*total layer number:\s*(\d+)", re.IGNORECASE)
_FAST_GCODE_MIN_BYTES = 2_000_000
_BINARY_MAGIC = b"PFTB"
_BINARY_VERSION = 1
_BINARY_HEADER_SIZE = 64
_FEATURE_MAP = {
    "outer wall": 2,
    "overhang wall": 9,
    "inner wall": 1,
    "sparse infill": 3,
    "gap infill": 10,
    "internal solid infill": 4,
    "top surface": 4,
    "bottom surface": 4,
    "ironing": 4,
    "support": 5,
    "support interface": 5,
    "support transition": 5,
    "skirt": 6,
    "brim": 7,
    "bridge": 8,
    "internal bridge": 8,
    "floating vertical shell": 9,
    "custom": 10,
    "prime tower": 11,
}


def _plate_gcode(artifact: Path, plate: int) -> bytes:
    with zipfile.ZipFile(artifact) as archive:
        names = [
            name for name in archive.namelist()
            if re.fullmatch(r"Metadata/plate_\d+\.gcode", name)
        ]
        if not names:
            raise ValueError("切片文件里没有 G-code")
        preferred = f"Metadata/plate_{max(1, plate)}.gcode"
        name = preferred if preferred in names else sorted(names)[0]
        return archive.read(name)


def _layer_spans(data: bytes) -> list[tuple[int, int, int]]:
    marker = b"; CHANGE_LAYER"
    starts: list[int] = []
    cursor = 0
    while True:
        index = data.find(marker, cursor)
        if index < 0:
            break
        line_end = data.find(b"\n", index)
        starts.append(len(data) if line_end < 0 else line_end + 1)
        cursor = index + len(marker)
    return [
        (start, starts[index + 1] if index + 1 < len(starts) else len(data), index)
        for index, start in enumerate(starts)
    ]


def _build_fast_layer_payload(
    data: bytes,
    selected: int,
    spans: list[tuple[int, int, int]] | None = None,
) -> dict[str, Any]:
    spans = spans if spans is not None else _layer_spans(data)
    if not spans:
        return {
            "layerCount": 0,
            "layer": 0,
            "count": 0,
            "positions": [],
            "widths": [],
            "heights": [],
            "features": [],
            "seams": [],
        }
    selected = max(0, min(len(spans) - 1, selected))
    start, end, _ = spans[selected]
    parsed = _parse_gcode(b"; CHANGE_LAYER\n" + data[start:end])
    payload = _payload_for_layer(parsed, 0)
    payload["layerCount"] = len(spans)
    payload["layer"] = selected
    seams = payload.get("seams") or []
    for index in range(3, len(seams), 4):
        seams[index] = float(selected)
    return payload


def _cumulative_indices(
    layer_count: int,
    selected: int,
) -> list[int]:
    """Return every layer needed for a cumulative preview.

    Preview fidelity must not depend on an arbitrary memory budget.  The
    binary GPU buffer already carries every segment; the JSON preview path
    follows the same contract so both viewers show identical toolpaths.
    """
    if layer_count <= 0:
        return []
    limit = max(0, min(layer_count - 1, selected))
    return list(range(limit + 1))


def _combine_layer_payloads(
    payloads: list[dict[str, Any]],
    selected: int,
    layer_count: int,
) -> dict[str, Any]:
    positions: list[float] = []
    widths: list[float] = []
    heights: list[float] = []
    features: list[int] = []
    seams: list[float] = []
    for payload in payloads:
        positions.extend(payload.get("positions") or [])
        widths.extend(payload.get("widths") or [])
        heights.extend(payload.get("heights") or [])
        features.extend(payload.get("features") or [])
        seams.extend(payload.get("seams") or [])
    return {
        "layerCount": layer_count,
        "layer": selected,
        "count": len(features),
        "positions": positions,
        "widths": widths,
        "heights": heights,
        "features": features,
        "seams": seams,
    }


def _payload_for_upto(
    parsed,
    selected: int,
    layer_count: int,
    indices: list[int],
) -> dict[str, Any]:
    segments, ranges, seams = parsed
    if (
        indices
        and indices[0] == 0
        and indices[-1] == len(indices) - 1
        and indices[-1] < len(ranges)
        and ranges[indices[-1]][1] - ranges[0][0] >= 4096
    ):
        end = ranges[indices[-1]][1]
        matrix = np.frombuffer(
            segments,
            dtype=np.float32,
            count=end * 9,
        ).reshape(-1, 9)
        positions = matrix[:, :6].ravel().tolist()
        widths = matrix[:, 6].tolist()
        heights = matrix[:, 7].tolist()
        features = matrix[:, 8].astype(np.int32).tolist()
        visible_seams = [
            float(value)
            for index, value in enumerate(seams)
            if index % 4 != 3 or int(round(value)) <= selected
        ]
        return {
            "layerCount": layer_count,
            "layer": selected,
            "count": len(features),
            "positions": positions,
            "widths": widths,
            "heights": heights,
            "features": features,
            "seams": visible_seams,
        }
    positions: list[float] = []
    widths: list[float] = []
    heights: list[float] = []
    features: list[int] = []
    for layer in indices:
        if layer < 0 or layer >= len(ranges):
            continue
        start, end, _ = ranges[layer]
        for index in range(start, end):
            offset = index * 9
            positions.extend(segments[offset:offset + 6])
            widths.append(segments[offset + 6])
            heights.append(segments[offset + 7])
            features.append(int(segments[offset + 8]))
    visible_seams = [
        float(value)
        for index, value in enumerate(seams)
        if index % 4 != 3 or int(round(value)) <= selected
    ]
    return {
        "layerCount": layer_count,
        "layer": selected,
        "count": len(features),
        "positions": positions,
        "widths": widths,
        "heights": heights,
        "features": features,
        "seams": visible_seams,
    }


def _load_gcode_source(
    artifact: Path,
    plate: int,
    key: tuple[str, int, int],
) -> tuple[bytes, list[tuple[int, int, int]], int]:
    with _LOCK:
        cached = _GCODE_CACHE.get(key)
        if cached is not None:
            _GCODE_CACHE.move_to_end(key)
            data, spans = cached
            header_match = _LAYER_COUNT_RE.search(data[:65536])
            return data, spans, int(header_match.group(1)) if header_match else 0
    data = _plate_gcode(artifact, plate)
    spans = _layer_spans(data)
    header_match = _LAYER_COUNT_RE.search(data[:65536])
    header_layer_count = int(header_match.group(1)) if header_match else 0
    with _LOCK:
        _GCODE_CACHE[key] = (data, spans)
        _GCODE_CACHE.move_to_end(key)
        while len(_GCODE_CACHE) > _CACHE_LIMIT:
            _GCODE_CACHE.popitem(last=False)
    return data, spans, header_layer_count


def _binary_cache_path(
    artifact: Path,
    plate: int,
    key: tuple[str, int, int],
) -> Path:
    base = Path(
        os.environ.get("LOCALAPPDATA")
        or os.environ.get("TEMP")
        or "."
    )
    root = base / "PrintFarmAssistant" / "cache" / "toolpath-bin-v1"
    digest = hashlib.sha256(
        ("%s\0%s\0%s" % (key[0], key[1], key[2])).encode("utf-8")
    ).hexdigest()
    return root / (digest + ".pftb")


def _write_toolpath_binary(
    target: Path,
    layer_offsets: array,
    seam_offsets: array,
    segments: array,
    seams: array,
) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(target.suffix + ".tmp")
    segment_count = len(segments) // 9
    seam_count = len(seams) // 4
    layer_count = max(0, len(layer_offsets) - 1)
    segments_offset = _BINARY_HEADER_SIZE
    layer_offsets_offset = segments_offset + len(segments) * 4
    seam_offsets_offset = layer_offsets_offset + len(layer_offsets) * 4
    seams_offset = seam_offsets_offset + len(seam_offsets) * 4
    total_bytes = seams_offset + len(seams) * 4
    header = bytearray(_BINARY_HEADER_SIZE)
    header[0:4] = _BINARY_MAGIC
    struct.pack_into("<H", header, 4, _BINARY_VERSION)
    struct.pack_into("<H", header, 6, _BINARY_HEADER_SIZE)
    struct.pack_into("<I", header, 8, layer_count)
    struct.pack_into("<I", header, 12, segment_count)
    struct.pack_into("<I", header, 16, seam_count)
    struct.pack_into("<I", header, 20, segments_offset)
    struct.pack_into("<I", header, 24, layer_offsets_offset)
    struct.pack_into("<I", header, 28, seam_offsets_offset)
    struct.pack_into("<I", header, 32, seams_offset)
    struct.pack_into("<I", header, 36, total_bytes)
    try:
        with temp.open("wb") as handle:
            handle.write(header)
            segments.tofile(handle)
            layer_offsets.tofile(handle)
            seam_offsets.tofile(handle)
            seams.tofile(handle)
        os.replace(temp, target)
    except Exception:
        try:
            temp.unlink()
        except OSError:
            pass
        raise


def build_toolpath_buffer(
    artifact: Path,
    plate: int,
) -> Path:
    """Precompute one binary GPU buffer containing every printable layer."""
    stat = artifact.stat()
    key = (str(artifact.resolve()), int(plate), stat.st_mtime_ns)
    with _LOCK:
        cached = _BINARY_CACHE.get(key)
        if cached is not None and cached.is_file():
            _BINARY_CACHE.move_to_end(key)
            return cached
    target = _binary_cache_path(artifact, plate, key)
    if target.is_file():
        with _LOCK:
            _BINARY_CACHE[key] = target
            _BINARY_CACHE.move_to_end(key)
            while len(_BINARY_CACHE) > _CACHE_LIMIT:
                _BINARY_CACHE.popitem(last=False)
        return target

    data, _spans, _header_layer_count = _load_gcode_source(
        artifact, plate, key)
    parsed = _parse_gcode(data)
    segments, ranges, seams = parsed
    layer_offsets = array("I", [0])
    for _start, end, _height in ranges:
        layer_offsets.append(max(layer_offsets[-1], int(end)))

    grouped_seams = [array("f") for _ in ranges]
    for index in range(0, len(seams), 4):
        layer = int(round(seams[index + 3]))
        if 0 <= layer < len(grouped_seams):
            grouped_seams[layer].extend(seams[index:index + 4])
    ordered_seams = array("f")
    seam_offsets = array("I", [0])
    for group in grouped_seams:
        ordered_seams.extend(group)
        seam_offsets.append(seam_offsets[-1] + len(group) // 4)

    _write_toolpath_binary(
        target,
        layer_offsets,
        seam_offsets,
        segments,
        ordered_seams,
    )
    with _LOCK:
        _BINARY_CACHE[key] = target
        _BINARY_CACHE.move_to_end(key)
        while len(_BINARY_CACHE) > _CACHE_LIMIT:
            _BINARY_CACHE.popitem(last=False)
    return target


def _arc_sweep(start_angle: float, end_angle: float,
               clockwise: bool, full_circle: bool) -> float:
    if full_circle:
        return -math.tau if clockwise else math.tau
    sweep = end_angle - start_angle
    if clockwise:
        while sweep >= -1e-9:
            sweep -= math.tau
    else:
        while sweep <= 1e-9:
            sweep += math.tau
    return sweep


def _arc_points(
    start: tuple[float, float, float],
    end: tuple[float, float],
    values: dict[str, float],
    clockwise: bool,
) -> list[tuple[float, float]]:
    sx, sy, _ = start
    ex, ey = end
    full_circle = abs(ex - sx) < 1e-9 and abs(ey - sy) < 1e-9
    center_x: float | None = None
    center_y: float | None = None
    if "I" in values or "J" in values:
        center_x = sx + values.get("I", 0.0)
        center_y = sy + values.get("J", 0.0)
    elif "R" in values:
        radius = abs(values["R"])
        chord_x = ex - sx
        chord_y = ey - sy
        chord = math.hypot(chord_x, chord_y)
        if radius <= 1e-9 or chord <= 1e-9 or chord > radius * 2 + 1e-6:
            return [(sx, sy), (ex, ey)]
        half = chord / 2.0
        offset = math.sqrt(max(0.0, radius * radius - half * half))
        mid_x = (sx + ex) / 2.0
        mid_y = (sy + ey) / 2.0
        perp_x = -chord_y / chord
        perp_y = chord_x / chord
        candidates = (
            (mid_x + perp_x * offset, mid_y + perp_y * offset),
            (mid_x - perp_x * offset, mid_y - perp_y * offset),
        )
        want_long = values["R"] < 0
        chosen: tuple[float, float] | None = None
        for candidate in candidates:
            start_angle = math.atan2(sy - candidate[1], sx - candidate[0])
            end_angle = math.atan2(ey - candidate[1], ex - candidate[0])
            candidate_sweep = abs(_arc_sweep(
                start_angle,
                end_angle,
                clockwise,
                False,
            ))
            if (candidate_sweep > math.pi) == want_long:
                chosen = candidate
                break
        if chosen is None:
            return [(sx, sy), (ex, ey)]
        center_x, center_y = chosen
    if center_x is None or center_y is None:
        return [(sx, sy), (ex, ey)]

    radius = math.hypot(sx - center_x, sy - center_y)
    if radius <= 1e-9:
        return [(sx, sy), (ex, ey)]
    start_angle = math.atan2(sy - center_y, sx - center_x)
    end_angle = math.atan2(ey - center_y, ex - center_x)
    sweep = _arc_sweep(start_angle, end_angle, clockwise, full_circle)
    segment_count = max(
        2,
        min(512, int(math.ceil(abs(sweep) * radius / 0.45))),
    )
    points = [
        (
            center_x + radius * math.cos(start_angle + sweep * index / segment_count),
            center_y + radius * math.sin(start_angle + sweep * index / segment_count),
        )
        for index in range(segment_count + 1)
    ]
    points[-1] = (ex, ey)
    return points


def _parse_gcode(data: bytes):
    parse_key = None
    if len(data) >= 1024 * 1024:
        parse_key = (len(data), hashlib.sha256(data).digest())
        with _LOCK:
            cached = _PARSE_CACHE.get(parse_key)
            if cached is not None:
                _PARSE_CACHE.move_to_end(parse_key)
                return cached
    segments = array("f")
    layer_ranges: list[tuple[int, int, float]] = []
    seams = array("f")
    x = y = z = 0.0
    last_e = 0.0
    extrusion_absolute = False
    layer_number = -1
    layer_start = 0
    layer_height = 0.2
    line_width = 0.42
    role = 0
    outer_start: tuple[float, float, float] | None = None
    outer_last: tuple[float, float] | None = None
    outer_length = 0.0

    def finish_outer_run():
        nonlocal outer_start, outer_last, outer_length
        outer_start = None
        outer_last = None
        outer_length = 0.0

    def record_segment(
        start: tuple[float, float, float],
        end: tuple[float, float, float],
    ):
        nonlocal outer_start, outer_last, outer_length
        delta_x = end[0] - start[0]
        delta_y = end[1] - start[1]
        delta_z = end[2] - start[2]
        if abs(delta_x) + abs(delta_y) + abs(delta_z) <= 0.0000001:
            return
        segments.extend((
            start[0], start[1], start[2],
            end[0], end[1], end[2],
            line_width, layer_height, role,
        ))
        if role != 2:
            finish_outer_run()
            return
        segment_length = math.sqrt(
            delta_x * delta_x
            + delta_y * delta_y
            + delta_z * delta_z
        )
        if outer_start is None:
            outer_start = start
            outer_length = 0.0
        elif outer_last is not None and math.hypot(
            start[0] - outer_last[0],
            start[1] - outer_last[1],
        ) > 0.5:
            outer_start = start
            outer_length = 0.0
        outer_length += segment_length
        outer_last = (end[0], end[1])
        if (
            outer_length > 0.5
            and outer_start is not None
            and math.hypot(
                end[0] - outer_start[0],
                end[1] - outer_start[1],
            ) < 0.25
        ):
            seams.extend((*outer_start, float(layer_number)))
            finish_outer_run()

    def finish_layer():
        nonlocal layer_start
        finish_outer_run()
        end = len(segments) // 9
        if end > layer_start:
            layer_ranges.append((layer_start, end, z))
        layer_start = end

    text = data.decode("utf-8", errors="replace")
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith(";"):
            comment = line[1:].strip()
            if comment.startswith("FEATURE:"):
                feature = comment[8:].strip().lower()
                finish_outer_run()
                role = _FEATURE_MAP.get(feature, 10 if feature else role)
            elif comment.startswith("LINE_WIDTH:"):
                try:
                    width = float(comment[11:].strip())
                    if math.isfinite(width) and width > 0:
                        line_width = width
                except ValueError:
                    pass
            elif comment.startswith("LAYER_HEIGHT:"):
                try:
                    height = float(comment[14:].strip())
                    if math.isfinite(height) and height > 0:
                        layer_height = height
                except ValueError:
                    pass
            elif comment.startswith("Z_HEIGHT:"):
                try:
                    z = float(comment[9:].strip())
                except ValueError:
                    pass
            elif comment == "CHANGE_LAYER":
                finish_layer()
                layer_number += 1
            continue
        if line.startswith(("M82", "M83")):
            extrusion_absolute = line.startswith("M82")
            continue
        command = line[:2]
        if command not in {"G0", "G1", "G2", "G3"}:
            continue
        previous = (x, y, z)
        if command in {"G0", "G1"}:
            linear_match = _FAST_LINEAR_RE.fullmatch(line)
            if linear_match is not None:
                group_x, group_y, group_z, group_e, _group_f = (
                    linear_match.groups()
                )
                next_x = x if group_x is None else float(group_x)
                next_y = y if group_y is None else float(group_y)
                next_z = z if group_z is None else float(group_z)
                next_e = last_e if group_e is None else float(group_e)
                has_e = group_e is not None
            else:
                linear_values: dict[str, float] = {}
                try:
                    for token in line.split()[1:]:
                        if len(token) > 1 and token[0] in "XYZEF":
                            linear_values[token[0]] = float(token[1:])
                except ValueError:
                    linear_values = {
                        key: float(value)
                        for key, value in _AXIS_RE.findall(line)
                    }
                next_x = linear_values.get("X", x)
                next_y = linear_values.get("Y", y)
                next_z = linear_values.get("Z", z)
                next_e = linear_values.get("E", last_e)
                has_e = "E" in linear_values
            delta_e = (
                (next_e - last_e if extrusion_absolute else next_e)
                if has_e
                else 0.0
            )
            arc_geometry = False
        else:
            values = {
                key: float(value) for key, value in _AXIS_RE.findall(line)
            }
            next_x = values.get("X", x)
            next_y = values.get("Y", y)
            next_z = values.get("Z", z)
            next_e = values.get("E", last_e)
            delta_e = (
                next_e - last_e
                if extrusion_absolute
                else values.get("E", 0.0)
            )
            arc_geometry = (
                abs(next_x - x) + abs(next_y - y) > 0.0000001
                or abs(values.get("I", 0.0))
                + abs(values.get("J", 0.0)) > 0.0000001
                or abs(values.get("R", 0.0)) > 0.0000001
            )
        last_e = next_e
        extruding = delta_e > 0.0000001 and (
            abs(next_x - x) + abs(next_y - y) > 0.0000001
            or arc_geometry
        )
        x, y, z = next_x, next_y, next_z
        if not extruding or layer_number < 0:
            continue
        if arc_geometry:
            arc_points = _arc_points(previous, (x, y), values, clockwise=command == "G2")
            total_arc_length = sum(
                math.hypot(b[0] - a[0], b[1] - a[1])
                for a, b in zip(arc_points, arc_points[1:])
            )
            travelled = 0.0
            for start, end in zip(arc_points, arc_points[1:]):
                start_ratio = (
                    travelled / total_arc_length if total_arc_length > 1e-9 else 0.0
                )
                travelled += math.hypot(end[0] - start[0], end[1] - start[1])
                end_ratio = (
                    travelled / total_arc_length if total_arc_length > 1e-9 else 1.0
                )
                start_z = previous[2] + (z - previous[2]) * start_ratio
                end_z = previous[2] + (z - previous[2]) * end_ratio
                record_segment(
                    (start[0], start[1], start_z),
                    (end[0], end[1], end_z),
                )
        else:
            record_segment(previous, (x, y, z))

    finish_layer()
    parsed = (segments, layer_ranges, seams)
    if parse_key is not None:
        with _LOCK:
            _PARSE_CACHE[parse_key] = parsed
            _PARSE_CACHE.move_to_end(parse_key)
            while len(_PARSE_CACHE) > _CACHE_LIMIT:
                _PARSE_CACHE.popitem(last=False)
    return parsed


def _payload_for_layer(
    parsed: tuple[array, list[tuple[int, int, float]], array],
    layer: int,
) -> dict[str, Any]:
    segments, ranges, seams = parsed
    layer_count = len(ranges)
    selected = max(0, min(layer_count - 1, layer)) if layer_count else 0
    if not layer_count:
        return {
            "layerCount": 0,
            "layer": 0,
            "count": 0,
            "positions": [],
            "widths": [],
            "heights": [],
            "features": [],
            "seams": [],
        }
    start, end, _ = ranges[selected]
    base = start * 9
    positions = []
    widths = []
    heights = []
    features = []
    for index in range(start, end):
        offset = index * 9
        positions.extend(segments[offset:offset + 6])
        widths.append(segments[offset + 6])
        heights.append(segments[offset + 7])
        features.append(int(segments[offset + 8]))
    return {
        "layerCount": layer_count,
        "layer": selected,
        "count": end - start,
        "positions": positions,
        "widths": widths,
        "heights": heights,
        "features": features,
        "seams": list(seams),
    }


def build_toolpath_preview(
    artifact: Path,
    plate: int,
    layer: int = -1,
) -> dict[str, Any]:
    stat = artifact.stat()
    key = (str(artifact.resolve()), plate, stat.st_mtime_ns)
    data, spans, header_layer_count = _load_gcode_source(artifact, plate, key)
    if len(data) >= _FAST_GCODE_MIN_BYTES or header_layer_count >= 80:
        layer_count = header_layer_count or len(spans)
        selected = max(0, min(max(0, layer_count - 1), layer)) if layer_count else 0
        layer_key = (key[0], key[1], key[2], selected)
        with _LOCK:
            cached_payload = _CUMULATIVE_CACHE.get(layer_key)
            if cached_payload is not None:
                _CUMULATIVE_CACHE.move_to_end(layer_key)
                return dict(cached_payload)
        indices = _cumulative_indices(
            min(layer_count, len(spans)),
            selected,
        )
        with _LOCK:
            parsed_cached = _CACHE.get(key)
            if parsed_cached is not None:
                _CACHE.move_to_end(key)
        if (
            parsed_cached is not None
            or len(indices) >= max(16, len(spans) // 8)
        ):
            if parsed_cached is None:
                parsed_cached = _parse_gcode(data)
                with _LOCK:
                    _CACHE[key] = parsed_cached
                    _CACHE.move_to_end(key)
                    while len(_CACHE) > _CACHE_LIMIT:
                        _CACHE.popitem(last=False)
            payload = _payload_for_upto(
                parsed_cached,
                selected,
                layer_count,
                indices,
            )
            with _LOCK:
                _CUMULATIVE_CACHE[layer_key] = dict(payload)
                _CUMULATIVE_CACHE.move_to_end(layer_key)
                while len(_CUMULATIVE_CACHE) > 12:
                    _CUMULATIVE_CACHE.popitem(last=False)
            return payload
        payloads: list[dict[str, Any]] = []
        for layer_index in indices:
            cache_key = (key[0], key[1], key[2], layer_index)
            with _LOCK:
                cached_layer = _LAYER_CACHE.get(cache_key)
                if cached_layer is not None:
                    _LAYER_CACHE.move_to_end(cache_key)
            if cached_layer is None:
                cached_layer = _build_fast_layer_payload(
                    data,
                    layer_index,
                    spans,
                )
                cached_layer["layerCount"] = layer_count
                with _LOCK:
                    _LAYER_CACHE[cache_key] = dict(cached_layer)
                    _LAYER_CACHE.move_to_end(cache_key)
                    while len(_LAYER_CACHE) > 260:
                        _LAYER_CACHE.popitem(last=False)
            payloads.append(cached_layer)
        payload = _combine_layer_payloads(payloads, selected, layer_count)
        with _LOCK:
            _CUMULATIVE_CACHE[layer_key] = dict(payload)
            _CUMULATIVE_CACHE.move_to_end(layer_key)
            while len(_CUMULATIVE_CACHE) > 12:
                _CUMULATIVE_CACHE.popitem(last=False)
        return payload
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
            segments, ranges, seams = cached
            layer_count = len(ranges)
            selected = max(0, min(layer_count - 1, layer)) if layer_count else 0
            indices = _cumulative_indices(
                layer_count,
                selected,
            )
            return _payload_for_upto(
                (segments, ranges, seams),
                selected,
                layer_count,
                indices,
            )
    parsed = _parse_gcode(data)
    with _LOCK:
        _CACHE[key] = parsed
        _CACHE.move_to_end(key)
        while len(_CACHE) > _CACHE_LIMIT:
            _CACHE.popitem(last=False)
    segments, ranges, seams = parsed
    layer_count = len(ranges)
    selected = max(0, min(layer_count - 1, layer)) if layer_count else 0
    indices = _cumulative_indices(
        layer_count,
        selected,
    )
    return _payload_for_upto(parsed, selected, layer_count, indices)
