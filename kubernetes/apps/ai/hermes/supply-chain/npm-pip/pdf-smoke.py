"""Run the pdf skill's scripts on small files; print what a reader sees in each result."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import pypdf
from reportlab.pdfgen import canvas

S = Path("/opt/hermes/skills/productivity/pdf/scripts")
t = Path(tempfile.mkdtemp())
print("pypdf", pypdf.__version__)


def run(name, *args):
    r = subprocess.run([sys.executable, S / f"{name}.py", *map(str, args)], capture_output=True, text=True)
    assert r.returncode == 0, (name, r.stdout, r.stderr)
    return r.stdout


def show(label, f, password=None):
    r = pypdf.PdfReader(f)
    if password:
        assert r.is_encrypted and r.decrypt(password)
    fields = {k: str(v.get("/V")) for k, v in (r.get_fields() or {}).items()}
    print(label, json.dumps({"pages": [p.extract_text().split() for p in r.pages], "rotate": [p.rotation for p in r.pages],
                             "title": (r.metadata or {}).get("/Title"), "fields": fields}, sort_keys=True))


for n in ("a", "b"):
    c = canvas.Canvas(str(t / f"{n}.pdf"))
    for i in (1, 2, 3):
        c.drawString(72, 700, f"file-{n} page-{i}")
        c.showPage()
    c.save()
c = canvas.Canvas(str(t / "form.pdf"))
c.drawString(72, 700, "form")
c.acroForm.textfield(name="who", x=72, y=600, width=200, height=20)
c.acroForm.checkbox(name="ok", x=72, y=560)
c.save()
run("pdf_merge", t / "a.pdf", t / "b.pdf", "--bookmarks", "-o", t / "m.pdf")
show("merge", t / "m.pdf")
run("pdf_split", t / "m.pdf", "--pages", "2,5-", "--rotate", "90", "--compress", "-o", t / "s.pdf")
show("split", t / "s.pdf")
run("pdf_meta", t / "a.pdf", "--set-meta", "--title", "Hello", "-o", t / "t.pdf")
show("meta", t / "t.pdf")
run("pdf_secure", t / "a.pdf", "--encrypt", "--user-password", "pw", "--owner-password", "pw2", "-o", t / "e.pdf")
show("encrypt", t / "e.pdf", "pw")
run("pdf_secure", t / "e.pdf", "--decrypt", "--password", "pw", "-o", t / "d.pdf")
show("decrypt", t / "d.pdf")
run("pdf_watermark", t / "a.pdf", "--stamp", t / "b.pdf", "-o", t / "w.pdf")
show("stamp", t / "w.pdf")
(t / "v.json").write_text(json.dumps({"who": "Ada", "ok": True}))
run("pdf_fill_form", t / "form.pdf", "--fields-json", t / "v.json", "-o", t / "f.pdf")
show("fill", t / "f.pdf")
run("pdf_fill_form", t / "form.pdf", "--fields-json", t / "v.json", "--flatten", "-o", t / "g.pdf")
show("flatten", t / "g.pdf")
print("read", " ".join(run("pdf_read", t / "m.pdf", "--text").split()))
