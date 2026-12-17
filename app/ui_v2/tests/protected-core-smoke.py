# -*- coding: utf-8 -*-
"""Offline protocol, integrity and capability smoke for the protected core."""

from __future__ import annotations

import json
import hashlib
import math
import os
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROTOCOL = "printfarm-layout/2"
VERSION = "2.0.0"
CAPABILITIES = {
    "multicolor",
    "multicolor-validate",
    "min-support",
    "layout-preview",
    "layout-candidates",
    "layout-fill",
    "fill-plan",
    "packing",
    "mesh-summary",
}


def command_for(core: Path) -> list[str]:
    if core.suffix.lower() == ".py":
        return [sys.executable, str(core)]
    return [str(core)]


def check(label: str, condition: bool, detail: object = "") -> bool:
    print(("  OK   " if condition else "  FAIL ") + label
          + (": " + repr(detail) if detail and not condition else ""))
    return bool(condition)


def probe_3mf(path: Path) -> None:
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        '<resources><object id="1" type="model"><mesh><vertices>'
        '<vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/>'
        '<vertex x="0" y="20" z="0"/><vertex x="0" y="0" z="10"/>'
        '<vertex x="20" y="0" z="10"/><vertex x="0" y="20" z="10"/>'
        '<vertex x="20" y="20" z="0"/><vertex x="20" y="20" z="10"/>'
        '</vertices><triangles>'
        '<triangle v1="0" v2="2" v3="1"/>'
        '<triangle v1="1" v2="2" v3="6"/>'
        '<triangle v1="3" v2="4" v3="5"/>'
        '<triangle v1="4" v2="7" v3="5"/>'
        '<triangle v1="0" v2="1" v3="3"/>'
        '<triangle v1="1" v2="4" v3="3"/>'
        '<triangle v1="2" v2="5" v3="6"/>'
        '<triangle v1="5" v2="7" v3="6"/>'
        '<triangle v1="0" v2="3" v3="2"/>'
        '<triangle v1="2" v2="3" v3="5"/>'
        '<triangle v1="1" v2="6" v3="4"/>'
        '<triangle v1="4" v2="6" v3="7"/>'
        '</triangles></mesh></object></resources>'
        '<build><item objectid="1"/></build></model>'
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/'
            'package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/'
            'vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="model" ContentType="application/'
            'vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
        )
        archive.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/'
            'package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type='
            '"http://schemas.microsoft.com/3dmanufacturing/2013/01/'
            '3dmodel"/></Relationships>',
        )
        archive.writestr("3D/3dmodel.model", model)


