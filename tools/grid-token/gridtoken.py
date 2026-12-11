#!/usr/bin/env python3
"""
Token — a 40-cell square carrying an id, a timestamp, a paper-texture fingerprint and an Ed25519 signature.

Deliberately LOW density. Measured on real phone photos, the phone's lens drifts 0.31% of the sheet width,
which is 0.78 cells at 250 cells across and 0.12 cells at 40 — so at this density four corners are enough
geometry and none of the local-anchor machinery is needed.

Payload, before Reed-Solomon:

    "ART1"      4 B   magic
    version     1 B
    id          8 B   random per token
    issued      5 B   seconds since 2020-01-01
    texture     8 B   paper-texture fingerprint (zero until the PUF test says it is stable)
    --- signed from here -------------------------------------------
    pubkey     32 B   Ed25519 public key
    signature  64 B   Ed25519 over everything above the pubkey
    crc16       2 B
               124 B total, carried as one RS(186) codeword with 25% parity

What a valid read proves: the sheet decoded, its bytes are intact, and the payload was signed by the
holder of that key. What it does NOT prove: that this sheet was made by us rather than printed from a
valid payload — that is the forgery gap the texture fingerprint exists to close.

    token.py make --out DIR [--id-hex ...] [--texture-hex ...] [--key key.pem]
    token.py read IMAGE --json DIR/token.json
"""
import argparse, hashlib, json, os, struct, sys, time

import numpy as np

GRID = 40
OUTER, BORDER, MARGIN = 30, 40, 20      # white margin, black frame, white gap (learned from the calibration)
PX = 1600
MAGIC = b"ART1"
VERSION = 1
EPOCH = 1577836800                      # 2020-01-01
NSYM = 62                               # RS parity bytes -> 31 correctable byte errors


def die(m):
    print(f"token: {m}", file=sys.stderr)
    sys.exit(1)


def crc16(data):
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def build_payload(token_id, texture, pubkey, priv):
    issued = int(time.time()) - EPOCH
    head = MAGIC + bytes([VERSION]) + token_id + struct.pack(">Q", issued)[3:] + texture
    signable = head + pubkey
    sig = priv.sign(signable) if priv else b"\x00" * 64
    body = signable + sig
    return body + struct.pack(">H", crc16(body))


def encode(payload):
    import reedsolo
    rs = reedsolo.RSCodec(NSYM)
    codeword = bytes(rs.encode(payload))
    if len(codeword) > GRID * GRID // 8:
        die(f"codeword {len(codeword)} B exceeds a {GRID}x{GRID} grid "
            f"({GRID*GRID//8} B); raise GRID or lower NSYM")
    bits = np.unpackbits(np.frombuffer(codeword, dtype=np.uint8))
    pad = np.zeros(GRID * GRID - bits.size, dtype=np.uint8)
    return np.concatenate([bits, pad]).reshape(GRID, GRID), len(codeword)


def render(bits, caption, path):
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("L", (PX, PX), 255)
    d = ImageDraw.Draw(img)
    d.rectangle([OUTER, OUTER, PX - 1 - OUTER, PX - 1 - OUTER], outline=0, width=BORDER)
    inner = PX - 2 * OUTER - 2 * BORDER - 2 * MARGIN
    origin = OUTER + BORDER + MARGIN
    cell = inner / GRID
    for r in range(GRID):
        for c in range(GRID):
            if not bits[r, c]:
                continue
            x0 = origin + int(round(c * cell)); x1 = origin + int(round((c + 1) * cell))
            y0 = origin + int(round(r * cell)); y1 = origin + int(round((r + 1) * cell))
            d.rectangle([x0, y0, x1 - 1, y1 - 1], fill=0)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 22)
    except Exception:
        font = ImageFont.load_default()
    d.text((origin, 6), caption, fill=0, font=font)
    img.save(path)
    return cell


def order_quad(p):
    c = p.mean(axis=0)
    return p[np.argsort(np.arctan2(p[:, 1] - c[1], p[:, 0] - c[0]))]


