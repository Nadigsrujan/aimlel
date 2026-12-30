"""Plain-language messages for failed repository downloads; raw output is kept separately."""

NOT_FOUND = (
    "Repository not found. Check the spelling of the address. "
    "Private repositories cannot be added."
)
NO_PYTHON = (
    "No Python files found. Neural Cartographer only analyses Python code, "
    "so this repository was not added."
)
GENERIC = (
    "This repository could not be added. Press Retry; if it fails again, "
    "the technical details under Recent indexing jobs say why."
)

# First match wins. Every marker is compared in lower case.
RULES = [
    (("repository not found", "could not read username", "authentication failed"), NOT_FOUND),
    (
        ("unable to update url base from redirection", "returned error: 301", "returned error: 302"),
        "This repository has moved or been renamed on GitHub. Open it in your browser "
        "and paste its current address.",
    ),
    (
        (
            "could not resolve host",
            "failed to connect",
            "could not connect to server",
            "connection timed out",
            "connection was reset",
            "operation timed out",
            "network is unreachable",
        ),
        "GitHub could not be reached. Check your internet connection, then press Retry.",
    ),
    (
        ("early eof", "rpc failed", "unexpected disconnect", "the remote end hung up"),
        "The download from GitHub was interrupted. Press Retry.",
    ),
    (
        ("no space left on device", "not enough space on the disk"),
        "There is not enough free disk space to download this repository.",
    ),
    (("'rev-parse', 'head'",), "This repository is empty: it has no commits yet."),
    (
        ("one-hour or 2 gib repository limit",),
        "This repository is too large: the limit is 2 GB and one hour.",
    ),
]


def explain(raw):
    """Translate raw process output into one sentence a user can act on."""
    text = str(raw).lower()
    for markers, message in RULES:
        if any(marker in text for marker in markers):
            return message
    return GENERIC
