"""Fetch only the eight manually annotated Dagstuhl performances (CC BY-NC-SA 4.0)."""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

URL = "https://zenodo.org/records/4608395/files/DagstuhlChoirSet_V1.2.2.zip"
DEST = Path(sys.argv[1])
DEST.mkdir(parents=True, exist_ok=True)


def fetch(file, start, end):
    length = end - start + 1
    data = subprocess.check_output([
        "curl", "-fsSL", "--retry", "3", "--max-filesize", str(length),
        "--range", f"{start}-{end}", URL,
    ])
    if len(data) != length:
        raise ValueError("Incomplete ZIP range")
    file.seek(start)
    file.write(data)
    return hashlib.sha256(data).hexdigest()


# Pinned ZIP64 directory. A sparse file lets zipfile verify each member's CRC
# without transferring the other 5 GB of recordings.
with tempfile.TemporaryFile() as file:
    if fetch(file, 5104743915, 5105444949) != "9b6848f8b60156398d5cc821f2e693dd6d8ab9bb999a7f347234c35d356d74c4":
        raise ValueError("Dagstuhl archive directory changed")
    with ZipFile(file) as archive:
        refs = [i for i in archive.infolist() if "_F0_manual/" in i.filename and i.file_size]
        if len(refs) != 8:
            raise ValueError("Expected 8 manual references")
        fetch(file, 171137960, 172193000)
        for ref in refs:
            name = Path(ref.filename).name
            audio = name.replace("_LRX.csv", "_DYN.wav")
            info = archive.getinfo("DagstuhlChoirSet_V1.2.2/audio_wav_22050_mono/" + audio)
            print(audio, flush=True)
            fetch(file, info.header_offset, info.header_offset + info.compress_size + 512)
            (DEST / audio).write_bytes(archive.read(info))
            (DEST / name).write_bytes(archive.read(ref))
