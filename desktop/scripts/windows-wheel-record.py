"""Restore the original locked jiter 0.13.0 wheel inventory with PEP 376 separators."""
import base64
import csv
import hashlib
import io
import sys
from pathlib import Path
from zipfile import ZipFile

# This one upstream Windows wheel uses backslashes in RECORD but forward
# slashes in the ZIP. Installers may drop hashes or create duplicate rows.
SHA256 = '15db60e121e11fe186c0b15236bd5d18381b9ddacdcf4e659feb96fc6c969c92'
RECORD = 'jiter-0.13.0.dist-info/RECORD'


def restore_inventory(site, wheel):
    data = wheel.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError('Unexpected Windows jiter wheel')
    with ZipFile(io.BytesIO(data)) as archive:
        normalized = archive.read(RECORD).decode('utf-8').replace('\\', '/')
        pending = set(archive.namelist())
    for name, digest, length in csv.reader(io.StringIO(normalized)):
        if name not in pending:
            raise ValueError('Unexpected or duplicate wheel file')
        pending.remove(name)
        if name == RECORD:
            continue
        content = (site / name).read_bytes()
        actual = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).decode().rstrip('=')
        if len(content) != int(length) or digest != 'sha256=' + actual:
            raise ValueError('Installed jiter file does not match its locked wheel')
    if pending:
        raise ValueError('Incomplete Windows wheel inventory')
    # Only the original distribution files are staged, never installer metadata.
    (site / RECORD).write_bytes(normalized.encode('utf-8'))


if __name__ == '__main__':
    restore_inventory(Path(sys.argv[1]), Path(sys.argv[2]))
