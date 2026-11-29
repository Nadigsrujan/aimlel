"""Apply bounded unified text edits to in-memory copies of pinned Git blobs."""

import re

from .changes import HUNK
from .snapshots import MAX_SOURCE, python_path

GIT_HEADER = re.compile(r"^diff --git a/(\S+) b/(\S+)$")


class PatchError(ValueError):
    """A patch problem with a stable machine-readable code.

    Codes: ``malformed_context`` (context or removed lines differ from the
    pinned source), ``rename_unresolved`` (a file rename, whose identity the
    analysis does not assert), ``invalid_patch`` (structure, offsets or limits).
    """

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _path(header, prefix):
    path = header[4:].split("\t", 1)[0]
    if path == "/dev/null":
        return None
    if path.startswith(prefix):
        path = path[2:]
    return python_path(path)


def _header_only(lines):
    """Git writes new or deleted empty files as headers without hunks."""
    found = []
    for index, line in enumerate(lines):
        match = GIT_HEADER.match(line)
        if not match:
            continue
        block = []
        for following in lines[index + 1 :]:
            if following.startswith(("diff --git ", "--- ")):
                break
            block.append(following)
        else:
            following = None
        if following is not None and following.startswith("--- "):
            continue
        old, new = match.groups()
        if any(item.startswith("new file mode ") for item in block):
            found.append(("added", python_path(new)))
        elif any(item.startswith("deleted file mode ") for item in block):
            found.append(("deleted", python_path(old)))
        elif any(item.startswith(("rename from ", "similarity index ")) for item in block):
            raise PatchError(
                "rename_unresolved",
                f"Renaming {old} to {new} is not analyzed; supply the deletion and the addition as separate files",
            )
    return found


def entries(snapshot, patch):
    """Return ``{path: {"status", "before", "after"}}`` in patch order.

    ``status`` is ``added``, ``deleted`` or ``modified`` and comes from the patch
    headers, so an emptied file (``modified`` with empty ``after``) stays
    distinct from a deleted file and from an added empty file.
    """
    lines = patch.splitlines()
    positions = [
        i
        for i, line in enumerate(lines[:-1])
        if line.startswith("--- ")
        and lines[i + 1].startswith("+++ ")
        and i + 2 < len(lines)
        and HUNK.match(lines[i + 2])
    ]
    empty = _header_only(lines)
    if not 1 <= len(positions) + len(empty) <= 12:
        raise PatchError(
            "invalid_patch", "Supply a unified patch with one to twelve Python files"
        )
    result = {}
    for status, path in empty:
        exists = snapshot.source(path, missing_ok=True)
        if status == "added" and exists is not None:
            raise PatchError("invalid_patch", f"Patch adds a file already present: {path}")
        if status == "deleted" and exists is None:
            raise PatchError("invalid_patch", f"{path} is absent from the selected revision")
        if status == "deleted" and exists:
            raise PatchError(
                "invalid_patch", f"A deletion patch must remove all lines of {path}"
            )
        result[path] = {"status": status, "before": "", "after": ""}
    for index, end in zip(positions, positions[1:] + [len(lines)]):
        old_path, new_path = _path(lines[index], "a/"), _path(lines[index + 1], "b/")
        path = new_path or old_path
        if old_path and new_path and old_path != new_path:
            raise PatchError(
                "rename_unresolved",
                "Each patch section must describe a distinct file; file renames need before and after source",
            )
        if not path or path in result:
            raise PatchError(
                "invalid_patch",
                "Each patch section must describe a distinct file; file renames need before and after source",
            )
        before = snapshot.source(old_path) if old_path else ""
        if not old_path and snapshot.source(path, missing_ok=True) is not None:
            raise PatchError("invalid_patch", f"Patch adds a file already present: {path}")
        original = before.splitlines()
        written, position, offset = [], 0, index + 2
        final_newline = before.endswith(("\n", "\r"))
        while offset < end:
            match = HUNK.match(lines[offset])
            if not match:
                if lines[offset] and not lines[offset].startswith(
                    ("diff --git ", "index ", "new file mode ", "deleted file mode ")
                ):
                    raise PatchError("invalid_patch", f"Unexpected patch data for {path}")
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
                raise PatchError("invalid_patch", f"Invalid hunk offsets for {path}")
            written.extend(original[position:start])
            position, offset = start, offset + 1
            read, added = 0, 0
            while read < old_count or added < new_count:
                if offset >= end or not lines[offset]:
                    raise PatchError("invalid_patch", f"Truncated patch hunk for {path}")
                marker, text = lines[offset][0], lines[offset][1:]
                if marker in ("-", " "):
                    if (
                        read >= old_count
                        or position >= len(original)
                        or original[position] != text
                    ):
                        raise PatchError(
                            "malformed_context",
                            f"Patch context does not match {path} at line {position + 1}",
                        )
                    position, read = position + 1, read + 1
                if marker in ("+", " "):
                    if added >= new_count:
                        raise PatchError(
                            "invalid_patch", f"Too many new lines in the hunk for {path}"
                        )
                    written.append(text)
                    added += 1
                if marker not in ("-", "+", " "):
                    raise PatchError("invalid_patch", f"Invalid patch line in {path}")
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
            raise PatchError(
                "invalid_patch", f"A deletion patch must remove all lines of {path}"
            )
        after = "\n".join(written) + ("\n" if written and final_newline else "")
        if len(after.encode("utf-8")) > MAX_SOURCE:
            raise PatchError(
                "invalid_patch", f"Patched source exceeds the size limit for {path}"
            )
        status = "added" if old_path is None else "deleted" if new_path is None else "modified"
        result[path] = {"status": status, "before": before, "after": after}
    return result


def sources(snapshot, patch):
    """Compatibility view used by change classification and verification."""
    return {
        path: (entry["before"], entry["after"])
        for path, entry in entries(snapshot, patch).items()
    }
