"""Local contract/integration tests. boto3 clients are replaced; no AWS calls."""
import copy
import importlib
import json
import os
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from measurement_settings import DEFAULT_SETTINGS, validate_settings, hardware_settings, config_command, sensor_level


class ConditionalFailure(Exception):
    pass


class MemoryDB:
    class exceptions:
        ConditionalCheckFailedException = ConditionalFailure

    def __init__(self):
        self.rows = {}

    def get_item(self, **request):
        key = (request["Key"]["pk"]["S"], request["Key"]["sk"]["S"])
        return {"Item": copy.deepcopy(self.rows[key])} if key in self.rows else {}

    def put_item(self, **request):
        row = request["Item"]
        key = (row["pk"]["S"], row["sk"]["S"])
        old = self.rows.get(key)
        if old and ":previous" in request.get("ExpressionAttributeValues", {}):
            if old["version"] != request["ExpressionAttributeValues"][":previous"]:
                raise ConditionalFailure()
        if old and ":now" in request.get("ExpressionAttributeValues", {}):
            old_time = int(old["receivedAt"]["N"])
            new_time = int(request["ExpressionAttributeValues"][":now"]["N"])
            if old_time > new_time or (" < :now" in request["ConditionExpression"] and old_time == new_time):
                raise ConditionalFailure()
        self.rows[key] = copy.deepcopy(row)


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self.db = MemoryDB()
        self.iot = Mock()
        self.environment = patch.dict(os.environ, {"TABLE": "local-test", "CONFIG_ENDPOINT": "https://local.iot.example",
            "CONFIG_TENANT": "aquaponia-utfpr", "CONFIG_DEVICE": "esp32-smartwater"})
        self.environment.start()
        self.clients = patch("boto3.client", side_effect=lambda service, **kwargs: self.db if service == "dynamodb" else self.iot)
        self.clients.start()
        self.api = importlib.reload(importlib.import_module("api"))
        self.sync = importlib.reload(importlib.import_module("config_sync"))
        self.alerts = importlib.reload(importlib.import_module("alerts"))
        self.tenant = "aquaponia-utfpr"
        self.device = "esp32-smartwater"
        self.db.rows[("USER#operator", "MEMBERSHIP")] = {"tenant": {"S": self.tenant}}
        self.db.rows[("USER#operator", "CONFIG_ACCESS")] = {"tenant": {"S": self.tenant}}
        self.principal = "a" * 64
        self.db.rows[("CERT#" + self.principal, "DEVICE")] = {"configTopic": {"S": self.root + "/config"}}

    def tearDown(self):
        self.clients.stop()
        self.environment.stop()

    @property
    def root(self):
        return "smartwater/v2/" + self.tenant + "/" + self.device

    def request(self, method="GET", body=None):
        event = {"routeKey": method + " /settings", "requestContext": {"authorizer": {"jwt": {"claims": {"sub": "operator", "token_use": "access"}}}}}
        if body is not None:
            event["body"] = json.dumps(body)
        result = self.api.handler(event, None)
        return result["statusCode"], json.loads(result["body"])

    def save(self, changes=None, version=0):
        values = {**DEFAULT_SETTINGS, **(changes or {})}
        return self.request("POST", {"baseVersion": version, "settings": values})

    def mqtt(self, channel, payload, received=1800000000000):
        return {"sourceTopic": self.root + "/config/" + channel, "sourcePrincipal": self.principal,
                "receivedAt": received, "payload": payload}

    def test_defaults_and_authorization(self):
        code, data = self.request()
        self.assertEqual(code, 200)
        self.assertEqual(data["settings"], DEFAULT_SETTINGS)
        self.assertFalse(data["deviceSynced"])
        del self.db.rows[("USER#operator", "CONFIG_ACCESS")]
        self.assertFalse(self.request()[1]["canEdit"])
        self.assertEqual(self.save()[0], 403)
        self.assertNotIn(("CONFIG#" + self.tenant, self.device), self.db.rows)

    def test_save_conflict_and_pending_device(self):
        code, data = self.save({"publish_interval_ms": 600000})
        self.assertEqual(code, 200)
        self.assertEqual(data["version"], 1)
        self.assertFalse(data["deviceSynced"])
        self.assertTrue(self.iot.publish.call_args.kwargs["payload"].startswith(b"SW1,1,600000,"))
        self.assertEqual(self.save()[0], 409)
        self.assertEqual(self.request()[1]["settings"]["publish_interval_ms"], 600000)

    def test_publish_failure_remains_durable_for_reconnection(self):
        from botocore.exceptions import EndpointConnectionError
        self.iot.publish.side_effect = EndpointConnectionError(endpoint_url="https://local.iot.example")
        self.assertEqual(self.save()[0], 200)
        self.iot.publish.side_effect = None
        self.sync.handler(self.mqtt("get", {"version": 0}), None)
        self.assertEqual(self.iot.publish.call_args.kwargs["payload"], config_command(1, DEFAULT_SETTINGS))

    def test_confirmation_requires_actual_matching_values(self):
        self.save({"publish_interval_ms": 600000})
        values = self.request()[1]["settings"]
        self.sync.handler(self.mqtt("state", {"version": 1, "settings": hardware_settings(DEFAULT_SETTINGS)}), None)
        self.assertFalse(self.request()[1]["deviceSynced"])
        report = {"version": 1, "settings": hardware_settings(values)}
        self.sync.handler(self.mqtt("state", report, 1800000001000), None)
        self.assertTrue(self.request()[1]["deviceSynced"])
        self.sync.handler(self.mqtt("state", {"version": 0, "settings": hardware_settings(DEFAULT_SETTINGS)}), None)
        self.assertTrue(self.request()[1]["deviceSynced"])

    def test_unbound_device_and_invalid_reports_rejected(self):
        event = self.mqtt("state", {"version": 1, "settings": hardware_settings(DEFAULT_SETTINGS)})
        event["sourcePrincipal"] = "b" * 64
        self.sync.handler(event, None)
        event = self.mqtt("state", {"version": 1, "settings": {"publish_interval_ms": 10}})
        self.sync.handler(event, None)
        self.assertFalse(any(key[0].startswith("CONFIG_STATE#") for key in self.db.rows))

    def test_validation_rejects_bad_ranges_types_and_unknown_fields(self):
        invalid = [{"publish_interval_ms": 0}, {"publish_interval_ms": 1000}, {"publish_interval_ms": 86400001}, {"poll_interval_ms": True},
            {"stale_after_ms": 1000.1}, {"od_critical": 6}, {"ph_warning_low": 10},
            {"ph_voltage_2_mv": DEFAULT_SETTINGS["ph_voltage_1_mv"]}, {"od_reference_mv": 0},
            {"ph_reference_1": float("nan")}, {"unrecognized": 123}]
        for changes in invalid:
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):
                    validate_settings({**DEFAULT_SETTINGS, **changes})
                self.assertEqual(self.save(changes)[0], 400)
        self.assertEqual(self.save({"publish_interval_ms": 86400000})[0], 200)

    def test_database_race_does_not_overwrite_configuration(self):
        with patch.object(self.db, "put_item", side_effect=ConditionalFailure()):
            self.assertEqual(self.save()[0], 409)
        self.iot.publish.assert_not_called()

    def test_current_device_does_not_receive_redundant_commands(self):
        self.save()
        self.iot.publish.reset_mock()
        self.sync.handler(self.mqtt("get", {"version": 1}), None)
        self.iot.publish.assert_not_called()

    def test_alert_boundaries_are_configurable(self):
        values = {**DEFAULT_SETTINGS, "od_critical": 4, "od_warning": 6, "tds_warning": 300}
        self.assertEqual(sensor_level("dissolved_oxygen", 3.5, values), "danger")
        self.assertEqual(sensor_level("dissolved_oxygen", 5, values), "warn")
        self.assertEqual(sensor_level("tds", 300, values), "warn")
        self.assertIsNone(sensor_level("turbidity", None, values))

    def test_telegram_uses_saved_limits_and_skips_missing_values(self):
        self.save({"tds_warning": 250})
        event = {"sourceTopic": "smartwater/telemetry", "sourcePrincipal": self.principal,
                 "receivedAt": 1800000000000, "payload": {"tds": 280, "turbidity": None}}
        with patch.object(self.alerts, "send_telegram") as send:
            self.alerts.handler(event, None)
            self.assertEqual(send.call_count, 1)
            self.assertIn("ATENÇÃO", send.call_args.args[0])
            self.alerts.handler(event, None)
            self.assertEqual(send.call_count, 1)
            event["receivedAt"] += 1000
            event["payload"] = {"tds": None}
            self.alerts.handler(event, None)
            self.assertEqual(send.call_count, 1)
            event["receivedAt"] += 1000
            event["payload"] = {"tds": 240}
            self.alerts.handler(event, None)
            self.assertEqual(send.call_count, 2)
            self.assertIn("NORMALIZADO", send.call_args.args[0])

    def test_rendered_infrastructure_has_executable_inline_sources(self):
        import manage
        import yaml
        class CloudFormationLoader(yaml.SafeLoader):
            pass
        CloudFormationLoader.add_multi_constructor("!", lambda loader, tag, node:
            loader.construct_scalar(node) if isinstance(node, yaml.ScalarNode) else
            loader.construct_sequence(node) if isinstance(node, yaml.SequenceNode) else loader.construct_mapping(node))
        rendered = manage.build()
        self.assertNotRegex(rendered, r"__[A-Z_]+_CODE__")
        template = yaml.load(rendered, Loader=CloudFormationLoader)
        for name, resource in template["Resources"].items():
            source = resource.get("Properties", {}).get("Code", {}).get("ZipFile")
            if source:
                compile(source, name + ".py", "exec")
                self.assertNotIn("from measurement_settings import", source)
        self.assertEqual(template["Resources"]["SettingsWriteRoute"]["Properties"]["RouteKey"], "POST /settings")
        self.assertEqual(template["Resources"]["Alerts"]["Condition"], "TelegramEnabled")


    def test_admin_permissions(self):
        self.environment.stop()
        self.environment.start()
        os.environ["USER_POOL"] = "pool"
        uid = "a1111111-1111-1111-1111-111111111111"
        target = "b2222222-2222-2222-2222-222222222222"
        for sub in (uid, target):
            self.db.rows[("USER#" + sub, "MEMBERSHIP")] = {"tenant": {"S": self.tenant}}
        self.db.rows[("USER#" + uid, "CONFIG_ACCESS")] = {"tenant": {"S": self.tenant}, "role": {"S": "owner"}}
        def call(actor, user=None, role="operator", old="visitor"):
            event = {"routeKey": ("POST" if user else "GET") + " /users",
                     "requestContext": {"authorizer": {"jwt": {"claims": {"sub": actor, "token_use": "access"}}}},
                     "body": json.dumps({"id": user, "role": role, "previous": old})}
            return self.api.handler(event, None)["statusCode"]
        self.iot.list_users.return_value = {"Users": []}
        self.iot.admin_get_user.return_value = {"Enabled": True, "UserStatus": "CONFIRMED",
            "UserAttributes": [{"Name": "sub", "Value": target}]}
        self.assertEqual(call("operator"), 403)
        self.assertEqual(call(uid), 200)
        self.assertEqual(call(uid, uid), 403)
        self.assertEqual(call(uid, target, "root"), 400)
        self.assertEqual(call(uid, target), 200)
        self.assertEqual(self.api.user_role(target, self.tenant)[0], "operator")
        self.assertEqual(call(target, uid), 403)
        self.assertEqual(call(uid, target, "admin"), 409)
        self.assertEqual(call(uid, target, "admin", "operator"), 200)
        self.assertEqual(call(target), 200)
        self.assertEqual(call(target, uid, "visitor", "admin"), 403)
        self.assertEqual(call(uid, target, "visitor", "admin"), 200)
        self.assertEqual(call(target), 403)
        self.db.rows[("USER#" + target, "MEMBERSHIP")] = {"tenant": {"S": "other"}}
        self.assertEqual(call(uid, target), 403)


if __name__ == "__main__":
    unittest.main()
