#!/usr/bin/env python3
"""
Sound sticker — 15 seconds of radio on one QR code.

The whole trick is that a QR is a container: version 40 at error-correction L holds 2,953 bytes, which
is 23,624 bits. EnCodec at 1.5 kbps (2 codebooks x 10 bits x 75 frames/s) spends 1,500 of those bits
every second, so one symbol holds about 15.7 s of audio. Longer than that and you need a second code,
which is what the original experiment did — eight of them for two minutes.

Payload layout, all little-endian:
    "ARS1"        4 B   magic
    version       1 B   format version (1)
    sampleRateK   1 B   kHz, 24
    codebooks     1 B   2
    frames        2 B   frame count (75 per second)
    flags         1 B   bit 0 = mono
    reserved      1 B
    tokens    ceil(frames * codebooks * 10 / 8) B   10-bit codes, codebook-major

Usage:
    sticker.py make  INPUT [--seconds 15] [--out DIR] [--station S] [--title T] [--key K] [--bpm N]
    sticker.py read  IMAGE [--out FILE.wav]

`make` writes sticker.png (the bare code), card.png (the printable card) and sticker.json (the payload
digest, so the round trip can be checked byte for byte instead of by ear).
"""
import argparse, base64, hashlib, json, os, struct, subprocess, sys, tempfile

MAGIC = b"ARS1"
VERSION = 1
SR_KHZ = 24
CODEBOOKS = 2
FRAMES_PER_SEC = 75
# 3 kbps is the DEFAULT because the author of the original experiment tried 1.5 kbps and rejected it as
# "heavily degraded", and our own measurement agreed (SI-SDR 4.2 dB). 1.5 kbps is kept for people who
# want the full 15 s and accept the artifacts.
BITRATE_DEFAULT = 3.0
BITRATES = (1.5, 3.0, 6.0, 12.0)
FRAME_BITS = 10
# magic, version, kHz, codebooks, frames, flags, reserved, crc16 = 13 bytes
HDR = struct.Struct("<4sBBBHBBH")


def die(msg, code=1):
    print(f"sticker: {msg}", file=sys.stderr)
    sys.exit(code)


def require():
    try:
        import numpy, soundfile, torch  # noqa: F401
        from encodec import EncodecModel
        from encodec.utils import convert_audio  # noqa: F401
        import qrcode
    except ImportError as e:
        die(f"missing dependency ({e.name}). Install with:\n"
            "  python3.14 -m venv .venv && .venv/bin/pip install encodec soundfile qrcode pillow")
    from encodec import EncodecModel
    import qrcode
    return EncodecModel, qrcode


def load_model(EncodecModel, kbps):
    import torch
    model = EncodecModel.encodec_model_24khz()
    model.set_target_bandwidth(kbps)              # older PyPI API: bandwidth is set on the model,
    model.eval()                                  # encode() then takes a single argument
    return model, torch


