"""Canonical backend feature-dependency state-machine predicates (mirrors src/oskState.ts & FeatureDependencyGates.tla)."""
from __future__ import annotations

TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths


def is_core_assets_configurable(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True once core librime runtime and a primary schema are initialized (even if master enabled is temporarily False)."""
    return bool(state.get("activeRepoId")) and paths.librime_so.is_file()


def is_core_engine_ready(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff librime runtime + primary schema are installed and deployed."""
    return is_core_assets_configurable(paths, state) and (paths.rime_user_dir / "build" / "default.yaml").is_file()


def is_core_lexicon_active(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff the Rime Chinese/bilingual IBus engine (pinyin) is ready and master switch is ON."""
    return bool(state.get("enabled")) and is_core_engine_ready(paths, state)


def is_en_swipe_lexicon_active(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff standalone English 10k swipe lexicon is installed on disk and enabled."""
    enabled_bundles = {str(x) for x in (state.get("enabledBundles") or []) if isinstance(x, str)}
    return ("swipe-en-lexicon" in enabled_bundles) and (paths.bundles_dir / "swipe-en-lexicon" / "en.json").is_file()


def can_enable_swipe_input(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff at least one swipe-capable IBus lexicon engine is active."""
    return is_core_lexicon_active(paths, state) or is_en_swipe_lexicon_active(paths, state)


def is_swipe_effectively_active(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff swipe preference is ON and at least one lexicon engine is active."""
    return bool(state.get("swipeEnabled", False)) and can_enable_swipe_input(paths, state)


def can_configure_swipe_ctc(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff Chinese Rime lexicon and Swipe input are both active (CTC encoder only decodes Pinyin)."""
    return is_core_lexicon_active(paths, state) and is_swipe_effectively_active(paths, state)


def is_online_voice_configured(has_api_key: bool, base_url: str) -> bool:
    """True iff online ASR has an API key or a non-default custom/self-hosted endpoint URL."""
    clean = (base_url or "").strip().lower()
    return bool(
        has_api_key
        or (clean and "api.openai.com" not in clean and "api.elevenlabs.io" not in clean)
    )


def resolve_effective_voice_mode(
    raw_mode: str,
    offline_installed: bool,
    has_api_key: bool,
    base_url: str = "",
) -> str:
    """Single canonical Voice mode resolver shared across rpc_voice, rpc_swipe, and src/oskState.ts."""
    clean_mode = (raw_mode or "").strip()
    if clean_mode in ("local", "online"):
        return clean_mode
    if offline_installed:
        return "local"
    if is_online_voice_configured(has_api_key, base_url):
        return "online"
    return "local"


def is_voice_engine_ready(mode: str, offline_installed: bool, has_api_key: bool, base_url: str) -> bool:
    """True iff the selected Voice ASR backend (local 5-stage bundle or online endpoint) is configured."""
    return bool(offline_installed) if mode == "local" else is_online_voice_configured(has_api_key, base_url)


def can_configure_shuangpin(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True once core librime runtime and primary schema are initialized."""
    return is_core_engine_ready(paths, state)


def is_shuangpin_effectively_active(paths: KBPaths, state: dict[str, Any]) -> bool:
    """True iff Rime engine is active and Shuangpin toggle is ON."""
    sp = state.get("shuangpin")
    return is_core_lexicon_active(paths, state) and bool(isinstance(sp, dict) and sp.get("enabled"))
