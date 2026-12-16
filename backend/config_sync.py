"""Accept authenticated device reports and answer configuration sync requests."""
import json
import os
import re

import boto3
from measurement_settings import read_settings, hardware_matches, config_command, DEFAULT_SETTINGS, validate_settings

db = boto3.client("dynamodb")
TABLE = os.environ["TABLE"]
CONFIG_TOPIC = re.compile(r"smartwater/v2/([a-z0-9][a-z0-9-]{0,62})/([a-z0-9][a-z0-9-]{0,62})/config/(get|state)")


def handler(event, context):
    match = CONFIG_TOPIC.fullmatch(event.get("sourceTopic", ""))
    principal = event.get("sourcePrincipal", "")
    payload = event.get("payload")
    received = event.get("receivedAt")
    if not match or not re.fullmatch(r"[a-f0-9]{64}", principal) or not isinstance(payload, dict):
        return
    if type(received) is not int or not 10**12 <= received < 10**13:
        return
    tenant, device, channel = match.groups()
    root = f"smartwater/v2/{tenant}/{device}/config"
    binding = db.get_item(TableName=TABLE, Key={"pk": {"S": "CERT#" + principal}, "sk": {"S": "DEVICE"}},
                          ConsistentRead=True).get("Item", {})
    if binding.get("configTopic", {}).get("S") != root:
        return
    version = payload.get("version")
    if type(version) is not int or not 0 <= version <= 2147483647:
        return
    if channel == "get":
        desired = read_settings(db, TABLE, tenant, device)
        if desired["version"] and desired["version"] != version:
            boto3.client("iot-data", endpoint_url=os.environ["CONFIG_ENDPOINT"]).publish(
                topic=root + "/set", qos=1, retain=False,
                payload=config_command(desired["version"], desired["settings"]))
        return
    settings = payload.get("settings")
    # Match the full hardware key set and apply the same bounds as the HTTP API.
    if not hardware_matches(settings or {}, settings):
        return
    try:
        validate_settings({**DEFAULT_SETTINGS, **settings})
    except (ValueError, TypeError):
        return
    report = json.dumps({"version": version, "settings": settings, "receivedAt": received}, allow_nan=False)
    try:
        db.put_item(TableName=TABLE, Item={
            "pk": {"S": "CONFIG_STATE#" + tenant}, "sk": {"S": device},
            "reading": {"S": report}, "receivedAt": {"N": str(received)},
        }, ConditionExpression="attribute_not_exists(receivedAt) OR receivedAt <= :now",
            ExpressionAttributeValues={":now": {"N": str(received)}})
    except db.exceptions.ConditionalCheckFailedException:
        pass
