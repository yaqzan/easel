"""What makes the pictures. jobs.py only knows this interface; comfy.py is the real one, FakeEngine answers without a model."""
from . import FillError
from .files import flat_png, png_size
from .graphs import MODELS


class Engine:
    loaded: str | None = None  # the model the next fill would find ready

    def models(self) -> list[dict]:
        """id, name, note, ask, reference and ready, in the order the page lists them."""
        raise NotImplementedError

    def blocked(self) -> str | None:
        """Asked just before a fill starts: what it has to wait for, in plain words, or None."""

    def run(self, run) -> bytes:
        """Make one fill (jobs.Run) and return a PNG. Raises FillError, Cancelled or Requeue."""
        raise NotImplementedError

    def idle(self) -> None:
        """Called every few seconds while there is nothing to do."""


class FakeEngine(Engine):
    """Takes `seconds` and gives the picture back unchanged. "colour" in the prompt: a flat colour. "fail": fails."""

    def __init__(self, seconds: float):
        self.seconds = seconds

    def models(self):
        return [{'id': k, 'name': m['name'], 'note': m['note'], 'ask': m['ask'], 'reference': m.get('reference', False), 'ready': True} for k, m in MODELS.items()]

    def run(self, run):
        warm, picture, steps = self.loaded == run.job['model'], run.picture(), 8
        phases = [*([] if warm else ['Starting the image engine', 'Loading the model']),
                  *(f'Drawing {n} of {steps}' for n in range(1, steps + 1)), 'Finishing']
        for n, phase in enumerate(phases):
            run.phase(phase)
            run.sleep(self.seconds / len(phases))
            if 'fail' in run.job['prompt'] and n == len(phases) // 2:
                raise FillError('The graphics card ran out of memory. Close other programs that use it and try again.')
        self.loaded = run.job['model']
        return flat_png(*png_size(picture), b'\x1e\x96\x8c') if 'colour' in run.job['prompt'] else picture
