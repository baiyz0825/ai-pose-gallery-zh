"""Pure validation and normalization for Wardrobe API payloads.

This module deliberately has no ComfyUI, filesystem, or model dependencies.  It
only validates client data and returns a normalized copy of the payload.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any


ALLOWED_CATEGORIES = frozenset(
    {
        "upper",
        "lower",
        "onepiece",
        "outerwear",
        "underwear",
        "socks",
        "shoes",
        "accessory",
        "other",
    }
)
ALLOWED_STATUSES = frozenset({"draft", "confirmed", "archived"})
ALLOWED_SET_SLOTS = frozenset(
    {
        "head",
        "upper",
        "outerwear",
        "lower",
        "onepiece",
        "underwear",
        "socks",
        "shoes",
        "accessory",
    }
)

# Descriptive aliases keep the contract convenient for callers that distinguish
# item categories and set slots in their own type definitions.
ALLOWED_ITEM_CATEGORIES = ALLOWED_CATEGORIES
ALLOWED_ITEM_STATUSES = ALLOWED_STATUSES
ALLOWED_SLOTS = ALLOWED_SET_SLOTS

_ITEM_FIELDS = {
    "name",
    "category",
    "status",
    "tags",
    "attributes",
    "image",
    "thumbnail",
}
_SET_FIELDS = {
    "name",
    "status",
    "items",
    "members",
    "tags",
    "attributes",
    "cover",
}
_SYSTEM_FIELDS = {"id", "createdAt", "updatedAt"}
_MEMBER_FIELDS = {"id", "slot"}


def _require_mapping(payload: Any, payload_name: str) -> Mapping[str, Any]:
    if not isinstance(payload, Mapping):
        raise ValueError(f"{payload_name} must be an object")
    return payload


def _reject_unknown_fields(payload: Mapping[str, Any], allowed: set[str]) -> None:
    unknown = set(payload) - allowed
    if unknown:
        names = ", ".join(sorted(str(field) for field in unknown))
        raise ValueError(f"unknown field(s): {names}")


def _validate_name(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("name must be a string")
    normalized = value.strip()
    if not 1 <= len(normalized) <= 120:
        raise ValueError("name must be 1-120 characters after trimming")
    return normalized


def _validate_status(value: Any) -> str:
    if not isinstance(value, str) or value not in ALLOWED_STATUSES:
        raise ValueError(f"status must be one of {sorted(ALLOWED_STATUSES)}")
    return value


def _validate_attributes(value: Any, _active_ids: set[int] | None = None) -> Any:
    """Validate and copy a JSON-safe value supplied by a human."""

    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("attributes must contain finite numbers")
        return value

    if isinstance(value, (list, dict)):
        if _active_ids is None:
            _active_ids = set()
        value_id = id(value)
        if value_id in _active_ids:
            raise ValueError("attributes must not contain cyclic containers")
        _active_ids.add(value_id)
        try:
            if isinstance(value, list):
                return [_validate_attributes(item, _active_ids) for item in value]

            normalized: dict[str, Any] = {}
            for key, item in value.items():
                if not isinstance(key, str):
                    raise ValueError("attributes object keys must be strings")
                normalized[key] = _validate_attributes(item, _active_ids)
            return normalized
        finally:
            _active_ids.remove(value_id)

    raise ValueError("attributes must contain only JSON-safe values")


def _copy_payload_fields(payload: Mapping[str, Any]) -> dict[str, Any]:
    normalized_attributes = None
    if "attributes" in payload:
        normalized_attributes = _validate_attributes(payload["attributes"])

    try:
        result = {key: deepcopy(value) for key, value in payload.items()}
    except Exception as exc:
        raise ValueError("payload fields must be deepcopy-able") from exc

    if "attributes" in payload:
        result["attributes"] = normalized_attributes
    return result


def normalize_tags(tags: Sequence[Any]) -> list[str]:
    """Trim, de-duplicate, and validate tags while retaining input order."""

    if isinstance(tags, (str, bytes)) or not isinstance(tags, Sequence):
        raise ValueError("tags must be a list")

    normalized: list[str] = []
    seen: set[str] = set()
    for tag in tags:
        if not isinstance(tag, str):
            raise ValueError("tags must contain strings")
        tag = tag.strip()
        if not 1 <= len(tag) <= 40:
            raise ValueError("tags must contain values of 1-40 characters after trimming")
        if tag not in seen:
            seen.add(tag)
            normalized.append(tag)

    if len(normalized) > 30:
        raise ValueError("tags must contain at most 30 values")
    return normalized


def _validate_item_fields(payload: Mapping[str, Any], *, patch: bool) -> dict[str, Any]:
    _reject_unknown_fields(payload, _ITEM_FIELDS)
    if not patch and "name" not in payload:
        raise ValueError("name is required")
    if not patch and "category" not in payload:
        raise ValueError("category is required")

    result = _copy_payload_fields(payload)
    if "name" in payload:
        result["name"] = _validate_name(payload["name"])
    if "category" in payload:
        if not isinstance(payload["category"], str) or payload["category"] not in ALLOWED_CATEGORIES:
            raise ValueError(f"category must be one of {sorted(ALLOWED_CATEGORIES)}")
        result["category"] = payload["category"]
    if "status" in payload:
        result["status"] = _validate_status(payload["status"])
    elif not patch:
        result["status"] = "draft"
    if "tags" in payload:
        result["tags"] = normalize_tags(payload["tags"])
    elif not patch:
        result["tags"] = []
    if "attributes" in payload:
        result["attributes"] = _validate_attributes(payload["attributes"])
    return result


def validate_item_payload(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Validate a create-item payload and return its normalized copy."""

    payload = _require_mapping(payload, "item payload")
    forbidden = set(payload) & _SYSTEM_FIELDS
    if forbidden:
        names = ", ".join(sorted(forbidden))
        raise ValueError(f"create payload cannot include system field(s): {names}")
    return _validate_item_fields(payload, patch=False)


