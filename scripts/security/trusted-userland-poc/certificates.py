"""Generate disposable installation identities only inside the supplied run directory.

Requires the distribution's python3-cryptography; never installs certificates.
The caller imports root.pem only into its isolated browser test trust database.
"""

import ipaddress
import os
import pathlib
import sys
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

os.umask(0o077)
directory = pathlib.Path(sys.argv[1]).resolve(strict=True)
now = datetime.now(timezone.utc)
hostname = "artgod-poc.localhost"


def key():
    return ec.generate_private_key(ec.SECP256R1())


def name(value):
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, value)])


def base(subject, issuer, public_key, expired=False):
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(public_key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=2))
        .not_valid_after(now + timedelta(days=-1 if expired else 2))
    )


def authority(label):
    private = key()
    subject = name(label)
    certificate = (
        base(subject, subject, private.public_key())
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(False, False, False, False, False, True, True, False, False),
            critical=True,
        )
        .add_extension(
            x509.NameConstraints(
                permitted_subtrees=[x509.DNSName(hostname)],
                excluded_subtrees=[
                    x509.DNSName('.' + hostname),
                    x509.IPAddress(ipaddress.ip_network('0.0.0.0/0')),
                    x509.IPAddress(ipaddress.ip_network('::/0')),
                ],
            ),
            critical=True,
        )
        .sign(private, hashes.SHA256())
    )
    return private, certificate


def leaf(label, issuer_key, issuer, dns=hostname, expired=False, ip=False):
    private = key()
    certificate = (
        base(name(dns), issuer.subject, private.public_key(), expired)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectAlternativeName([
            x509.IPAddress(ipaddress.ip_address(dns)) if ip else x509.DNSName(dns)
        ]), critical=False)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(
            x509.KeyUsage(True, False, False, False, False, False, False, False, False),
            critical=True,
        )
        .sign(issuer_key, hashes.SHA256())
    )
    (directory / f"{label}.pem").write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    (directory / f"{label}-key.pem").write_bytes(
        private.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )


root_key, root = authority("ArtGod disposable isolated test root")
(directory / "root.pem").write_bytes(root.public_bytes(serialization.Encoding.PEM))
# Positive control: same issuer key/name, with only its name constraint removed.
# Imported solely into another isolated test profile to disambiguate browser errors.
control_root = (
    base(root.subject, root.subject, root_key.public_key())
    .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
    .add_extension(
        x509.KeyUsage(False, False, False, False, False, True, True, False, False),
        critical=True,
    )
    .sign(root_key, hashes.SHA256())
)
(directory / "root-control.pem").write_bytes(control_root.public_bytes(serialization.Encoding.PEM))
leaf("server", root_key, root)
leaf("expired", root_key, root, expired=True)
leaf("wrong-name", root_key, root, dns="other-poc.localhost")
leaf("wrong-ip", root_key, root, dns="127.0.0.1", ip=True)
leaf("wrong-subdomain", root_key, root, dns="sub." + hostname)
rogue_key, rogue = authority("ArtGod untrusted isolated test root")
leaf("untrusted", rogue_key, rogue)
# CA signing keys intentionally never persist; every run provisions a fresh identity.
