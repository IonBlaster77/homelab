# Runs Synapse's link previews over test pages. Run before and after the
# soupsieve update; the output must be identical.
import json
from bs4 import BeautifulSoup
from synapse.media.preview_html import decode_body, parse_html_to_open_graph
pages = [
    b'<html><head><title>T &amp; t</title><meta property="og:title" content="OG"><meta name="twitter:card" content="c"><meta property="og:image" content="/i.png"></head><body><p>Hello</p></body></html>',
    b'<html lang=en><head><title>Only title</title><meta name="description" content="d"></head><body><nav>n</nav><h1>Head</h1><script>x</script><p>Some text. <b>Bold</b></p><img src="a.png" width=200 height=100><footer>f</footer></body></html>',
    b"<p>loose<td>text<li>x", '<html><meta charset="utf-8"><title>é ü</title><body>日本'.encode(),
]
for p in pages:
    t = decode_body(p, "https://e.test/a")
    print(json.dumps(parse_html_to_open_graph(t), sort_keys=True))
    s = BeautifulSoup(p, "html.parser")
    for q in ("meta[property^='og:']", "p > b", "head > title", "img[width]", "body *:not(script)", "li:nth-child(1)"):
        print(q, [str(x) for x in s.select(q)])
