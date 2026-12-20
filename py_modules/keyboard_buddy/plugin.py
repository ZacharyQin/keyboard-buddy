"""Decky Loader RPC facade (skeleton — pending M1/M2 implementation)."""
from pathlib import Path


class Plugin:
    def __init__(self):
        self._plugin_dir: Path | None = None
        self._settings_dir: Path | None = None

    async def _main(self):
        import decky
        self._plugin_dir = Path(decky.DECKY_PLUGIN_DIR)
        self._settings_dir = Path(decky.DECKY_PLUGIN_SETTINGS_DIR)

    async def _unload(self):
        pass
