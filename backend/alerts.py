"""Telegram alerts using the same saved settings as the dashboard.

Wire this handler only after reviewing/replacing the alert rule already in use.
The secret contains {"botToken": "...", "chatId": "..."}; never log its contents.
"""
import json
import os
import re
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

import boto3
from measurement_settings import read_settings, sensor_level

db = boto3.client("dynamodb")
TABLE = os.environ["TABLE"]
ALERT_SENSORS = {
    "dissolved_oxygen": ("Oxigênio dissolvido", "mg/L"), "ph": ("pH", ""),
    "tds": ("TDS", "ppm"), "turbidity": ("Turbidez", "NTU"),
}


def send_telegram(text):
    secret = boto3.client("secretsmanager").get_secret_value(SecretId=os.environ["TELEGRAM_SECRET_ARN"])
    credentials = json.loads(secret["SecretString"])
    request = urllib.request.Request(
        "https://api.telegram.org/bot" + credentials["botToken"] + "/sendMessage",
        data=json.dumps({"chat_id": credentials["chatId"], "text": text}).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(request, timeout=5) as result:
        if not json.load(result).get("ok"):
            raise RuntimeError("Telegram não confirmou a mensagem.")


def handler(event, context):
    tenant = os.environ.get("CONFIG_TENANT", "aquaponia-utfpr")
    device = os.environ.get("CONFIG_DEVICE", "esp32-smartwater")
    root = f"smartwater/v2/{tenant}/{device}"
    topic = event.get("sourceTopic")
    principal = event.get("sourcePrincipal", "")
    received = event.get("receivedAt")
    payload = event.get("payload")
    if topic not in (root + "/telemetry", "smartwater/telemetry") or not re.fullmatch(r"[a-f0-9]{64}", principal):
        return
    if not isinstance(payload, dict) or type(received) is not int or not 10**12 <= received < 10**13:
        return
    binding = db.get_item(TableName=TABLE, Key={"pk": {"S": "CERT#" + principal}, "sk": {"S": "DEVICE"}},
                          ConsistentRead=True).get("Item", {})
    if binding.get("configTopic", {}).get("S") != root + "/config":
        return
    settings = read_settings(db, TABLE, tenant, device)["settings"]
    for sensor, (name, unit) in ALERT_SENSORS.items():
        level = sensor_level(sensor, payload.get(sensor), settings)
        if level is None:
            continue  # No reading cannot resolve an existing alert.
        key = {"pk": {"S": f"ALERT#{tenant}#{device}"}, "sk": {"S": sensor}}
        previous = db.get_item(TableName=TABLE, Key=key, ConsistentRead=True).get("Item", {})
        previous_time = int(previous.get("receivedAt", {}).get("N", "0"))
        if received <= previous_time:
            continue
        last_sent = int(previous.get("lastSent", {}).get("N", "0"))
        last_level = previous.get("notifiedLevel", {}).get("S", "good")
        notify = ((level != "good" and (level != last_level or received - last_sent >= 1800000))
                  or (level == "good" and last_level != "good"))
        if notify:
            label = {"danger": "CRÍTICO", "warn": "ATENÇÃO", "good": "NORMALIZADO"}[level]
            stamp = datetime.fromtimestamp(received / 1000, ZoneInfo("America/Sao_Paulo")).strftime("%d/%m/%Y %H:%M:%S")
            send_telegram(f"SmartWater — {label}\n{name}: {payload[sensor]:g} {unit}\nDispositivo: {device}\n{stamp} (Brasília)")
            last_sent = received
            last_level = level
        try:
            db.put_item(TableName=TABLE, Item={**key, "receivedAt": {"N": str(received)},
                "lastSent": {"N": str(last_sent)}, "notifiedLevel": {"S": last_level}},
                ConditionExpression="attribute_not_exists(receivedAt) OR receivedAt < :now",
                ExpressionAttributeValues={":now": {"N": str(received)}})
        except db.exceptions.ConditionalCheckFailedException:
            pass
