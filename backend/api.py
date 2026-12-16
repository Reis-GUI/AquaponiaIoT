import json
import os
import re
import uuid
import time
from urllib.parse import urlsplit

import boto3
from botocore.exceptions import BotoCoreError, ClientError
from measurement_settings import read_settings, validate_settings, config_command, hardware_matches


db = boto3.client("dynamodb")
TABLE = os.environ["TABLE"]
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,62}")
CURSOR = re.compile(r"[0-9]{13}#[a-z0-9][a-z0-9-]{0,62}#[a-f0-9]{32}")

def get_row(pk, sk):
    return db.get_item(TableName=TABLE, Key={"pk": {"S": pk}, "sk": {"S": sk}},
                       ConsistentRead=True).get("Item", {})


def user_role(subject, tenant):
    access = get_row("USER#" + subject, "CONFIG_ACCESS")
    legacy = access.get("tenant", {}).get("S") == tenant
    if legacy and access.get("role", {}).get("S") == "owner":
        return "admin", True
    row = get_row("ROLES#" + tenant, subject)
    role = row.get("profile", {}).get("S", "operator" if legacy else "visitor")
    return role if role in ("admin", "operator") else "visitor", False


def manage_users(event, subject, tenant):
    if tenant != os.environ.get("CONFIG_TENANT", "aquaponia-utfpr") or user_role(subject, tenant)[0] != "admin":
        return response(403, {"error": "Apenas administradores podem gerenciar usuários."})
    client = boto3.client("cognito-idp")
    pool = os.environ["USER_POOL"]
    if event["routeKey"] == "GET /users":
        cursor = (event.get("queryStringParameters") or {}).get("cursor")
        if cursor and (not isinstance(cursor, str) or len(cursor) > 4096):
            return response(400, {"error": "Página inválida."})
        page = client.list_users(UserPoolId=pool, Limit=20, **({"PaginationToken": cursor} if cursor else {}))
        users = []
        for account in page["Users"]:
            attrs = {a["Name"]: a["Value"] for a in account["Attributes"]}
            uid = attrs.get("sub")
            if not uid or get_row("USER#" + uid, "MEMBERSHIP").get("tenant", {}).get("S") != tenant:
                continue
            role, owner = user_role(uid, tenant)
            users.append({"id": uid, "email": attrs.get("email", account["Username"]), "role": role,
                          "locked": owner or uid == subject, "self": uid == subject,
                          "active": account["Enabled"] and account["UserStatus"] == "CONFIRMED"})
        return response(200, {"users": users, "cursor": page.get("PaginationToken")})
    try:
        body = json.loads(event.get("body") or "")
        if not isinstance(body, dict) or set(body) != {"id", "role", "previous"}:
            raise ValueError()
        uid, new = body["id"], body["role"]
        if str(uuid.UUID(str(uid))) != uid or new not in ("visitor", "operator", "admin"):
            raise ValueError()
    except (TypeError, ValueError):
        return response(400, {"error": "Conta ou perfil inválido."})
    if uid == subject or get_row("USER#" + uid, "MEMBERSHIP").get("tenant", {}).get("S") != tenant:
        return response(403, {"error": "Esta conta não pode ser alterada."})
    row = get_row("ROLES#" + tenant, uid)
    current, owner = user_role(uid, tenant)
    if owner:
        return response(403, {"error": "O administrador inicial é protegido."})
    if current != body["previous"]:
        return response(409, {"error": "Perfil alterado em outra sessão. Reabra a lista."})
    if new != "visitor":
        account = client.admin_get_user(UserPoolId=pool, Username=uid)
        if not account["Enabled"] or account["UserStatus"] != "CONFIRMED" or not any(
                a["Name"] == "sub" and a["Value"] == uid for a in account["UserAttributes"]):
            return response(403, {"error": "A conta precisa estar ativa e confirmada."})
    try:
        db.put_item(TableName=TABLE, Item={"pk": {"S": "ROLES#" + tenant}, "sk": {"S": uid},
            "profile": {"S": new}, "changedBy": {"S": subject}, "revision": {"S": uuid.uuid4().hex}},
            **({"ConditionExpression": "revision = :old", "ExpressionAttributeValues": {":old": row["revision"]}}
               if row else {"ConditionExpression": "attribute_not_exists(pk)"}))
    except db.exceptions.ConditionalCheckFailedException:
        return response(409, {"error": "Perfil alterado em outra sessão. Reabra a lista."})
    return response(200, {"role": new})


