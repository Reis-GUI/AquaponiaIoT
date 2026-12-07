import json
import os
import re
import uuid
from urllib.parse import urlsplit

import boto3


db = boto3.client("dynamodb")
TABLE = os.environ["TABLE"]
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,62}")
CURSOR = re.compile(r"[0-9]{13}#[a-z0-9][a-z0-9-]{0,62}#[a-f0-9]{32}")

def led(event, subject, tenant, route):
    device = os.environ.get("LED_DEVICE", "")
    if tenant != os.environ.get("LED_TENANT") or not SLUG.fullmatch(device):
        return response(404, {"error": "Demonstração indisponível"})
    access = db.get_item(
        TableName=TABLE, Key={"pk": {"S": f"USER#{subject}"}, "sk": {"S": "LED_ACCESS"}},
        ConsistentRead=True,
    ).get("Item", {})
    if access.get("tenant", {}).get("S") != tenant:
        return response(404, {"error": "Demonstração indisponível"})
    key = {"pk": {"S": f"LED#{tenant}"}, "sk": {"S": device}}
    if route == "GET /led":
        state = db.get_item(TableName=TABLE, Key=key, ConsistentRead=True).get("Item")
        return response(200, {"state": json.loads(state["reading"]["S"]) if state else None})
    try:
        body = json.loads(event.get("body") or "")
    except ValueError:
        return response(400, {"error": "Comando inválido"})
    if not isinstance(body, dict) or set(body) != {"on"} or type(body["on"]) is not bool:
        return response(400, {"error": "Comando inválido"})
    endpoint = os.environ.get("LED_ENDPOINT", "")
    if urlsplit(endpoint).scheme != "https" or not urlsplit(endpoint).hostname:
        return response(503, {"error": "Demonstração sem configuração MQTT"})
    command_id = uuid.uuid4().hex
    boto3.client("iot-data", endpoint_url=endpoint).publish(
        topic=f"smartwater/v2/{tenant}/{device}/led/set",
        qos=0, retain=False,
        payload=(command_id + ":" + ("1" if body["on"] else "0")).encode(),
    )
    return response(202, {"id": command_id})


def response(status, data):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(data, separators=(",", ":")),
    }


def handler(event, context):
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    subject = claims.get("sub")
    if not subject or claims.get("token_use") != "access":
        return response(401, {"error": "Sessão inválida"})

    member = db.get_item(
        TableName=TABLE,
        Key={"pk": {"S": f"USER#{subject}"}, "sk": {"S": "MEMBERSHIP"}},
        ConsistentRead=True,
    ).get("Item", {})
    tenant = member.get("tenant", {}).get("S", "")
    if not SLUG.fullmatch(tenant):
        return response(403, {"error": "Conta sem local vinculado"})

    route = event.get("routeKey")
    if route == "GET /me":
        return response(200, {"tenant": tenant})
    if route in ("GET /led", "POST /led"):
        return led(event, subject, tenant, route)
    if route not in ("GET /history", "GET /latest"):
        return response(404, {"error": "Rota inexistente"})

    params = event.get("queryStringParameters") or {}
    limit = params.get("limit", "60") if route == "GET /history" else "1"
    if not re.fullmatch(r"[0-9]{1,3}", limit) or not 1 <= int(limit) <= 250:
        return response(400, {"error": "Limite inválido"})
    pk = {"S": f"TENANT#{tenant}"}
    query = {
        "TableName": TABLE,
        "KeyConditionExpression": "pk = :tenant",
        "ExpressionAttributeValues": {":tenant": pk},
        "ScanIndexForward": False,
        "ConsistentRead": True,
        "Limit": int(limit),
    }
    if route == "GET /history" and "cursor" in params:
        cursor = params["cursor"]
        if not CURSOR.fullmatch(cursor):
            return response(400, {"error": "Cursor inválido"})
        query["ExclusiveStartKey"] = {"pk": pk, "sk": {"S": cursor}}

    page = db.query(**query)
    items = [json.loads(row["reading"]["S"]) for row in page.get("Items", [])]
    if route == "GET /latest":
        return response(200, {"item": items[0] if items else None})
    cursor = page.get("LastEvaluatedKey", {}).get("sk", {}).get("S")
    return response(200, {"items": items, "nextCursor": cursor})
