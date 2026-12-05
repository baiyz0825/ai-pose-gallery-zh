import threading
import unittest

from comfyui_plugin.wardrobe_models import (
    ALLOWED_CATEGORIES,
    ALLOWED_SET_SLOTS,
    ALLOWED_STATUSES,
    normalize_tags,
    validate_item_patch,
    validate_item_payload,
    validate_set_patch,
    validate_set_payload,
)


class WardrobeModelsTest(unittest.TestCase):
    def test_exports_expected_allowed_values(self):
        self.assertEqual(
            ALLOWED_CATEGORIES,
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
            },
        )
        self.assertEqual(ALLOWED_STATUSES, {"draft", "confirmed", "archived"})
        self.assertEqual(
            ALLOWED_SET_SLOTS,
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
            },
        )

    def test_valid_item_is_normalized(self):
        item = validate_item_payload(
            {
                "name": "  黑色短款夹克  ",
                "category": "outerwear",
                "status": "draft",
                "tags": ["黑色", "短款", "黑色"],
                "attributes": {"color": "黑色", "material": None},
            }
        )

        self.assertEqual(item["name"], "黑色短款夹克")
        self.assertEqual(item["category"], "outerwear")
        self.assertEqual(item["status"], "draft")
        self.assertEqual(item["tags"], ["黑色", "短款"])
        self.assertEqual(item["attributes"]["material"], None)

    def test_allowed_values_are_immutable(self):
        for allowed in (ALLOWED_CATEGORIES, ALLOWED_STATUSES, ALLOWED_SET_SLOTS):
            with self.subTest(allowed=allowed):
                with self.assertRaises(AttributeError):
                    allowed.add("unexpected")
                with self.assertRaises(AttributeError):
                    allowed.remove(next(iter(allowed)))

        self.assertEqual(
            validate_item_payload({"name": "x", "category": "upper"})["category"],
            "upper",
        )
        with self.assertRaisesRegex(ValueError, "category"):
            validate_item_payload({"name": "x", "category": "unexpected"})

    def test_attributes_accept_json_safe_manual_values(self):
        attributes = {
            "color": "black",
            "score": 0.75,
            "enabled": True,
            "empty": None,
            "nested": {"values": [1, False, None, "manual"]},
        }
        item = validate_item_payload(
            {"name": "x", "category": "upper", "attributes": attributes}
        )
        self.assertEqual(item["attributes"], attributes)

    def test_attributes_reject_non_json_safe_values(self):
        invalid_values = (
            object(),
            {"black"},
            b"black",
            {1: "non-string key"},
            float("nan"),
            float("inf"),
            float("-inf"),
            {"nested": {"bad": {"set-value"}}},
        )
        for value in invalid_values:
            with self.subTest(value=repr(value)), self.assertRaisesRegex(
                ValueError, "attributes"
            ):
                validate_item_payload(
                    {"name": "x", "category": "upper", "attributes": value}
                )

    def test_attributes_reject_cyclic_containers(self):
        self_referencing_list = []
        self_referencing_list.append(self_referencing_list)

        cyclic_dict = {}
        cyclic_list = [cyclic_dict]
        cyclic_dict["nested"] = cyclic_list

        for value in (self_referencing_list, cyclic_dict):
            with self.subTest(value_type=type(value).__name__), self.assertRaisesRegex(
                ValueError, "attributes"
            ):
                validate_item_payload(
                    {"name": "x", "category": "upper", "attributes": value}
                )

    def test_attributes_reject_nested_non_finite_numbers_and_non_string_keys(self):
        invalid_values = (
            {"nested": [float("nan")]},
            {"nested": {"values": [float("inf"), float("-inf")]}},
            {"nested": {1: "non-string key"}},
        )
        for value in invalid_values:
            with self.subTest(value=repr(value)), self.assertRaisesRegex(
                ValueError, "attributes"
            ):
                validate_item_payload(
                    {"name": "x", "category": "upper", "attributes": value}
                )

    def test_invalid_attributes_and_fields_raise_value_error_before_deepcopy(self):
        invalid_payloads = (
            {"name": "x", "category": "upper", "attributes": {"bad"}},
            {
                "name": "x",
                "category": "upper",
                "attributes": threading.Lock(),
            },
            {
                "name": "x",
                "category": "upper",
                "attributes": {"nested": threading.Lock()},
            },
        )
        for payload in invalid_payloads:
            with self.subTest(payload=payload), self.assertRaisesRegex(
                ValueError, "attributes"
            ):
                validate_item_payload(payload)

        for payload in (
            {"name": "x", "category": "upper", "image": threading.Lock()},
            {"name": "x", "attributes": threading.Lock()},
            {"name": "x", "cover": threading.Lock()},
        ):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                validator = (
                    validate_item_payload
                    if "category" in payload
                    else validate_set_payload
                )
                validator(payload)

    def test_json_safe_attributes_are_deep_copied(self):
        attributes = {"nested": {"values": ["black", {"score": 0.75}]}}
        item = validate_item_payload(
            {"name": "x", "category": "upper", "attributes": attributes}
        )

        self.assertEqual(item["attributes"], attributes)
        self.assertIsNot(item["attributes"], attributes)
        self.assertIsNot(item["attributes"]["nested"], attributes["nested"])
        self.assertIsNot(
            item["attributes"]["nested"]["values"],
            attributes["nested"]["values"],
        )

    def test_item_rejects_invalid_category_and_status(self):
        with self.assertRaisesRegex(ValueError, "category"):
            validate_item_payload({"name": "x", "category": "unknown"})

        with self.assertRaisesRegex(ValueError, "status"):
            validate_item_payload(
                {"name": "x", "category": "upper", "status": "published"}
            )

    def test_item_name_and_tags_constraints(self):
        with self.assertRaisesRegex(ValueError, "name"):
            validate_item_payload({"name": "   ", "category": "upper"})

        with self.assertRaisesRegex(ValueError, "name"):
            validate_item_payload({"name": "x" * 121, "category": "upper"})

        with self.assertRaisesRegex(ValueError, "tags"):
            validate_item_payload({"name": "x", "category": "upper", "tags": [""]})

        with self.assertRaisesRegex(ValueError, "tags"):
            validate_item_payload(
                {
                    "name": "x",
                    "category": "upper",
                    "tags": [f"tag-{index}" for index in range(31)],
                }
            )

        self.assertEqual(
            normalize_tags(["  黑色 ", "黑色", "短款"]), ["黑色", "短款"]
        )

    def test_create_rejects_client_system_fields_and_unknown_fields(self):
        for field in ("id", "createdAt", "updatedAt"):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, field):
                validate_item_payload(
                    {"name": "x", "category": "upper", field: "client-value"}
                )

        with self.assertRaisesRegex(ValueError, "unknown"):
            validate_item_payload(
                {"name": "x", "category": "upper", "unknown": True}
            )

    def test_item_patch_rejects_empty_and_unknown_updates(self):
        with self.assertRaisesRegex(ValueError, "empty"):
            validate_item_patch({})

        with self.assertRaisesRegex(ValueError, "unknown"):
            validate_item_patch({"notAField": "value"})

        self.assertEqual(
            validate_item_patch({"name": "  新名称 ", "tags": ["a", "a"]}),
            {"name": "新名称", "tags": ["a"]},
        )

    def test_valid_set_and_member_ids(self):
        wardrobe_set = validate_set_payload(
            {
                "name": "通勤套装",
                "status": "confirmed",
                "items": [
                    {"id": "top-1", "slot": "upper"},
                    {"id": "bottom-1", "slot": "lower"},
                    {"id": "shoe-1", "slot": "shoes"},
                ],
            }
        )

        self.assertEqual(wardrobe_set["name"], "通勤套装")
        self.assertEqual(wardrobe_set["status"], "confirmed")
        self.assertEqual(wardrobe_set["items"][0]["id"], "top-1")

        with self.assertRaisesRegex(ValueError, "id"):
            validate_set_payload(
                {"name": "x", "items": [{"id": "  ", "slot": "upper"}]}
            )

    def test_set_rejects_duplicate_slots_and_onepiece_conflict(self):
        with self.assertRaisesRegex(ValueError, "slots"):
            validate_set_payload(
                {
                    "name": "错误套装",
                    "items": [
                        {"id": "a", "slot": "upper"},
                        {"id": "b", "slot": "upper"},
                    ],
                }
            )

        with self.assertRaisesRegex(ValueError, "onepiece"):
            validate_set_payload(
                {
                    "name": "错误套装",
                    "items": [
                        {"id": "dress", "slot": "onepiece"},
                        {"id": "top", "slot": "upper"},
                    ],
                }
            )

        with self.assertRaisesRegex(ValueError, "onepiece"):
            validate_set_payload(
                {
                    "name": "错误套装",
                    "items": [
                        {"id": "dress", "slot": "onepiece"},
                        {"id": "bottom", "slot": "lower"},
                    ],
                }
            )

    def test_set_rejects_invalid_status_slot_and_system_fields(self):
        with self.assertRaisesRegex(ValueError, "status"):
            validate_set_payload({"name": "x", "status": "bad"})

        with self.assertRaisesRegex(ValueError, "slot"):
            validate_set_payload(
                {"name": "x", "items": [{"id": "a", "slot": "invalid"}]}
            )

        for field in ("id", "createdAt", "updatedAt"):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, field):
                validate_set_payload({"name": "x", field: "client-value"})

    def test_set_patch_rejects_empty_and_validates_members(self):
        with self.assertRaisesRegex(ValueError, "empty"):
            validate_set_patch({})

        with self.assertRaisesRegex(ValueError, "slots"):
            validate_set_patch(
                {
                    "items": [
                        {"id": "a", "slot": "shoes"},
                        {"id": "b", "slot": "shoes"},
                    ]
                }
            )

        self.assertEqual(
            validate_set_patch({"name": "  周末 ", "status": "draft"})["name"],
            "周末",
        )


if __name__ == "__main__":
    unittest.main()
