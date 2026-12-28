"""Manage user custom phrases (custom_phrase.txt) for Rime pin/boost."""
from __future__ import annotations

import re
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any

from .paths import KBPaths, ensure_owned_by_target_user

CODE_RE = re.compile(r"^[a-z]+(?: [a-z]+)*$")

HEADER = """# Rime table
# coding: utf-8
#@/db_name	custom_phrase.txt
#@/db_type	tabledb
#
# Keyboard Buddy 个人置顶短语（词条	编码	权重）
"""


def parse_custom_phrases(content: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = raw_line.split("\t")
        if len(parts) < 2:
            continue
        word = parts[0].strip()
        code = parts[1].strip().lower()
        weight = 100000
        if len(parts) >= 3:
            try:
                weight = int(parts[2].strip())
            except ValueError:
                weight = 100000
        if word and code:
            items.append({"word": word, "code": code, "weight": weight})
    return items


def serialize_custom_phrases(items: list[dict[str, Any]]) -> str:
    lines = [HEADER.rstrip("\n")]
    for it in items:
        lines.append(f"{it['word']}\t{it['code']}\t{int(it.get('weight', 100000))}")
    return "\n".join(lines) + "\n"


def list_phrases(paths: KBPaths) -> list[dict[str, Any]]:
    if not paths.custom_phrase_file.is_file():
        return []
    return parse_custom_phrases(paths.custom_phrase_file.read_text(encoding="utf-8"))


def save_phrases(paths: KBPaths, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    from .paths import _get_state_mutation_lock, atomic_write_text_no_follow, ensure_real_directory_chain

    with _get_state_mutation_lock():
        if paths.data_dir.is_symlink():
            raise ValueError("Unsafe data_dir: symbolic links are not allowed")
        ensure_real_directory_chain(paths.data_dir, paths.rime_user_dir, create=True)
        atomic_write_text_no_follow(
            paths.custom_phrase_file,
            serialize_custom_phrases(items),
            user=paths.user,
            anchor_root=paths.rime_user_dir,
            skip_if_unchanged=True,
        )
        return items


def upsert_phrase(paths: KBPaths, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
    clean_word = word.strip()
    clean_code = " ".join(code.strip().lower().split())
    if not clean_word or any(c in clean_word for c in ("\t", "\r", "\n")):
        raise ValueError("词条不能为空且不能包含制表符或换行")
    if not CODE_RE.match(clean_code):
        raise ValueError("拼音编码仅支持小写字母与空格（如 hshwk 或 hei shen hua）")
    clean_weight = max(1, min(int(weight), 10_000_000))

    items = list_phrases(paths)
    updated = False
    for it in items:
        if it["word"] == clean_word and it["code"] == clean_code:
            it["weight"] = clean_weight
            updated = True
            break
    if not updated:
        items.insert(0, {"word": clean_word, "code": clean_code, "weight": clean_weight})
    return save_phrases(paths, items)


def delete_phrase(paths: KBPaths, word: str, code: str) -> list[dict[str, Any]]:
    clean_word = word.strip()
    clean_code = " ".join(code.strip().lower().split())
    items = [
        it
        for it in list_phrases(paths)
        if not (it["word"] == clean_word and it["code"] == clean_code)
    ]
    return save_phrases(paths, items)
