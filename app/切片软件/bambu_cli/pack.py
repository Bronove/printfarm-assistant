# -*- coding: utf-8 -*-
"""Public transport proxy for the protected packing component.

Only the rectangle packing entry point used by the public slicing workflow is
exposed.  The search implementation lives in ``protected_core.exe``.
"""

from __future__ import annotations

from typing import Any

import protected_core_client


def pack_rects_blf(
    rects,
    plate=256.0,
    gap=3.0,
    rotate=True,
    reserved=None,
    center=False,
):
    if isinstance(plate, (tuple, list)):
        plate_value: Any = [float(plate[0]), float(plate[1])]
    else:
        plate_value = float(plate)
    result = protected_core_client.call(
        "pack-rects",
        {
            "operation": "pack_rects_blf",
            "rects": [
                [float(width), float(depth)]
                for width, depth in rects
            ],
            "plate": plate_value,
            "gap": float(gap),
            "rotate": bool(rotate),
            "reserved": reserved,
            "center": bool(center),
        },
    )
    return list(result.get("plates") or [])


def _unavailable(*_args, **_kwargs):
    raise RuntimeError("当前源码不含该装箱优化组件")


pack_rects = _unavailable
pack_rects_beam = _unavailable
pack_polygons_blf = _unavailable