class CoreSession:
    def __init__(self, command: list[str]) -> None:
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        self.process = subprocess.Popen(
            [*command, "serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
        )
        self.sequence = 0

    def send(
        self,
        command: str,
        params: dict | None = None,
        *,
        protocol: str = PROTOCOL,
        version: str = VERSION,
    ) -> dict:
        assert self.process.stdin is not None
        assert self.process.stdout is not None
        self.sequence += 1
        request_id = self.sequence
        self.process.stdin.write(json.dumps({
            "id": request_id,
            "protocol": protocol,
            "core_version": version,
            "command": command,
            "params": params or {},
        }, ensure_ascii=False) + "\n")
        self.process.stdin.flush()
        while True:
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError("protected core closed stdout")
            text = line.strip()
            if not text.startswith("CORE|response|"):
                continue
            response = json.loads(text.split("|", 2)[2])
            if response.get("id") == request_id:
                return response

    def close(self) -> None:
        try:
            if self.process.stdin is not None:
                self.process.stdin.close()
            self.process.wait(timeout=10)
        except Exception:  # noqa: BLE001
            self.process.kill()


def main() -> int:
    configured = os.environ.get("PRINTFARM_PROTECTED_CORE", "").strip()
    candidates = [
        Path(configured) if configured else None,
        ROOT / "protected_core.exe",
        ROOT / "protected_core.py",
    ]
    core = next(
        (path for path in candidates if path and path.is_file()),
        None,
    )
    if core is None:
        print("找不到 protected_core.exe 或 protected_core.py")
        return 1
    session = CoreSession(command_for(core))
    passed = []
    try:
        version_response = session.send("version")
        version_payload = version_response.get("result") or {}
        passed.append(check(
            "受保护组件版本、协议与能力位",
            version_response.get("ok") is True
            and version_response.get("core_protocol") == PROTOCOL
            and version_response.get("core_version") == VERSION
            and version_payload.get("version") == VERSION
            and version_payload.get("protocol") == PROTOCOL
            and CAPABILITIES.issubset(
                set(version_payload.get("capabilities") or [])
            ),
            version_response,
        ))

        validate_response = session.send("validate", {
            "payload": {
                "validation_required": False,
                "validation_plates": [],
                "file": "probe.3mf",
            },
        })
        validate_payload = validate_response.get("result") or {}
        passed.append(check(
            "受保护组件检修协议",
            validate_response.get("ok") is True
            and validate_payload.get("core_protocol") == PROTOCOL
            and validate_payload.get("core_version") == VERSION,
            validate_response,
        ))

        old_protocol = session.send(
            "version",
            protocol="printfarm-multicolor/1",
        )
        passed.append(check(
            "旧协议被拒绝",
            old_protocol.get("ok") is False
            and "协议" in str(old_protocol.get("error") or ""),
            old_protocol,
        ))
        old_version = session.send("version", version="1.0.2")
        passed.append(check(
            "旧核心版本被拒绝",
            old_version.get("ok") is False
            and "版本" in str(old_version.get("error") or ""),
            old_version,
        ))

        packed = session.send("pack-rects", {
            "operation": "pack_rects_blf",
            "rects": [[50, 30], [40, 40], [50, 30], [45, 25]],
            "plate": [200, 200],
            "gap": 3,
            "rotate": True,
            "center": True,
        })
        plates = (packed.get("result") or {}).get("plates") or []
        packed_indices = {
            int(item[0])
            for plate in plates
            for item in plate.get("items") or []
        }
        passed.append(check(
            "受保护紧凑装箱接口",
            packed.get("ok") is True
            and len(plates) == 1
            and packed_indices == {0, 1, 2, 3}
            and all(
                isinstance(item[1], (int, float))
                and isinstance(item[2], (int, float))
                and item[3] in (0, 1)
                for plate in plates
                for item in plate.get("items") or []
            ),
            packed,
        ))

        with tempfile.TemporaryDirectory(prefix="printfarm_core_probe_") as work:
            model = Path(work) / "probe.3mf"
            probe_3mf(model)
            summary = session.send("mesh-summary", {"model": str(model)})
            passed.append(check(
                "受保护模型摘要接口识别可摆满单对象",
                summary.get("ok") is True
                and (summary.get("result") or {}).get(
                    "fill_clone_supported") is True,
                summary,
            ))
            fill = session.send("fill-plan", {
                "model": str(model),
                "count": 3,
                "machine": "",
                "plate": [200, 200],
            })
            fill_result = fill.get("result") or {}
            placements = fill_result.get("placements") or []
            passed.append(check(
                "受保护轮廓摆满接口返回真实实例坐标",
                fill.get("ok") is True
                and int(fill_result.get("capacity") or 0) >= 3
                and len(placements) == 3
                and len(fill_result.get("world_vertices") or []) >= 9
                and all(
                    len(item) == 3
                    and all(math.isfinite(value) for value in item[:2])
                    and item[0] >= 5.0
                    and item[1] >= 5.0
                    and item[2] in (0, 90, 180, 270, 15, 30, 45, 60, 75, 105, 120, 135, 150, 165)
                    for item in placements
                ),
                fill,
            ))
    finally:
        session.close()

    sys.path.insert(0, str(ROOT))
    import protected_core_client
    with tempfile.TemporaryDirectory(prefix="printfarm_core_hash_") as work:
        work_path = Path(work)
        missing_blocked = False
        try:
            protected_core_client._verify_core(work_path / "missing.exe")
        except RuntimeError as exc:
            missing_blocked = "缺少" in str(exc)
        fake_core = work_path / "protected_core.exe"
        fake_core.write_bytes(b"printfarm-public-proxy-core-fixture")
        digest = hashlib.sha256(fake_core.read_bytes()).hexdigest()
        (work_path / "protected_core.sha256").write_text(
            digest + "  protected_core.exe\n",
            encoding="ascii",
        )
        verified = protected_core_client._verify_core(fake_core) == fake_core
        fake_core.write_bytes(b"tampered")
        tampered_blocked = False
        try:
            protected_core_client._verify_core(fake_core)
        except RuntimeError as exc:
            tampered_blocked = "校验失败" in str(exc)
        passed.append(check(
            "公开代理拒绝缺失或篡改的受保护组件",
            missing_blocked and verified and tampered_blocked,
            (missing_blocked, verified, tampered_blocked),
        ))

    if all(passed):
        print("受保护组件冒烟测试：全部通过")
        return 0
    print("受保护组件冒烟测试：失败")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
