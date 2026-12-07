import hashlib
import json
import os
import re
import time

import boto3
from botocore.exceptions import ClientError


db = boto3.client("dynamodb")
cognito = boto3.client("cognito-idp")
table = os.environ["TABLE"]
pool = os.environ["POOL"]


def reply(status, message):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps({"message": message}),
    }


def handler(event, context):
    body = event.get("body") or ""
    if len(body) > 2048 or event.get("isBase64Encoded"):
        return reply(400, "Dados inválidos.")
    try:
        data = json.loads(body)
        email = data["email"].strip().lower()
        code = data["projectId"].strip()
    except (ValueError, KeyError, TypeError, AttributeError):
        return reply(400, "Informe o e-mail e o ID de acesso.")
    if len(email) > 254 or not re.fullmatch(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", email):
        return reply(400, "Informe um e-mail válido.")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,63}", code):
        return reply(400, "ID de acesso inválido, expirado ou já utilizado.")

    fixed_key = {"pk": {"S": "INVITE#PROJECT#" + code.lower()}, "sk": {"S": "ENROLLMENT"}}
    now = int(time.time())
    fixed = True
    try:
        invite = db.update_item(
            TableName=table, Key=fixed_key,
            UpdateExpression="SET nextTry = :next",
            ConditionExpression="attribute_exists(tenant) AND (attribute_not_exists(nextTry) OR nextTry <= :now)",
            ExpressionAttributeValues={":now": {"N": str(now)}, ":next": {"N": str(now + 15)}},
            ReturnValues="ALL_NEW",
        )["Attributes"]
    except db.exceptions.ConditionalCheckFailedException:
        fixed = False

    key = {"pk": {"S": "INVITE#" + hashlib.sha256(code.encode()).hexdigest()}, "sk": {"S": "ENROLLMENT"}}
    try:
        if fixed:
            email_hash = hashlib.sha256(email.encode()).hexdigest()
            db.update_item(
                TableName=table,
                Key={"pk": {"S": "INVITE#EMAIL#" + email_hash}, "sk": {"S": "RATE"}},
                UpdateExpression="SET nextTry = :next",
                ConditionExpression="attribute_not_exists(nextTry) OR nextTry <= :now",
                ExpressionAttributeValues={":now": {"N": str(now)}, ":next": {"N": str(now + 300)}},
            )
        elif len(code) == 32:
            invite = db.update_item(
                TableName=table, Key=key,
                UpdateExpression="SET reservedEmail = :email, nextTry = :next",
                ConditionExpression="expiresAt > :now AND attribute_not_exists(delivered) "
                                    "AND (attribute_not_exists(reservedEmail) OR reservedEmail = :email) "
                                    "AND (attribute_not_exists(nextTry) OR nextTry <= :now)",
                ExpressionAttributeValues={":email": {"S": email}, ":now": {"N": str(now)}, ":next": {"N": str(now + 120)}},
                ReturnValues="ALL_NEW",
            )["Attributes"]
        else:
            return reply(400, "ID de projeto inválido ou aguardando nova tentativa.")
    except db.exceptions.ConditionalCheckFailedException:
        return reply(400, "ID de acesso inválido, expirado, já utilizado ou aguardando nova tentativa.")

    tenant = invite["tenant"]["S"]
    try:
        try:
            cognito.admin_create_user(
                UserPoolId=pool, Username=email, MessageAction="SUPPRESS",
                UserAttributes=[{"Name": "email", "Value": email}],
            )
        except cognito.exceptions.UsernameExistsException:
            pass
        user = cognito.admin_get_user(UserPoolId=pool, Username=email)
        sub = next(attr["Value"] for attr in user["UserAttributes"] if attr["Name"] == "sub")
        db.put_item(
            TableName=table,
            Item={"pk": {"S": f"USER#{sub}"}, "sk": {"S": "MEMBERSHIP"}, "tenant": {"S": tenant}},
            ConditionExpression="attribute_not_exists(pk) OR tenant = :tenant",
            ExpressionAttributeValues={":tenant": {"S": tenant}},
        )
        if user["UserStatus"] == "FORCE_CHANGE_PASSWORD":
            cognito.admin_create_user(
                UserPoolId=pool, Username=email, MessageAction="RESEND",
                DesiredDeliveryMediums=["EMAIL"], UserAttributes=[{"Name": "email", "Value": email}],
            )
        if not fixed:
            db.update_item(
                TableName=table, Key=key,
                UpdateExpression="SET delivered = :done",
                ExpressionAttributeValues={":done": {"BOOL": True}},
            )
    except db.exceptions.ConditionalCheckFailedException:
        return reply(409, "Não foi possível vincular esta conta. Fale com o administrador.")
    except ClientError as error:
        print("Enrollment failed:", error.response.get("Error", {}).get("Code", "unknown"))
        return reply(503, "Não foi possível concluir agora. Tente novamente em alguns minutos.")
    return reply(200, "Cadastro concluído. Confira o e-mail ou entre com sua senha atual.")
