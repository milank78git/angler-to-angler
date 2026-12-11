"""Check water source reports again before validating or publishing the downloaded artifact."""
from pathlib import Path
import runpy
import sys


if __name__ == "__main__":
    report = runpy.run_path(str(Path(__file__).with_name("water-release.py")))["report_sources"]
    sys.exit(report(Path(sys.argv[1])))
