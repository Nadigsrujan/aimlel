"""Apply bounded unified text edits to in-memory copies of pinned Git blobs."""

from .changes import HUNK
from .snapshots import MAX_SOURCE, python_path


def _path(header, prefix):
    path = header[4:].split("\t", 1)[0]
    if path == "/dev/null":
        return None
    if path.startswith(prefix):
        path = path[2:]
    return python_path(path)


def sources(snapshot, patch):
    lines = patch.splitlines()
    positions = [
        i
        for i, line in enumerate(lines[:-1])
        if line.startswith("--- ")
        and lines[i + 1].startswith("+++ ")
        and i + 2 < len(lines)
        and HUNK.match(lines[i + 2])
    ]
    if not 1 <= len(positions) <= 12:
        raise ValueError("Supply a unified patch with one to twelve Python files")
    result = {}
    for index, end in zip(positions, positions[1:] + [len(lines)]):
        old_path, new_path = _path(lines[index], "a/"), _path(lines[index + 1], "b/")
        path = new_path or old_path
        if (
            not path
            or path in result
            or (old_path and new_path and old_path != new_path)
        ):
            raise ValueError(
                "Each patch section must describe a distinct file; file renames need before and after source"
            )
        before = snapshot.source(old_path) if old_path else ""
        if not old_path and snapshot.source(path, missing_ok=True) is not None:
            raise ValueError(f"Patch adds a file already present: {path}")
        original = before.splitlines()
        written, position, offset = [], 0, index + 2
        final_newline = before.endswith(("\n", "\r"))
        while offset < end:
            match = HUNK.match(lines[offset])
            if not match:
                if lines[offset] and not lines[offset].startswith(
                    ("diff --git ", "index ", "new file mode ", "deleted file mode ")
                ):
                    raise ValueError(f"Unexpected patch data for {path}")
                offset += 1
                continue
            old_start, old_count, new_start, new_count = (
                int(value) if value is not None else 1 for value in match.groups()
            )
            start = old_start - 1 if old_count else old_start
            expected_new = new_start - 1 if new_count else new_start
            if (
                not position <= start <= len(original)
                or expected_new != len(written) + start - position
            ):
                raise ValueError(f"Invalid hunk offsets for {path}")
            written.extend(original[position:start])
            position, offset = start, offset + 1
            read, added = 0, 0
            while read < old_count or added < new_count:
                if offset >= end or not lines[offset]:
                    raise ValueError(f"Truncated patch hunk for {path}")
                marker, text = lines[offset][0], lines[offset][1:]
                if marker in ("-", " "):
                    if (
                        read >= old_count
                        or position >= len(original)
                        or original[position] != text
                    ):
                        raise ValueError(
                            f"Patch context does not match {path} at line {position + 1}"
                        )
                    position, read = position + 1, read + 1
                if marker in ("+", " "):
                    if added >= new_count:
                        raise ValueError(f"Too many new lines in the hunk for {path}")
                    written.append(text)
                    added += 1
                if marker not in ("-", "+", " "):
                    raise ValueError(f"Invalid patch line in {path}")
                offset += 1
                no_newline = (
                    offset < end and lines[offset] == r"\ No newline at end of file"
                )
                if no_newline:
                    offset += 1
                if position == len(original) and marker in ("+", " "):
                    final_newline = not no_newline
        written.extend(original[position:])
        if new_path is None and written:
            raise ValueError(f"A deletion patch must remove all lines of {path}")
        after = "\n".join(written) + ("\n" if written and final_newline else "")
        if len(after.encode("utf-8")) > MAX_SOURCE:
            raise ValueError(f"Patched source exceeds the size limit for {path}")
        result[path] = before, after
    return result
