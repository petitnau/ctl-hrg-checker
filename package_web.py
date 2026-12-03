"""After cargo build --release --lib --target wasm32-unknown-unknown, package one static HTML file."""
import base64
import gzip
import html
import json
from pathlib import Path

root = Path(__file__).resolve().parent
ui = root / "ui"
wasm = root / "target/wasm32-unknown-unknown/release/hrg_check.wasm"
examples_dir = root / "examples"
examples = json.loads((examples_dir / "paper.json").read_text())
for name, example in examples.items():
    example["grammar"] = (examples_dir / (name + ".hrg")).read_text().strip()
    for prop in example["properties"]:
        if isinstance(prop, dict) and "automaton" in prop:
            prop["automaton"] = (examples_dir / prop["automaton"]).read_text().strip()
app = (ui / "app.js").read_text().replace("EXAMPLE_GRAMMARS", json.dumps(examples))
page = (ui / "index.html").read_text().replace("WASM_BASE64", base64.b64encode(wasm.read_bytes()).decode("ascii"))
# The distribution includes its own Graphviz Wasm. Both workers run offline.
viz = gzip.decompress((ui / "vendor/viz-3.25.0.js.gz").read_bytes()).decode()
page = page.replace("VIZ_SOURCE", viz).replace("DIAGRAM_SOURCE", (ui / "diagram.js").read_text())
page = page.replace("CANVAS_SOURCE", (ui / "canvas.js").read_text())
page = page.replace("PRODUCTIONS_SOURCE", (ui / "productions.js").read_text())
page = page.replace("EDITOR_SOURCE", (ui / "editor.js").read_text())
page = page.replace("THIRD_PARTY_NOTICES", html.escape((ui / "vendor/NOTICES.txt").read_text()))
page = page.replace("WORKER_SOURCE", (ui / "worker.js").read_text()).replace("APP_SOURCE", app)
(root / "web").mkdir(exist_ok=True)
(root / "web/index.html").write_text(page)
