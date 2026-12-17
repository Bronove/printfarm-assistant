from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import quality_acceptance


def main() -> int:
    parser = argparse.ArgumentParser(description="3D 预览截图验收")
    parser.add_argument("--screenshot", type=Path, required=True)
    parser.add_argument("--expected-seams", type=int)
    args = parser.parse_args()
    report = quality_acceptance.validate_screenshot(
        args.screenshot,
        expected_seams=args.expected_seams,
    )
    print(quality_acceptance.render_report(report))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
