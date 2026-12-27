# Runs every CSS selector in Bazarr's own code over a test page. Run before and
# after the soupsieve update; the output must be identical.
import glob, re, sys
sys.path.insert(0, "/app/bazarr/bin/libs")
from bs4 import BeautifulSoup
sel = set()
for d in ("custom_libs", "bazarr"):
    for f in glob.glob(f"/app/bazarr/bin/{d}/**/*.py", recursive=True):
        for m in re.finditer(r"""\.select(?:_one)?\(\s*(?:u|r)?(["'])((?:\\.|(?!\1).)*)\1""", open(f, encoding="utf-8", errors="replace").read()):
            sel.add(m[2].replace("\\'", "'").replace('\\"', '"'))
assert len(sel) > 30, len(sel)
sel |= {"li:nth-child(2n+1)", "p + p", "div:has(> a)", "a:not(.x)", "td:first-child ~ td", "a[href$='.zip' i]", ":is(h1, h2) a", "div:-soup-contains('One')"}
html = """<html><body id=b><div class="film serie list_element comment eBlock a b" id="round"><h1><a class="x subList" href="/tvshow-1/download">One</a></h1>
<h3><a href="/show/1.zip">t</a></h3><p>p1</p><p>p2</p><ul><li class="item col2"><div class="title"><a href="down.php?a=1">x</a></div></li><li class=attachment>2<li>3</ul>
<table id="subtitlesList"><tbody><tr><td>1<td>2</tr></tbody></table><table id=elSub><tbody><tr class="version"><td><span class="titulo"><a href="/show/2">s</a></span><img src="/flag-CZ.gif"></table>
<article><div><div class="f_left language-name">l</div></div></article></div><div id="content-main"><p>c</p></div><div id="header"><font>f</font></div></body></html>"""
for p in ("html.parser", "lxml"):
    try:
        soup = BeautifulSoup(html, p)
    except Exception as e:
        print(p, type(e).__name__); continue
    for s in sorted(sel):
        try:
            print(p, repr(s), [str(x)[:80] for x in soup.select(s)])
        except Exception as e:
            print(p, repr(s), type(e).__name__)