def measurement_config(event, subject, tenant, route):
    device = os.environ.get("CONFIG_DEVICE", "esp32-smartwater")
    if tenant != os.environ.get("CONFIG_TENANT", "aquaponia-utfpr") or not SLUG.fullmatch(device):
        return response(404, {"error": "Configuração indisponível para este local."})
    role, _ = user_role(subject, tenant)
    can_edit = role in ("admin", "operator")
    current = read_settings(db, TABLE, tenant, device)
    if route == "POST /settings":
        if not can_edit:
            return response(403, {"error": "Sua conta não tem permissão para alterar os parâmetros de medição."})
        try:
            body = json.loads(event.get("body") or "")
            if not isinstance(body, dict) or set(body) != {"baseVersion", "settings"} or type(body["baseVersion"]) is not int:
                raise ValueError("Configuração inválida.")
            values = validate_settings(body["settings"])
        except (ValueError, TypeError) as error:
            return response(400, {"error": str(error)})
        if body["baseVersion"] != current["version"]:
            return response(409, {"error": "Os parâmetros foram alterados por outra sessão. Reabra a configuração para carregar a versão atual."})
        version = current["version"] + 1
        if version > 2147483647:
            return response(409, {"error": "Limite de versões atingido."})
        try:
            db.put_item(TableName=TABLE, Item={
                "pk": {"S": "CONFIG#" + tenant}, "sk": {"S": device},
                "version": {"N": str(version)}, "settings": {"S": json.dumps(values, allow_nan=False)},
                "updatedAt": {"N": str(int(time.time() * 1000))}, "updatedBy": {"S": subject},
            }, ConditionExpression="attribute_not_exists(#v) OR #v = :previous",
                ExpressionAttributeNames={"#v": "version"},
                ExpressionAttributeValues={":previous": {"N": str(current["version"])}})
        except db.exceptions.ConditionalCheckFailedException:
            return response(409, {"error": "Outra sessão salvou uma configuração. Reabra a janela e tente novamente."})
        current = {"version": version, "settings": values}
        try:
            endpoint = os.environ["CONFIG_ENDPOINT"]
            if urlsplit(endpoint).scheme != "https" or not urlsplit(endpoint).hostname:
                raise ValueError("Endpoint MQTT ausente")
            boto3.client("iot-data", endpoint_url=endpoint).publish(
                topic=f"smartwater/v2/{tenant}/{device}/config/set", qos=1, retain=False,
                payload=config_command(version, values))
        except (BotoCoreError, ClientError, KeyError, ValueError):
            # The durable configuration is picked up by the device's next sync request.
            pass
    row = db.get_item(TableName=TABLE, Key={"pk": {"S": "CONFIG_STATE#" + tenant}, "sk": {"S": device}},
                      ConsistentRead=True).get("Item", {})
    reported = json.loads(row["reading"]["S"]) if row else None
    synced = bool(current["version"] and reported and reported.get("version") == current["version"]
                  and hardware_matches(current["settings"], reported.get("settings")))
    return response(200, {**current, "role": role, "canEdit": can_edit, "device": device, "reported": reported,
                          "deviceSynced": synced})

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
    if route in ("GET /users", "POST /users"):
        return manage_users(event, subject, tenant)
    if route == "GET /me":
        return response(200, {"tenant": tenant})
    if route in ("GET /settings", "POST /settings"):
        return measurement_config(event, subject, tenant, route)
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
