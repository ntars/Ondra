"""Verify the macOS deployment floor and optionally sign nested code inside-out."""
import os
import platform
import plistlib
import struct
import subprocess
import sys
from pathlib import Path


def is_macho(path):
    if path.is_symlink() or not path.is_file():
        return False
    with path.open("rb") as f:
        magic = f.read(4)
        if magic in (bytes.fromhex("cafebabe"), bytes.fromhex("cafebabf")):
            # Java .class shares the magic but has a version in place of nfat_arch.
            return 0 < int.from_bytes(f.read(4), "big") < 32
        return magic in (bytes.fromhex("cffaedfe"), bytes.fromhex("cefaedfe"))


def version(text):
    parts = tuple(int(n) for n in text.split("."))
    return (parts + (0, 0))[:3]


def check_minimum(path, arch, minimum):
    cpu = {"arm64": 0x0100000C, "x86_64": 0x01000007}[arch]
    with path.open("rb") as binary:
        magic = binary.read(4)
        offsets = [0]
        if magic in (bytes.fromhex("cafebabe"), bytes.fromhex("cafebabf")):
            count, = struct.unpack(">I", binary.read(4))
            wide = magic[-1] == 0xBF
            offsets = []
            for _ in range(count):
                record = binary.read(32 if wide else 20)
                cpu_type, = struct.unpack_from(">I", record)
                if cpu_type == cpu:
                    offsets.append(struct.unpack_from(">Q" if wide else ">I", record, 8)[0])
        for offset in offsets:
            binary.seek(offset)
            header = binary.read(32)
            if header[:4] != bytes.fromhex("cffaedfe"):
                continue
            cpu_type, _, _, count, size = struct.unpack_from("<5I", header, 4)
            if cpu_type != cpu:
                continue
            commands = binary.read(size)
            cursor = 0
            for _ in range(count):
                cmd, length = struct.unpack_from("<II", commands, cursor)
                if length < 8 or cursor + length > len(commands):
                    raise ValueError(f"Invalid Mach-O load command in {path}")
                required = 0
                if cmd == 0x32:  # LC_BUILD_VERSION
                    system, packed = struct.unpack_from("<II", commands, cursor + 8)
                    if system == 1:  # PLATFORM_MACOS
                        required = packed
                elif cmd == 0x24:  # LC_VERSION_MIN_MACOSX
                    required, = struct.unpack_from("<I", commands, cursor + 8)
                target = (required >> 16, (required >> 8) & 255, required & 255)
                if target > minimum:
                    raise SystemExit(f"{path} needs macOS {target}, app declares {minimum}")
                cursor += length


def main(app, identity):
    with (app / "Contents/Info.plist").open("rb") as f:
        info = plistlib.load(f)
    minimum = version(info["LSMinimumSystemVersion"])
    arch = platform.machine()
    sign = ["codesign", "--force", "--timestamp", "--options", "runtime", "--sign", identity]
    for root, dirs, files in os.walk(app, topdown=False):
        for name in files:
            path = Path(root) / name
            if not is_macho(path):
                continue
            check_minimum(path, arch, minimum)
            if identity == "-" or path.parent == app / "Contents/MacOS":
                continue
            # Avoid changing the framework binary after its bundle has been sealed.
            # Frameworks get signed as units below. Runtime modules are plain files.
            if not any(part.endswith(".framework") and name == part[:-10]
                       for part in path.relative_to(app).parts):
                entitlements = ["--entitlements", "macos/Runner/Node.entitlements"] if name == "node" else []
                subprocess.run([*sign, *entitlements, path], check=True)
        if identity != "-":
            for name in dirs:
                path = Path(root) / name
                if name.endswith(".framework") and not path.is_symlink():
                    subprocess.run([*sign, path], check=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2])