def find_frame(gray):
    """Find the black frame: an outer contour with a hole, scored on what lies OUTSIDE it.

    Ring topology alone is not enough. On a photo of a sheet in a dark room, the ROOM is also a dark ring
    enclosing the sheet, and it is larger — pure area picked it and every read failed. The frame has a
    white margin immediately outside it; the room does not. Scoring on (outside - edge) separates them,
    and it is the same discriminator that worked on the calibration sheets.
    """
    import cv2
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    _, dark = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    cnts, hier = cv2.findContours(dark, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hier is None:
        return None, "no contours"
    area_img = gray.shape[0] * gray.shape[1]
    cands = []
    for i, c in enumerate(cnts):
        if hier[0][i][3] != -1 or hier[0][i][2] == -1:      # need an outer contour that has a hole
            continue
        a = cv2.contourArea(c)
        if a < 0.10 * area_img:
            continue
        peri = cv2.arcLength(c, True)
        for eps in (0.01, 0.02, 0.04):
            ap = cv2.approxPolyDP(c, eps * peri, True)
            if len(ap) == 4 and cv2.isContourConvex(ap):
                cands.append(ap.reshape(4, 2).astype(np.float32))
                break
    if not cands:
        return None, "no quadrilateral ring found"

    K, S = 1.03, 900        # 3%: enough to see the margin, small enough not to leave the image
    best, best_area, info = None, -1, "none"
    for q in cands:
        cen = q.mean(axis=0)
        qo = ((q - cen) * K + cen).astype(np.float32)
        M = cv2.getPerspectiveTransform(order_quad(qo), np.array(
            [[0, 0], [S - 1, 0], [S - 1, S - 1], [0, S - 1]], dtype=np.float32))
        w = cv2.warpPerspective(gray, M, (S, S), flags=cv2.INTER_AREA,
                                borderMode=cv2.BORDER_REPLICATE)
        inset = int(S * (1 - 1 / K) / 2)
        if inset < 5:
            continue
        # a genuine frame is dark ALL THE WAY ROUND just inside the boundary; a cluster of grid cells is
        # dark only where a cell happens to sit, so its dark fraction lands near 50%
        band = np.concatenate([w[inset:inset + 10, inset:S - inset].ravel(),
                               w[S - inset - 10:S - inset, inset:S - inset].ravel(),
                               w[inset:S - inset, inset:inset + 10].ravel(),
                               w[inset:S - inset, S - inset - 10:S - inset].ravel()])
        mo = max(2, inset - 2)
        outside = np.concatenate([w[:mo, :].ravel(), w[-mo:, :].ravel(),
                                  w[:, :mo].ravel(), w[:, -mo:].ravel()])
        dark_frac = float((band < 100).mean())
        bright_frac = float((outside > 150).mean())
        if dark_frac < 0.85 or bright_frac < 0.70:
            continue
        a = float(cv2.contourArea(q))
        if a > best_area:                       # several may qualify; the frame encloses the others
            best, best_area = q, a
            info = f"ring {dark_frac*100:.0f}% dark · margin {bright_frac*100:.0f}% bright"
    if best is None:
        return None, f"no frame-like ring (need ring dark>85% and margin bright>70%): {info}"
    return best, info


def read_bits(img_path, cells=GRID):
    import cv2
    gray = cv2.imread(img_path, cv2.IMREAD_GRAYSCALE)
    if gray is None:
        die(f"cannot read {img_path}")
    h, w = gray.shape
    scale = 2200.0 / max(h, w)
    if scale < 1:
        gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    q, why = find_frame(gray)
    if q is None:
        die(f"no frame found: {why}")
    dst = np.array([[OUTER, OUTER], [PX - 1 - OUTER, OUTER],
                    [PX - 1 - OUTER, PX - 1 - OUTER], [OUTER, PX - 1 - OUTER]], dtype=np.float32)
    M = cv2.getPerspectiveTransform(order_quad(q), dst)
    warped = cv2.warpPerspective(gray, M, (PX, PX), flags=cv2.INTER_CUBIC)
    inner = PX - 2 * OUTER - 2 * BORDER - 2 * MARGIN
    origin = OUTER + BORDER + MARGIN
    step = inner / cells
    ys = np.clip((origin + (np.arange(cells) + 0.5) * step).astype(int), 0, PX - 1)
    grid = (warped[np.ix_(ys, ys)] < 128).astype(np.uint8)
    frac = cv2.contourArea(q) / (gray.shape[0] * gray.shape[1]) * 100
    return grid, f"{why} · frame {frac:.1f}% of photo"


def cmd_make(a):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    os.makedirs(a.out, exist_ok=True)
    if a.key and os.path.exists(a.key):
        priv = serialization.load_pem_private_key(open(a.key, "rb").read(), password=None)
    else:
        priv = Ed25519PrivateKey.generate()
        if a.key:
            open(a.key, "wb").write(priv.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption()))
    pub = priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    token_id = bytes.fromhex(a.id_hex) if a.id_hex else os.urandom(8)
    texture = bytes.fromhex(a.texture_hex) if a.texture_hex else b"\x00" * 8
    if len(token_id) != 8 or len(texture) != 8:
        die("--id-hex and --texture-hex must be 8 bytes (16 hex chars)")

    payload = build_payload(token_id, texture, pub, priv)
    bits, codeword_len = encode(payload)
    png = os.path.join(a.out, "token.png")
    cell = render(bits, f"AGENT RADIO · TOKEN · id {token_id.hex()[:8]}", png)

    meta = {"grid": GRID, "px": PX, "outer": OUTER, "border": BORDER, "margin": MARGIN,
            "nsym": NSYM, "codeword_bytes": codeword_len, "payload_bytes": len(payload),
            "id": token_id.hex(), "texture": texture.hex(), "pubkey": pub.hex(),
            "payload_hex": payload.hex(), "file": os.path.basename(png),
            "cell_px": cell}
    with open(os.path.join(a.out, "token.json"), "w") as fh:
        json.dump(meta, fh, indent=2)
    print(f"  id        {token_id.hex()}")
    print(f"  payload   {len(payload)} B + {NSYM} B parity = {codeword_len} B in a {GRID}x{GRID} grid")
    print(f"  cell      {cell:.1f} px at {PX} px render")
    print(f"  wrote     {png}")
    return 0


