"""Index installed fonts by PostScript name, including faces inside .ttc collections."""
import os
import struct

def _ps_name(data, off):
    num = struct.unpack(">H", data[off + 4:off + 6])[0]
    for i in range(num):
        tag, _, toff, tlen = struct.unpack(">4sIII", data[off + 12 + 16 * i: off + 28 + 16 * i])
        if tag != b"name":
            continue
        _, count, sofs = struct.unpack(">HHH", data[toff:toff + 6])
        best = None
        for j in range(count):
            pid, eid, lid, nid, ln, o = struct.unpack(">6H", data[toff + 6 + 12 * j: toff + 18 + 12 * j])
            if nid != 6:
                continue
            raw = data[toff + sofs + o: toff + sofs + o + ln]
            s = raw.decode("utf-16-be", "ignore") if pid in (0, 3) else raw.decode("latin-1", "ignore")
            if s:
                best = s
                if pid == 3:
                    break
        return best
    return None


def extract_face(data, off):
    """Build a standalone sfnt from the face at `off` in a collection."""
    sfver, num = struct.unpack(">IH", data[off:off + 6])
    recs = [struct.unpack(">4sIII", data[off + 12 + 16 * i: off + 28 + 16 * i]) for i in range(num)]
    head = bytearray(data[off:off + 12])
    body = bytearray()
    cur = 12 + 16 * num
    dirs = bytearray()
    for tag, chk, toff, tlen in recs:
        dirs += struct.pack(">4sIII", tag, chk, cur + len(body), tlen)
        body += data[toff:toff + tlen]
        body += b"\0" * ((4 - len(body) % 4) % 4)
    return bytes(head + dirs + body)


def build_index(dirs):
    """-> {postscript_name: (path, face_offset_or_None)}"""
    idx = {}
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for root, _, files in os.walk(d):
            for fn in files:
                low = fn.lower()
                if not low.endswith((".ttf", ".otf", ".ttc")):
                    continue
                p = os.path.join(root, fn)
                try:
                    with open(p, "rb") as fh:
                        data = fh.read()
                    if data[:4] == b"ttcf":
                        n = struct.unpack(">I", data[8:12])[0]
                        for k in range(n):
                            off = struct.unpack(">I", data[12 + 4 * k: 16 + 4 * k])[0]
                            name = _ps_name(data, off)
                            if name:
                                idx.setdefault(name, (p, off))
                    else:
                        name = _ps_name(data, 0)
                        if name:
                            idx.setdefault(name, (p, None))
                except Exception:
                    continue
    return idx


def load_face(path, off):
    with open(path, "rb") as fh:
        data = fh.read()
    return data if off is None else extract_face(data, off)
