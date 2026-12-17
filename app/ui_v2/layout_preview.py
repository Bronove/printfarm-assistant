# -*- coding: utf-8 -*-
"""Public transport proxy for the protected layout planning component.

This module contains no layout search or packing implementation.  Every
operation is validated and executed inside ``protected_core.exe`` through the
versioned local JSON-lines protocol.
"""

from __future__ import annotations

from typing import Any

import protected_core_client


def build_preview(**kwargs: Any) -> dict[str, Any]:
    params = dict(kwargs)
    params["include_meshes"] = bool(kwargs.get("include_meshes", True))
    params["fast_layout"] = bool(kwargs.get("fast_layout", False))
    params["batch_items"] = list(kwargs.get("batch_items") or [])
    return protected_core_client.call("layout-preview", params)


def build_layout_candidates(**kwargs: Any) -> dict[str, Any]:
    params = dict(kwargs)
    params["include_meshes"] = bool(kwargs.get("include_meshes", True))
    params["fast_layout"] = bool(kwargs.get("fast_layout", False))
    params["batch_items"] = list(kwargs.get("batch_items") or [])
    return protected_core_client.call("layout-candidates", params)


def can_fill_single_model(model: str) -> bool:
    result = protected_core_client.call(
        "mesh-summary",
        {"model": str(model)},
    )
    return bool(result.get("fill_clone_supported"))


def fill_plan(
    *,
    model: str,
    count: int = 1,
    machine: str = "",
    plate: list[float] | tuple[float, float] | None = None,
) -> dict[str, Any]:
    params: dict[str, Any] = {
        "model": str(model),
        "count": int(count),
        "machine": str(machine or ""),
    }
    if plate is not None:
        params["plate"] = [float(plate[0]), float(plate[1])]
    return protected_core_client.call("fill-plan", params)


def center_source_layout(
    items: list[dict[str, Any]],
    bed_width: float,
    bed_depth: float,
    margin: float,
) -> list[dict[str, Any]]:
    result = protected_core_client.call(
        "layout-center-source",
        {
            "items": items,
            "bed_width": float(bed_width),
            "bed_depth": float(bed_depth),
            "margin": float(margin),
        },
    )
    return list(result.get("items") or [])