def cmd_read(a):
    import reedsolo
    meta = json.load(open(a.json))
    grid, note = read_bits(a.image, meta["grid"])
    print(f"  detect    {note}")

    # The grid carries no orientation marker, so try every rotation and mirror and keep the one that
    # decodes AND passes CRC. A real design should burn one cell on a corner mark; this prototype
    # proves the payload and the camera path first.
    rs = reedsolo.RSCodec(meta["nsym"])
    payload = None
    corrected = 0
    tried = 0
    for k in range(4):
        for flip in (False, True):
            g = np.rot90(grid, k)
            if flip:
                g = np.fliplr(g)
            bits = g.reshape(-1)[:meta["codeword_bytes"] * 8]
            cw = np.packbits(bits).tobytes()
            tried += 1
            try:
                decoded, _, errata = rs.decode(cw)
            except reedsolo.ReedSolomonError:
                continue
            body = bytes(decoded)[:-2]
            if crc16(body) != struct.unpack(">H", bytes(decoded)[-2:])[0]:
                continue
            payload = bytes(decoded)
            corrected = len(errata) if errata else 0
            print(f"  orient    {k*90} deg{' mirrored' if flip else ''} (attempt {tried})")
            break
        if payload is not None:
            break
    if payload is None:
        die(f"no orientation decoded: {tried} tried, none passed Reed-Solomon and CRC")
    if len(payload) < 124:
        die(f"payload short: {len(payload)} B")
    body, stated = payload[:-2], struct.unpack(">H", payload[-2:])[0]
    if crc16(body) != stated:
        die("CRC mismatch after correction — refusing to trust this read")
    magic, ver, tid, issued = body[:4], body[4], body[5:13], int.from_bytes(body[13:18], "big")
    texture, pubkey, sig = body[18:26], body[26:58], body[58:122]
    print(f"  corrected {corrected} byte error(s)")
    print(f"  magic     {magic.decode(errors='replace')} v{ver}")
    print(f"  id        {tid.hex()}")
    print(f"  issued    {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(EPOCH + issued))}")
    print(f"  texture   {texture.hex()}{'  (unset)' if texture == bytes(8) else ''}")
    print(f"  CRC       ok")
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        Ed25519PublicKey.from_public_bytes(pubkey).verify(sig, body[:58])
        print(f"  signature VALID for key {pubkey.hex()[:16]}…")
    except Exception as e:
        print(f"  signature INVALID ({type(e).__name__})")
    if meta.get("payload_hex") and bytes.fromhex(meta["payload_hex"]) == payload:
        print(f"  payload   identical to the one generated")
    return 0


def main():
    p = argparse.ArgumentParser(description="low-density signed token on a dense-ish grid")
    sub = p.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("make")
    m.add_argument("--out", default=".")
    m.add_argument("--id-hex"); m.add_argument("--texture-hex"); m.add_argument("--key")
    m.set_defaults(fn=cmd_make)
    r = sub.add_parser("read")
    r.add_argument("image"); r.add_argument("--json", required=True)
    r.set_defaults(fn=cmd_read)
    a = p.parse_args()
    sys.exit(a.fn(a))


if __name__ == "__main__":
    main()
