"""Erzeugt die Daten der Standalone-Version (nur Unit 1-5, ohne Fortschritt, komprimierte Bilder).

Aufruf (einmalig, braucht den Lernserver und Pillow):
    python tools/make_standalone.py [SERVER_URL]
Schreibt nach web/data/: snapshot.json, ctx.json, images/*.jpg, audio/*.mp3
"""
import io, json, os, sys, urllib.request
from PIL import Image

SERVER = (sys.argv[1] if len(sys.argv) > 1 else "http://100.83.138.114:8770").rstrip("/")
MAX_UNIT = 5
IMG_SIDE, IMG_Q = 480, 72           # lange Kante in px, JPEG-Qualität
ROOT = os.path.join(os.path.dirname(__file__), "..")
OUT = os.path.join(ROOT, "web", "data")


def get(path):
    with urllib.request.urlopen(SERVER + path, timeout=120) as r:
        return r.read()


def main():
    d = json.loads(get("/api/sync/pull"))
    ctx = json.loads(get("/ctx.json"))
    words = [w for w in d["words"] if w["unit"] <= MAX_UNIT]
    wid = {w["id"] for w in words}
    sents = [s for s in d["sentences"] if s["unit"] <= MAX_UNIT]
    sid = {s["id"] for s in sents}

    fresh = dict(state="new", step=0, ease=2.5, interval=0.0, due=0, reps=0, lapses=0, first_seen=0, last_seen=0)
    cards = []
    for c in d["cards"]:
        if (c["word_id"] > 0 and c["word_id"] in wid) or (c["word_id"] < 0 and -c["word_id"] in sid):
            cards.append({**c, **fresh})
    sents = [{**s, **fresh} for s in sents]

    words_out = []
    for w in words:
        w = dict(w)
        w["image"] = (w.get("image") or "").split("?")[0]      # ohne ?v=-Zeitstempel
        words_out.append(w)
    used_parts = set()
    word_parts = [r for r in d["word_parts"] if r["word_id"] in wid]
    for r in word_parts:
        used_parts.add(r["part"])
    for w in words_out:                                         # Teile aus dem Baum
        def walk(n):
            used_parts.add(n["z"])
            for k in n.get("k", []):
                walk(k)
        if w.get("tree"):
            walk(json.loads(w["tree"]))
    parts = [p for p in d["parts"] if p["part"] in used_parts]
    snap = dict(words=words_out, cards=cards, sentences=sents, parts=parts, part_progress=[],
                word_parts=word_parts, syllables=d["syllables"])
    os.makedirs(os.path.join(OUT, "images"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "audio"), exist_ok=True)
    json.dump(snap, open(os.path.join(OUT, "snapshot.json"), "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
    hz = {w["hanzi"] for w in words_out}
    json.dump({k: v for k, v in ctx.items() if k in hz}, open(os.path.join(OUT, "ctx.json"), "w", encoding="utf8"),
              ensure_ascii=False, separators=(",", ":"))

    tot_in = tot_out = 0
    for w in words_out:
        if not w["image"]:
            continue
        raw = get("/images/" + w["image"])
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im.thumbnail((IMG_SIDE, IMG_SIDE))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=IMG_Q, optimize=True, progressive=True)
        open(os.path.join(OUT, "images", w["image"]), "wb").write(buf.getvalue())
        tot_in += len(raw); tot_out += buf.tell()
    print(f"Bilder: {tot_in/1e6:.1f} MB -> {tot_out/1e6:.1f} MB")

    names = [f"w{w['id']}" for w in words_out] + [f"c{w['id']}" for w in words_out if w["hanzi"] in ctx] \
        + [f"s{s['id']}" for s in sents]
    n = 0
    for name in names:
        try:
            open(os.path.join(OUT, "audio", name + ".mp3"), "wb").write(get(f"/audio/{name}.mp3"))
            n += 1
        except Exception as e:
            print("Audio fehlt:", name, e)
    print(f"Wörter {len(words_out)}, Karten {len(cards)}, Sätze {len(sents)}, Audio {n}")


main()
