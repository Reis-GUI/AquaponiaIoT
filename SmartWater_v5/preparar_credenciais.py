from argparse import ArgumentParser
from pathlib import Path
import re


def main():
    root = Path(__file__).resolve().parent
    parser = ArgumentParser(description="Prepara as credenciais locais do ESP32.")
    parser.add_argument("chave", type=Path)
    parser.add_argument("--certificado", type=Path, default=root / "certificados/esp32-led.pem.crt")
    args = parser.parse_args()
    cert = args.certificado.read_text(encoding="ascii").strip()
    key = args.chave.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+\n-----END CERTIFICATE-----", cert):
        parser.error("Selecione o certificado público do ESP32 em formato PEM.")
    if not re.fullmatch(r"-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----\n[A-Za-z0-9+/=\n]+\n-----END \1-----", key):
        parser.error("Selecione a chave privada PEM correspondente, sem senha.")

    target = root / "include/AwsDeviceCredentials.h"
    header = (
        '#pragma once\n\n'
        f'static const char AWS_DEVICE_CERT[] = R"PEM(\n{cert}\n)PEM";\n\n'
        f'static const char AWS_PRIVATE_KEY[] = R"PEM(\n{key}\n)PEM";\n'
    )
    try:
        with target.open("x", encoding="ascii") as output:
            output.write(header)
    except FileExistsError:
        if target.read_text(encoding="ascii") != header:
            parser.error("Já existe um cabeçalho de credenciais diferente. Preserve-o antes de substituí-lo.")
    print("Credenciais preparadas localmente. O cabeçalho está no .gitignore.")


if __name__ == "__main__":
    main()
