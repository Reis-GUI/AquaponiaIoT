import hashlib
import json
import math
import os
import re

import boto3


db = boto3.client("dynamodb")
TABLE = os.environ["TABLE"]
LEGACY_TOPIC = "smartwater/telemetry"
TOPIC = re.compile(r"smartwater/v2/([a-z0-9][a-z0-9-]{0,62})/([a-z0-9][a-z0-9-]{0,62})/(telemetry|led/state)")
FIELDS = ("turbidity", "air_temp", "water_temp", "humidity", "tds", "flow", "ph", "dissolved_oxygen")


def handler(event, context):
    source = event.get("sourceTopic", "")
    topic = TOPIC.fullmatch(source)
    legacy = source == LEGACY_TOPIC and event.get("sourceClient") == "esp32-smartwater"
    payload = event.get("payload")
    received = event.get("receivedAt")
    if not (topic or legacy) or not isinstance(payload, dict) or type(received) is not int:
        return
    if not 10**12 <= received < 10**13:
        return
    tenant, device, channel = topic.groups() if topic else ("aquaponia-utfpr", "esp32-smartwater", "telemetry")
    principal = event.get("sourcePrincipal", "")
    if not re.fullmatch(r"[a-f0-9]{64}", principal):
        return
    binding = db.get_item(
        TableName=TABLE,
        Key={"pk": {"S": f"CERT#{principal}"}, "sk": {"S": "DEVICE"}},
        ConsistentRead=True,
    ).get("Item", {})
    root = f"smartwater/v2/{tenant}/{device}"
    if channel == "led/state":
        if binding.get("ledTopic", {}).get("S") != root + "/led/state":
            return
        command = payload.get("id")
        if type(payload.get("on")) is not bool or not isinstance(command, str) or not re.fullmatch(r"(?:[a-f0-9]{32})?", command):
            return
        state = json.dumps({"id": command, "on": payload["on"], "receivedAt": received})
        try:
            db.put_item(TableName=TABLE, Item={
                "pk": {"S": f"LED#{tenant}"}, "sk": {"S": device}, "reading": {"S": state},
                "receivedAt": {"N": str(received)},
            }, ConditionExpression="attribute_not_exists(receivedAt) OR receivedAt <= :now",
                ExpressionAttributeValues={":now": {"N": str(received)}})
        except db.exceptions.ConditionalCheckFailedException:
            pass
        return
    binding_field, binding_topic = ("ledTopic", root + "/led/state") if legacy else ("topic", root + "/telemetry")
    if binding.get(binding_field, {}).get("S") != binding_topic:
        return
    reading = {}
    for field in FIELDS:
        value = payload.get(field)
        if type(value) in (int, float) and -1e12 <= value <= 1e12 and math.isfinite(value):
            reading[field] = value
    if not reading:
        return
    reading.update(timestamp=received, device=device)
    body = json.dumps(reading, sort_keys=True, separators=(",", ":"))
    fingerprint = hashlib.sha256(body.encode()).hexdigest()[:32]
    db.put_item(
        TableName=TABLE,
        Item={
            "pk": {"S": f"TENANT#{tenant}"},
            "sk": {"S": f"{received:013d}#{device}#{fingerprint}"},
            "reading": {"S": body},
        },
    )
