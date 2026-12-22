"""The job server behind "Fill with a prompt": serves the built app and runs fills on this PC, one at a time.
What the page and the server say to each other: src/features/fill/contract.ts."""
from pathlib import Path

HERE = Path(__file__).resolve().parent
DIST = HERE.parent / 'dist'
STATE = HERE / 'state'
CONFIG = HERE / 'config.json'

MAX_PIXELS = 1_100_000  # past this the model spills out of an 11 GB card and a step takes minutes
MULTIPLE = 32


class FillError(Exception):
    """A fill that can't be made. The message is a sentence for the person who asked for it."""


class Cancelled(Exception):
    """The person stopped this fill."""


class Requeue(Exception):
    """The image engine no longer knows this fill: put it back in the queue."""