def validate_item_patch(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Validate a non-empty partial item update."""

    payload = _require_mapping(payload, "item patch")
    if not payload:
        raise ValueError("patch update cannot be empty")
    forbidden = set(payload) & _SYSTEM_FIELDS
    if forbidden:
        names = ", ".join(sorted(forbidden))
        raise ValueError(f"patch cannot include system field(s): {names}")
    return _validate_item_fields(payload, patch=True)


def _validate_member(member: Any) -> dict[str, str]:
    member = _require_mapping(member, "set member")
    _reject_unknown_fields(member, _MEMBER_FIELDS)
    if "id" not in member:
        raise ValueError("set member id is required")
    if not isinstance(member["id"], str) or not member["id"].strip():
        raise ValueError("set member id must be a non-empty string")
    if "slot" not in member:
        raise ValueError("set member slot is required")
    if not isinstance(member["slot"], str) or member["slot"] not in ALLOWED_SET_SLOTS:
        raise ValueError(f"slot must be one of {sorted(ALLOWED_SET_SLOTS)}")
    return {"id": member["id"], "slot": member["slot"]}


def _validate_members(members: Any) -> list[dict[str, str]]:
    if isinstance(members, (str, bytes)) or not isinstance(members, Sequence):
        raise ValueError("items must be a list")

    normalized: list[dict[str, str]] = []
    slots: set[str] = set()
    for member in members:
        member = _validate_member(member)
        slot = member["slot"]
        if slot in slots:
            raise ValueError(f"set slots may contain at most one member: {slot}")
        slots.add(slot)
        normalized.append(member)

    if "onepiece" in slots and ({"upper", "lower"} & slots):
        raise ValueError("onepiece cannot be combined with upper or lower slots")
    return normalized


def _validate_set_fields(payload: Mapping[str, Any], *, patch: bool) -> dict[str, Any]:
    _reject_unknown_fields(payload, _SET_FIELDS)
    if not patch and "name" not in payload:
        raise ValueError("name is required")

    has_items = "items" in payload
    has_members = "members" in payload
    if has_items and has_members:
        raise ValueError("set payload cannot include both items and members")

    result = _copy_payload_fields(payload)
    if "name" in payload:
        result["name"] = _validate_name(payload["name"])
    if "status" in payload:
        result["status"] = _validate_status(payload["status"])
    elif not patch:
        result["status"] = "draft"
    if has_items:
        result["items"] = _validate_members(payload["items"])
    elif has_members:
        result["members"] = _validate_members(payload["members"])
    elif not patch:
        result["items"] = []
    if "tags" in payload:
        result["tags"] = normalize_tags(payload["tags"])
    elif not patch:
        result["tags"] = []
    if "attributes" in payload:
        result["attributes"] = _validate_attributes(payload["attributes"])
    return result


def validate_set_payload(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Validate a create-set payload and return its normalized copy."""

    payload = _require_mapping(payload, "set payload")
    forbidden = set(payload) & _SYSTEM_FIELDS
    if forbidden:
        names = ", ".join(sorted(forbidden))
        raise ValueError(f"create payload cannot include system field(s): {names}")
    return _validate_set_fields(payload, patch=False)


def validate_set_patch(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Validate a non-empty partial set update."""

    payload = _require_mapping(payload, "set patch")
    if not payload:
        raise ValueError("patch update cannot be empty")
    forbidden = set(payload) & _SYSTEM_FIELDS
    if forbidden:
        names = ", ".join(sorted(forbidden))
        raise ValueError(f"patch cannot include system field(s): {names}")
    return _validate_set_fields(payload, patch=True)


__all__ = [
    "ALLOWED_CATEGORIES",
    "ALLOWED_ITEM_CATEGORIES",
    "ALLOWED_ITEM_STATUSES",
    "ALLOWED_SET_SLOTS",
    "ALLOWED_SLOTS",
    "ALLOWED_STATUSES",
    "normalize_tags",
    "validate_item_patch",
    "validate_item_payload",
    "validate_set_patch",
    "validate_set_payload",
]