def crc16(data):
    """CRC-16/CCITT-FALSE: cheap, and a misread code then fails loudly instead of decoding to noise."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def fits(kbps, seconds):
    """Bytes a payload of this length needs, so callers can pick a duration instead of guessing."""
    frames = int(seconds * FRAMES_PER_SEC)
    codebooks = max(1, int(round(kbps / (FRAME_BITS * FRAMES_PER_SEC / 1000))))
    return HDR.size + (frames * codebooks * FRAME_BITS + 7) // 8, frames, codebooks


def pack_tokens(codes):
    """codes: torch tensor (1, codebooks, frames) -> bytes, 10 bits per value, codebook-major."""
    seq = []
    cb, fr = codes.shape[1], codes.shape[2]
    arr = codes[0].tolist()
    for c in range(cb):
        seq.extend(int(v) for v in arr[c][:fr])
    acc, nbits, out = 0, 0, bytearray()
    for v in seq:
        if v > 1023:
            die(f"token {v} does not fit 10 bits — the codec is not at the bitrate this format assumes")
        acc = (acc << 10) | v
        nbits += 10
        while nbits >= 8:
            nbits -= 8
            out.append((acc >> nbits) & 0xFF)
    if nbits:
        out.append((acc << (8 - nbits)) & 0xFF)
    return bytes(out), cb, fr


def unpack_tokens(blob, cb, fr):
    import torch
    want = cb * fr
    vals, acc, nbits = [], 0, 0
    for byte in blob:
        acc = (acc << 8) | byte
        nbits += 8
        while nbits >= 10 and len(vals) < want:
            nbits -= 10
            vals.append((acc >> nbits) & 0x3FF)
    if len(vals) < want:
        die(f"payload short: needed {want} tokens, recovered {len(vals)}")
    per = [vals[i * fr:(i + 1) * fr] for i in range(cb)]
    return torch.tensor(per, dtype=torch.long).unsqueeze(0)


def cmd_make(a):
    EncodecModel, qrcode = require()
    import numpy as np, soundfile as sf
    kbps = a.kbps
    model, torch = load_model(EncodecModel, kbps)

    tmp = tempfile.mkdtemp(prefix="sticker-")
    wav = os.path.join(tmp, "clip.wav")
    # ffmpeg does the resampling: one well-tested path rather than three half-implemented ones
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", a.input, "-t", str(a.seconds),
                    "-ac", "1", "-ar", str(SR_KHZ * 1000), wav], check=True)
    data, sr = sf.read(wav, dtype="float32", always_2d=False)
    if sr != SR_KHZ * 1000:
        die(f"ffmpeg produced {sr} Hz, expected {SR_KHZ * 1000}")
    if data.size == 0:
        die("no audio in the clip")

    wav_t = torch.tensor(data).unsqueeze(0).unsqueeze(0)     # (1, 1, samples)
    with torch.no_grad():
        chunks = model.encode(wav_t)                         # list of (batch, codebooks, frames)
    # encode() returns a list of (codes, scale) pairs — the same shape decode() expects back. Indexing
    # [0][0] happened to work and hid that; a bare chunks[0] is a tuple with no .dim().
    first = chunks[0]
    codes = first[0] if isinstance(first, (tuple, list)) else first
    if codes.dim() == 2:
        codes = codes.unsqueeze(0)
    blob, cb, fr = pack_tokens(codes)

    head = HDR.pack(MAGIC, VERSION, SR_KHZ, cb, fr, 1, 0, 0)
    payload = head + blob
    payload = payload[:HDR.size - 2] + struct.pack("<H", crc16(payload)) + payload[HDR.size:]
    # frames is 16-bit: at 75 fps that is 14.5 minutes, plenty, and it caps the symbol at one code
    limit = 2953
    if len(payload) > limit:
        die(f"payload is {len(payload)} B, over the {limit} B a version-40-L symbol holds. "
            f"Shorten the clip to about {a.seconds * limit / len(payload):.1f} s, "
            f"or drop to a lower bitrate with --kbps.")

    os.makedirs(a.out, exist_ok=True)
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_L, box_size=10, border=4)
    qr.add_data(payload, optimize=0)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    qr_path = os.path.join(a.out, "sticker.png")
    img.save(qr_path)

    meta = {"station": a.station or "", "title": a.title or "", "key": a.key or "",
            "bpm": a.bpm or "", "seconds": round(fr / FRAMES_PER_SEC, 2),
            "frames": fr, "codebooks": cb, "payloadBytes": len(payload),
            "qrVersion": qr.version, "modules": qr.modules_count,
            "payloadSha256": hashlib.sha256(payload).hexdigest(),
            "payloadB64": base64.b64encode(payload).decode()}
    with open(os.path.join(a.out, "sticker.json"), "w") as f:
        json.dump(meta, f, indent=2)

    # the printable card: the code plus what a human needs to know about it
    try:
        from PIL import Image, ImageDraw, ImageFont
        from datetime import datetime
        W, H = 1000, 1320
        card = Image.new("RGB", (W, H), "white")
        d = ImageDraw.Draw(card)
        try:
            f24 = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 34)
            f18 = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 22)
            f14 = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 17)
        except Exception:
            f24 = f18 = f14 = ImageFont.load_default()
        d.text((50, 44), a.station or "AGENT RADIO", font=f24, fill="black")
        d.text((50, 92), a.title or "unknown track", font=f18, fill="#333333")
        stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
        line = f"{stamp}  ·  {meta['seconds']}s  ·  {kbps} kbps  ·  v{meta['qrVersion']}"
        if a.key:
            line += f"  ·  key {a.key}"
        if a.bpm:
            line += f"  ·  {a.bpm} bpm"
        d.text((50, 126), line, font=f14, fill="#666666")
        code = Image.open(qr_path).convert("RGB")
        # nearest-neighbour on purpose: any smoothing blends module edges and costs scanner margin
        resample = getattr(getattr(Image, "Resampling", Image), "NEAREST", 0)
        code = code.resize((W - 100, W - 100), resample)
        card.paste(code, (50, 170))
        d.text((50, 170 + W - 100 + 24),
               "Scan, then run:  sticker.py read <image>   — this sticker carries real audio, not a link.",
               font=f14, fill="#666666")
        d.text((50, H - 44), "AGENT RADIO · sound sticker", font=f14, fill="#999999")
        card.save(os.path.join(a.out, "card.png"))
    except Exception as e:
        print(f"sticker: card not drawn ({e})", file=sys.stderr)

    print(f"  clip      {meta['seconds']}s @ {kbps} kbps")
    print(f"  tokens    {cb} codebooks x {fr} frames")
    print(f"  payload   {len(payload)} B of {limit} available  (v{qr.version}, {qr.modules_count}x{qr.modules_count} modules)")
    print(f"  wrote     {qr_path}")
    return 0


def cmd_read(a):
    EncodecModel, _ = require()
    import soundfile as sf

    # Scan and parse BEFORE loading anything: the model's bitrate comes from the payload's codebook
    # count, so the model is a consequence of the header, not a prerequisite for reading it.
    # -Sbinary is essential: without it zbar hands back the payload as TEXT, so every byte >= 0x80
    # arrives UTF-8 expanded (0x99 -> C2 99) and the token stream is destroyed. Measured: 2,824 B of
    # payload came back as 4,289 B and no longer matched.
    proc = subprocess.run(["zbarimg", "-q", "--raw", "-Sbinary", a.image], capture_output=True)
    if proc.returncode != 0:
        die(f"zbar could not read the image: {proc.stderr.decode(errors='replace').strip()}")
    raw = proc.stdout
    if not raw.startswith(MAGIC):
        die(f"not a sound sticker (payload starts {raw[:8]!r})")

    magic, ver, srk, cb, fr, flags, _res, stated_crc = HDR.unpack(raw[:HDR.size])
    if ver != VERSION:
        die(f"sticker format v{ver}, this tool speaks v{VERSION}")
    need = HDR.size + (fr * cb * FRAME_BITS + 7) // 8
    payload = raw[:need]
    if len(payload) < need:
        die(f"payload truncated: {len(payload)} of {need} bytes")

    check = payload[:HDR.size - 2] + b"\x00\x00" + payload[HDR.size:]
    if crc16(check) != stated_crc:
        die("CRC mismatch — the code was misread. Re-scan square-on at higher resolution rather than "
            "trusting this audio.")

    kbps = cb * FRAME_BITS * FRAMES_PER_SEC / 1000.0          # 2 codebooks -> 1.5 kbps, 4 -> 3 kbps
    model, torch = load_model(EncodecModel, kbps)
    codes = unpack_tokens(payload[HDR.size:], cb, fr)
    with torch.no_grad():
        # old PyPI API: decode takes a list of (codes, scale) pairs — unpacking a bare tensor fails
        # inside the model with "not enough values to unpack", which reads like a shape bug and isn't.
        chunk = codes if codes.dim() == 3 else codes.unsqueeze(0)
        out = model.decode([(chunk, None)])[0]
    audio = out.squeeze(0).cpu().numpy()
    dest = a.out or os.path.splitext(a.image)[0] + ".wav"
    sf.write(dest, audio.T, srk * 1000)
    print(f"  sticker   v{ver} · {srk} kHz · {cb} codebooks ({kbps:.1f} kbps) · {fr} frames "
          f"({fr / FRAMES_PER_SEC:.2f}s) · CRC ok")
    print(f"  payload   {len(payload)} B · sha256 {hashlib.sha256(payload).hexdigest()[:16]}…")
    print(f"  wrote     {dest}")
    return 0


def main():
    p = argparse.ArgumentParser(description="15 seconds of audio on one QR code")
    sub = p.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("make")
    m.add_argument("input")
    m.add_argument("--seconds", type=float, default=None,
                   help="default: the longest clip that fits one symbol at the chosen bitrate")
    m.add_argument("--kbps", type=float, default=BITRATE_DEFAULT, choices=BITRATES)
    m.add_argument("--out", default=".")
    m.add_argument("--station"); m.add_argument("--title"); m.add_argument("--key"); m.add_argument("--bpm")
    m.set_defaults(fn=cmd_make)
    r = sub.add_parser("read")
    r.add_argument("image")
    r.add_argument("--out")
    r.set_defaults(fn=cmd_read)
    a = p.parse_args()
    if getattr(a, "cmd", None) == "make" and a.seconds is None:
        # 2,953 B is the v40-L ceiling; leave nothing to chance, derive the duration from the bitrate
        a.seconds = (2953 - HDR.size) * 8 / (a.kbps * 1000)
    sys.exit(a.fn(a))


if __name__ == "__main__":
    main()
