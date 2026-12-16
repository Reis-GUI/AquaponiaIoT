"""Operações administrativas para o SmartWater em São Paulo."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import secrets
import ssl
import subprocess
import tempfile
import textwrap
import time


ROOT = Path(__file__).resolve().parent
REGION = "sa-east-1"


def aws(*args):
    command = ["aws", "--region", REGION, "--no-cli-pager", "--output", "json", *args]
    output = subprocess.check_output(command, encoding="utf-8")
    return json.loads(output) if output.strip().startswith(("{", "[")) else None


def slug(value):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", value):
        raise argparse.ArgumentTypeError("Use 1 a 63 letras minúsculas, números ou hífens.")
    return value


def publish(stack, site):
    outputs = aws("cloudformation", "describe-stacks", "--stack-name", stack)["Stacks"][0]["Outputs"]
    values = {item["OutputKey"]: item["OutputValue"] for item in outputs}
    if site:
        config = {key[0].lower() + key[1:]: values[key] for key in ("ApiUrl", "CognitoUrl", "ClientId")}
        (ROOT.parent / "smartwater_dashboard" / "js" / "config.js").write_text(
            "window.SMARTWATER = " + json.dumps(config) + ";\n", encoding="utf-8"
        )
        aws("s3", "sync", str(ROOT.parent / "smartwater_dashboard"), "s3://" + values["SiteBucket"])
        print(values["DashboardUrl"])
    return values


def put(table, pk, sk, field, value):
    item = {name: {"S": entry} for name, entry in {"pk": pk, "sk": sk, field: value}.items()}
    aws("dynamodb", "put-item", "--table-name", table, "--item", json.dumps(item),
        "--condition-expression", "attribute_not_exists(pk) OR #f = :value",
        "--expression-attribute-names", json.dumps({"#f": field}),
        "--expression-attribute-values", json.dumps({":value": {"S": value}}))


def bind_user(values, email, tenant):
    attrs = aws("cognito-idp", "admin-get-user", "--user-pool-id", values["UserPoolId"], "--username", email)
    subject = next(attr["Value"] for attr in attrs["UserAttributes"] if attr["Name"] == "sub")
    put(values["TableName"], f"USER#{subject}", "MEMBERSHIP", "tenant", tenant)


def bind_device(values, certificate, tenant, device):
    identity = aws("sts", "get-caller-identity")
    arn = f"arn:{identity['Arn'].split(':')[1]}:iot:{REGION}:{identity['Account']}"
    thumbprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(certificate.read_text(encoding="ascii"))).hexdigest()
    endpoint = aws("iot", "describe-endpoint", "--endpoint-type", "iot:Data-ATS")["endpointAddress"]
    info = aws("iot", "describe-certificate", "--certificate-id", thumbprint)["certificateDescription"]
    if info["status"] != "ACTIVE":
        raise SystemExit("Ative o certificado dedicado no AWS IoT primeiro.")
    topic = f"smartwater/v2/{tenant}/{device}/telemetry"
    client = f"sw-{tenant}-{device}"
    policy = {
        "Version": "2012-10-17",
        "Statement": [
            {"Effect": "Allow", "Action": "iot:Connect", "Resource": f"{arn}:client/{client}"},
            {"Effect": "Allow", "Action": "iot:Publish", "Resource": f"{arn}:topic/{topic}"},
        ],
    }
    name = "sw-v2-" + thumbprint
    names = {entry["policyName"] for entry in aws("iot", "list-attached-policies", "--target", info["certificateArn"])["policies"]}
    if names - {name}:
        raise SystemExit("Use um certificado novo e exclusivo para o dispositivo.")
    if name not in names:
        try:
            aws("iot", "create-policy", "--policy-name", name, "--policy-document", json.dumps(policy))
        except subprocess.CalledProcessError:
            current = aws("iot", "get-policy", "--policy-name", name)["policyDocument"]
            if json.loads(current) != policy:
                raise
    put(values["TableName"], f"CERT#{thumbprint}", "DEVICE", "topic", topic)
    aws("iot", "attach-policy", "--policy-name", name, "--target", info["certificateArn"])
    print(f"Endpoint: {endpoint}\nCliente MQTT: {client}\nTópico: {topic}")


def bind_led(values, certificate):
    thumbprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(certificate.read_text(encoding="ascii"))).hexdigest()
    info = aws("iot", "describe-certificate", "--certificate-id", thumbprint)["certificateDescription"]
    if info["status"] != "ACTIVE":
        raise SystemExit("Ative o certificado dedicado antes de vincular o LED.")
    cert = info["certificateArn"]
    arn = cert.rsplit(":cert/", 1)[0]
    root = "smartwater/v2/aquaponia-utfpr/esp32-smartwater/led"
    name = "smartwater-led-" + thumbprint
    policy = {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": "iot:Connect", "Resource": arn + ":client/esp32-smartwater"},
        {"Effect": "Allow", "Action": "iot:Publish",
         "Resource": [arn + ":topic/smartwater/telemetry", arn + ":topic/" + root + "/state"]},
        {"Effect": "Allow", "Action": "iot:Subscribe", "Resource": arn + ":topicfilter/" + root + "/set"},
        {"Effect": "Allow", "Action": "iot:Receive", "Resource": arn + ":topic/" + root + "/set"},
    ]}
    attached = {item["policyName"] for item in aws("iot", "list-attached-policies", "--target", cert)["policies"]}
    if attached - {name}:
        raise SystemExit("Use um certificado dedicado, sem outras políticas anexadas.")
    if name not in attached:
        try:
            aws("iot", "create-policy", "--policy-name", name, "--policy-document", json.dumps(policy))
        except subprocess.CalledProcessError:
            current = aws("iot", "get-policy", "--policy-name", name)["policyDocument"]
            if json.loads(current) != policy:
                raise
    key = {"pk": {"S": "CERT#" + thumbprint}, "sk": {"S": "DEVICE"}}
    aws("dynamodb", "update-item", "--table-name", values["TableName"], "--key", json.dumps(key),
        "--update-expression", "SET ledTopic = :topic",
        "--condition-expression", "attribute_not_exists(ledTopic) OR ledTopic = :topic",
        "--expression-attribute-values", json.dumps({":topic": {"S": root + "/state"}}))
    if name not in attached:
        aws("iot", "attach-policy", "--policy-name", name, "--target", cert)


def grant_led(values, email):
    user = aws("cognito-idp", "admin-get-user", "--user-pool-id", values["UserPoolId"], "--username", email)
    subject = next(attribute["Value"] for attribute in user["UserAttributes"] if attribute["Name"] == "sub")
    pk = "USER#" + subject
    key = {"pk": {"S": pk}, "sk": {"S": "MEMBERSHIP"}}
    member = aws("dynamodb", "get-item", "--table-name", values["TableName"], "--key", json.dumps(key),
                 "--consistent-read").get("Item", {})
    if member.get("tenant", {}).get("S") != "aquaponia-utfpr":
        raise SystemExit("O operador precisa estar cadastrado na Aquaponia UTFPR.")
    put(values["TableName"], pk, "LED_ACCESS", "tenant", "aquaponia-utfpr")


def grant_config(values, email):
    user = aws("cognito-idp", "admin-get-user", "--user-pool-id", values["UserPoolId"], "--username", email)
    subject = next(attribute["Value"] for attribute in user["UserAttributes"] if attribute["Name"] == "sub")
    pk = "USER#" + subject
    member = aws("dynamodb", "get-item", "--table-name", values["TableName"],
        "--key", json.dumps({"pk": {"S": pk}, "sk": {"S": "MEMBERSHIP"}}), "--consistent-read").get("Item", {})
    if member.get("tenant", {}).get("S") != "aquaponia-utfpr":
        raise SystemExit("O operador precisa estar cadastrado na Aquaponia UTFPR.")
    put(values["TableName"], pk, "CONFIG_ACCESS", "tenant", "aquaponia-utfpr")


def bind_config(values, certificate):
    thumbprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(certificate.read_text(encoding="ascii"))).hexdigest()
    info = aws("iot", "describe-certificate", "--certificate-id", thumbprint)["certificateDescription"]
    if info["status"] != "ACTIVE":
        raise SystemExit("O certificado precisa estar ativo.")
    arn = info["certificateArn"].rsplit(":cert/", 1)[0]
    root = "smartwater/v2/aquaponia-utfpr/esp32-smartwater/config"
    name = "smartwater-config-" + thumbprint
    policy = {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": "iot:Connect", "Resource": arn + ":client/esp32-smartwater"},
        {"Effect": "Allow", "Action": "iot:Publish", "Resource": [arn + ":topic/" + root + "/get", arn + ":topic/" + root + "/state"]},
        {"Effect": "Allow", "Action": "iot:Subscribe", "Resource": arn + ":topicfilter/" + root + "/set"},
        {"Effect": "Allow", "Action": "iot:Receive", "Resource": arn + ":topic/" + root + "/set"},
    ]}
    try:
        existing = aws("iot", "get-policy", "--policy-name", name)["policyDocument"]
    except subprocess.CalledProcessError:
        aws("iot", "create-policy", "--policy-name", name, "--policy-document", json.dumps(policy))
    else:
        if json.loads(existing) != policy:
            raise SystemExit("A política de configuração existente diverge da esperada; revise antes de continuar.")
    aws("dynamodb", "update-item", "--table-name", values["TableName"],
        "--key", json.dumps({"pk": {"S": "CERT#" + thumbprint}, "sk": {"S": "DEVICE"}}),
        "--update-expression", "SET configTopic = :topic",
        "--condition-expression", "attribute_not_exists(configTopic) OR configTopic = :topic",
        "--expression-attribute-values", json.dumps({":topic": {"S": root}}))
    aws("iot", "attach-policy", "--policy-name", name, "--target", info["certificateArn"])


def build():
    template = (ROOT / "template.yaml").read_text(encoding="utf-8")
    shared = (ROOT / "measurement_settings.py").read_text(encoding="utf-8").rstrip()
    for name in ("api", "ingest", "enroll", "config_sync", "alerts"):
        code = (ROOT / f"{name}.py").read_text(encoding="utf-8").rstrip()
        code = re.sub(r"^from measurement_settings import .+$", lambda match: shared, code, flags=re.MULTILINE)
        template = template.replace(f"          __{name.upper()}_CODE__", textwrap.indent(code, " " * 10))
    return template


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stack", default="smartwater-v2")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("template")
    deploy = commands.add_parser("deploy")
    deploy.add_argument("login_domain", type=slug)
    deploy.add_argument("--template-bucket", help="Bucket privado de artefatos para templates maiores que 51.200 bytes.")
    deploy.add_argument("--telegram-secret-arn", help="Ativa os novos alertas; revisar primeiro a regra Telegram existente.")
    commands.add_parser("publish")
    invite = commands.add_parser("create-invite")
    invite.add_argument("tenant", type=slug)
    project = commands.add_parser("bind-project-id")
    project.add_argument("project_id", type=slug)
    project.add_argument("tenant", type=slug)
    user = commands.add_parser("bind-user")
    user.add_argument("email")
    user.add_argument("tenant", type=slug)
    device = commands.add_parser("bind-device")
    device.add_argument("certificate", type=Path)
    device.add_argument("tenant", type=slug)
    device.add_argument("device", type=slug)
    led = commands.add_parser("bind-led")
    led.add_argument("certificate", type=Path)
    operator = commands.add_parser("grant-led")
    operator.add_argument("email")
    config_operator = commands.add_parser("grant-config")
    config_operator.add_argument("email")
    config_device = commands.add_parser("bind-config")
    config_device.add_argument("certificate", type=Path)
    args = parser.parse_args()
    if args.command == "template":
        print(build())
    elif args.command == "deploy":
        endpoint = aws("iot", "describe-endpoint", "--endpoint-type", "iot:Data-ATS")["endpointAddress"]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "smartwater.yaml"
            rendered = build()
            if len(rendered.encode("utf-8")) > 51200 and not args.template_bucket:
                raise SystemExit("Informe --template-bucket com um bucket privado de artefatos para este template.")
            path.write_text(rendered, encoding="utf-8")
            extra = ["--s3-bucket", args.template_bucket] if args.template_bucket else []
            parameters = [f"LoginDomain={args.login_domain}", f"LedEndpoint={endpoint}"]
            if args.telegram_secret_arn is not None:
                parameters.append(f"TelegramSecretArn={args.telegram_secret_arn}")
            aws("cloudformation", "deploy", "--stack-name", args.stack, "--template-file", str(path),
                "--capabilities", "CAPABILITY_IAM", "--parameter-overrides", *parameters,
                *extra, "--no-fail-on-empty-changeset")
        publish(args.stack, site=True)
    elif args.command == "publish":
        publish(args.stack, site=True)
    else:
        values = publish(args.stack, site=False)
        if args.command == "bind-user":
            bind_user(values, args.email, args.tenant)
        elif args.command == "bind-led":
            bind_led(values, args.certificate)
        elif args.command == "grant-led":
            grant_led(values, args.email)
        elif args.command == "grant-config":
            grant_config(values, args.email)
        elif args.command == "bind-config":
            bind_config(values, args.certificate)
        elif args.command == "bind-project-id":
            put(values["TableName"], "INVITE#PROJECT#" + args.project_id, "ENROLLMENT", "tenant", args.tenant)
        elif args.command == "create-invite":
            code = secrets.token_urlsafe(24)
            item = {
                "pk": {"S": "INVITE#" + hashlib.sha256(code.encode()).hexdigest()},
                "sk": {"S": "ENROLLMENT"},
                "tenant": {"S": args.tenant},
                "expiresAt": {"N": str(int(time.time()) + 7 * 86400)},
            }
            aws("dynamodb", "put-item", "--table-name", values["TableName"], "--item", json.dumps(item),
                "--condition-expression", "attribute_not_exists(pk)")
            print(code)
        else:
            bind_device(values, args.certificate, args.tenant, args.device)


if __name__ == "__main__":
    main()
